/**
 * dailyUsage 投影的纯折算层：把提供方实报 usage 样本（与宿主 tokenUsage 同源：
 * assistant/chunk 的 usage 分片 + assistant/message 的最终样本）按固定宽度
 * 「30 分钟槽位」折算成时间窗可组合的桶；客户端用本地自然日窗口自行求和。
 *
 * 为什么是固定槽位而不是本地日桶：折算发生在宿主时区，而「今日」属于查看端的
 * 本地日历。固定宽度槽位与任何时区无关；30 分钟对全部整点/半点偏移时区精确
 * 对齐本地日界（仅 :45 偏移如尼泊尔存在 ≤15 分钟的日界归属误差）。客户端把
 * [本地零点, 本地零点+24h) 覆盖的槽位求和即得当日用量。
 *
 * 替换语义与宿主 tokenUsage 一致：同一 (turn, step) 的后到样本**替换**前样本
 * （跨槽位时从旧槽位扣减、向新槽位计入），依赖会话日志的顺序不变量——一旦更晚
 * 的 step 报告了用量，合法日志绝不会再为更早的 step 报告用量。因此单 `last`
 * 槽即可去重，usage 分片早到且请求随后失败时样本仍保留。
 *
 * 剪枝按「当前事件时间」锚定（纯函数、回放确定）：只保留保留窗内的槽位。
 * 保留窗覆盖查看端与宿主的最大时区差（约 26h）加一个本地日，保证客户端的
 * 「今天」窗口总能取到数据。
 */

/** 四互斥桶（未缓存输入 / 输出 / 缓存读 / 缓存写）。统计层的唯一桶形状。 */
export interface TokenUsageBuckets {
  uncachedInputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

/** 槽位宽：30 分钟。 */
export const USAGE_SLOT_MS = 1_800_000

/** 槽位保留窗：72 小时。 */
export const USAGE_RETENTION_MS = 72 * 3_600_000

/** 保留窗折算成槽位数（向下多保一个，保证覆盖）。 */
const RETENTION_SLOTS = Math.ceil(USAGE_RETENTION_MS / USAGE_SLOT_MS)

/** 提供方 usage 样本的最小读取面（dsh-llm TokenUsage 的结构面）。 */
export interface ProviderUsageFace {
  inputTokens?: unknown
  outputTokens?: unknown
  cacheReadTokens?: unknown
  cacheWriteTokens?: unknown
}

/** 投影 apply 收到的会话事件最小读取面（dsh-session SessionEvent 的结构面）。 */
export interface UsageEventFace {
  type?: unknown
  time?: unknown
  data?: {
    turn?: unknown
    step?: unknown
    usage?: unknown
    chunk?: { type?: unknown; usage?: unknown } | undefined
  } | undefined
}

/** 折算状态：槽位桶表 + (turn,step) 最后样本。必须保持 plain JSON（检查点契约）。 */
export interface DailyUsageState {
  slots: Record<string, TokenUsageBuckets>
  last: {
    turn: number
    step: number
    slot: number
    buckets: TokenUsageBuckets
  } | null
}

/** wire 视图：槽位桶表（键 = 自 epoch 起的槽位序号，十进制字符串）。 */
export interface DailyUsageView {
  slots: Record<string, TokenUsageBuckets>
}

/** 全零桶。 */
export function zeroBuckets(): TokenUsageBuckets {
  return { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
}

function isZero(b: TokenUsageBuckets): boolean {
  return (
    b.uncachedInputTokens === 0 &&
    b.outputTokens === 0 &&
    b.cacheReadTokens === 0 &&
    b.cacheWriteTokens === 0
  )
}

function addBuckets(a: TokenUsageBuckets, b: TokenUsageBuckets): TokenUsageBuckets {
  return {
    uncachedInputTokens: a.uncachedInputTokens + b.uncachedInputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  }
}

function subBucketsClamped(a: TokenUsageBuckets, b: TokenUsageBuckets): TokenUsageBuckets {
  return {
    uncachedInputTokens: Math.max(0, a.uncachedInputTokens - b.uncachedInputTokens),
    outputTokens: Math.max(0, a.outputTokens - b.outputTokens),
    cacheReadTokens: Math.max(0, a.cacheReadTokens - b.cacheReadTokens),
    cacheWriteTokens: Math.max(0, a.cacheWriteTokens - b.cacheWriteTokens),
  }
}

/**
 * 提供方 usage → 四互斥桶。与宿主 tokenUsage 的 bucketsFrom 同映射（缓存字段
 * 缺失按 0），另外做有限性与非负取整防御：一个脏样本若进了视图，viewSchema
 * 的 parse 会让该会话的整张投影快照读取失败，这里必须挡在折算之前。
 */
export function bucketsFromUsage(usage: ProviderUsageFace | null | undefined): TokenUsageBuckets | null {
  if (typeof usage !== 'object' || usage === null) return null
  const input = usage.inputTokens
  const output = usage.outputTokens
  if (typeof input !== 'number' || !Number.isFinite(input)) return null
  if (typeof output !== 'number' || !Number.isFinite(output)) return null
  const nonNegInt = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : 0
  return {
    uncachedInputTokens: nonNegInt(input),
    outputTokens: nonNegInt(output),
    cacheReadTokens: nonNegInt(usage.cacheReadTokens),
    cacheWriteTokens: nonNegInt(usage.cacheWriteTokens),
  }
}

/** 一次合法的 usage 样本观察；与投影无关 / 字段非法的事件返回 null。 */
export interface UsageSample {
  turn: number
  step: number
  /** 事件时间（epoch ms），样本的时间归属依据。 */
  time: number
  buckets: TokenUsageBuckets
}

/**
 * 从事件中提取 usage 样本：assistant/chunk（type==='usage'）给早到样本，
 * assistant/message 的 data.usage 给同 (turn,step) 的最终样本。时间缺失或
 * usage 非法一律返回 null（该事件对折算不可见）。
 */
export function sampleOf(event: UsageEventFace | null | undefined): UsageSample | null {
  if (typeof event !== 'object' || event === null) return null
  if (typeof event.time !== 'number' || !Number.isFinite(event.time)) return null
  const data = event.data
  if (typeof data !== 'object' || data === null) return null
  let usage: unknown
  if (event.type === 'assistant/chunk') {
    const chunk = data.chunk
    if (typeof chunk !== 'object' || chunk === null || chunk.type !== 'usage') return null
    usage = chunk.usage
  } else if (event.type === 'assistant/message') {
    if (data.usage === undefined) return null
    usage = data.usage
  } else {
    return null
  }
  const buckets = bucketsFromUsage(usage as ProviderUsageFace)
  if (buckets === null) return null
  if (typeof data.turn !== 'number' || !Number.isSafeInteger(data.turn)) return null
  if (typeof data.step !== 'number' || !Number.isSafeInteger(data.step)) return null
  return { turn: data.turn, step: data.step, time: event.time, buckets }
}

/** 纯折算：state + 一条事件 → next state。与折算无关的事件必须原引用返回。 */
export function foldDailyUsage(state: DailyUsageState, event: UsageEventFace): DailyUsageState {
  const sample = sampleOf(event)
  if (sample === null) return state
  const slot = Math.floor(sample.time / USAGE_SLOT_MS)
  const last = state.last
  const previous =
    last !== null && last.turn === sample.turn && last.step === sample.step ? last : undefined
  if (previous !== undefined && previous.slot === slot && bucketsSame(previous.buckets, sample.buckets)) {
    return state
  }
  const slots: Record<string, TokenUsageBuckets> = { ...state.slots }
  // 同 (turn,step) 替换：从旧样本所在的槽位扣减（跨槽位也成立），全零则收键。
  if (previous !== undefined) {
    const prevKey = String(previous.slot)
    const prevEntry = slots[prevKey]
    if (prevEntry !== undefined) {
      const next = subBucketsClamped(prevEntry, previous.buckets)
      if (isZero(next)) delete slots[prevKey]
      else slots[prevKey] = next
    }
  }
  const key = String(slot)
  slots[key] = addBuckets(slots[key] ?? zeroBuckets(), sample.buckets)
  // 剪枝锚定在当前事件时间上：回放同一份日志得到同一份状态（确定性）。
  const cutoff = slot - RETENTION_SLOTS
  for (const k of Object.keys(slots)) {
    if (Number(k) < cutoff) delete slots[k]
  }
  return { slots, last: { turn: sample.turn, step: sample.step, slot, buckets: sample.buckets } }
}

function bucketsSame(a: TokenUsageBuckets, b: TokenUsageBuckets): boolean {
  return (
    a.uncachedInputTokens === b.uncachedInputTokens &&
    a.outputTokens === b.outputTokens &&
    a.cacheReadTokens === b.cacheReadTokens &&
    a.cacheWriteTokens === b.cacheWriteTokens
  )
}

const numOr0 = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

/**
 * 客户端求和：[startMs, endMs) 窗口覆盖的槽位四桶合计。
 * 窗口端点落在槽位内部时整槽计入（≤30 分钟的边界松弛，见模块注释）；
 * 缺失/脏键与脏值一律按 0。
 */
export function dailyUsageInWindow(
  value: DailyUsageView | null | undefined,
  startMs: number,
  endMs: number,
): TokenUsageBuckets {
  const total = zeroBuckets()
  if (typeof value !== 'object' || value === null) return total
  const slots = value.slots
  if (typeof slots !== 'object' || slots === null) return total
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return total
  const first = Math.floor(startMs / USAGE_SLOT_MS)
  const lastSlot = Math.ceil(endMs / USAGE_SLOT_MS) - 1
  for (let k = first; k <= lastSlot; k++) {
    const entry = slots[String(k)]
    if (typeof entry !== 'object' || entry === null) continue
    total.uncachedInputTokens += numOr0(entry.uncachedInputTokens)
    total.outputTokens += numOr0(entry.outputTokens)
    total.cacheReadTokens += numOr0(entry.cacheReadTokens)
    total.cacheWriteTokens += numOr0(entry.cacheWriteTokens)
  }
  return total
}
