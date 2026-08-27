/**
 * 仪表盘统计纯函数层：行过滤、今日判定、用量求和、滚动速度窗口。
 * 只消费从会话快照提取的标量行（RowLike），不触碰任何内部活对象。
 */

export interface TokenUsageBuckets {
  uncachedInputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

/** 会话列表行的最小标量投影。 */
export interface RowLike {
  id?: string
  running?: boolean
  blank?: boolean
  updatedAt?: number
  origin?: string
  parentId?: unknown
  projectionValues?: { tokenUsage?: Partial<TokenUsageBuckets> } | undefined
}

export interface SpeedRates {
  inPerSec: number
  outPerSec: number
}

export interface DashView {
  activeCount: number
  todayCount: number
  todayIn: number
  todayOut: number
  todayCacheRead: number
  todayCacheWrite: number
  speedIn: number
  speedOut: number
}

interface Sample {
  t: number
  inTotal: number
  outTotal: number
}

/** 过滤规则（固定）：排除空白会话与子代理会话。 */
export function visibleRows(rows: RowLike[]): RowLike[] {
  return rows.filter((row) => {
    if (row.blank === true) return false
    if (row.origin === 'subagent') return false
    return true
  })
}

/** 本地时区自然日起点（毫秒）。 */
export function startOfLocalDay(nowMs: number): number {
  const d = new Date(nowMs)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/** updatedAt 落在 nowMs 所在的本地自然日内。缺失/非数一律不算今日。 */
export function isToday(updatedAt: number | undefined, nowMs: number): boolean {
  if (typeof updatedAt !== 'number') return false
  const start = startOfLocalDay(nowMs)
  return updatedAt >= start && updatedAt < start + 86_400_000
}

function bucketOf(row: RowLike): TokenUsageBuckets {
  const u = row.projectionValues?.tokenUsage
  const num = (v: unknown) => (typeof v === 'number' ? v : 0)
  return {
    uncachedInputTokens: num(u?.uncachedInputTokens),
    outputTokens: num(u?.outputTokens),
    cacheReadTokens: num(u?.cacheReadTokens),
    cacheWriteTokens: num(u?.cacheWriteTokens),
  }
}

/** 四桶分别求和；缺投影的行按全 0 计。 */
export function sumUsage(rows: RowLike[]): TokenUsageBuckets {
  const total: TokenUsageBuckets = {
    uncachedInputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  }
  for (const row of rows) {
    const b = bucketOf(row)
    total.uncachedInputTokens += b.uncachedInputTokens
    total.outputTokens += b.outputTokens
    total.cacheReadTokens += b.cacheReadTokens
    total.cacheWriteTokens += b.cacheWriteTokens
  }
  return total
}

/** 输入/输出两桶求和，作为速度窗口的累计采样值。 */
export function cumulativeTotals(rows: RowLike[]): { inTotal: number; outTotal: number } {
  let inTotal = 0
  let outTotal = 0
  for (const row of rows) {
    const b = bucketOf(row)
    inTotal += b.uncachedInputTokens
    outTotal += b.outputTokens
  }
  return { inTotal, outTotal }
}

/**
 * 实时流估算采用的固定密度启发式：与宿主 token-meter 的 estimate 一致
 * （CHARS_PER_TOKEN = 4），保证估算值与产品内其它估算同刻度。
 */
export const CHARS_PER_TOKEN = 4

/** 会话实时流 partial（chat.legacy.partial）与流式块的最小读取面。 */
export interface StreamPartialFace {
  turn?: number
  step?: number
  blocks?: readonly { kind?: unknown; text?: unknown; name?: unknown; argsRaw?: unknown }[]
}

/**
 * 统计一次流式 partial 的字符量：text/reasoning 按 text，tool-call 按
 * name+argsRaw。模型 completion 恒以这些块产出，故该字符量是请求内
 * output 增长的唯一客户端可见信号（provider usage 在请求结束才到达）。
 * includeReasoning=false 时思考段不计入。
 */
export function streamChars(partial: StreamPartialFace | null | undefined, includeReasoning: boolean): number {
  const blocks = partial?.blocks
  if (!Array.isArray(blocks)) return 0
  let total = 0
  for (const block of blocks) {
    switch (block?.kind) {
      case 'text':
      case 'reasoning': {
        if (block.kind === 'reasoning' && !includeReasoning) break
        if (typeof block.text === 'string') total += block.text.length
        break
      }
      case 'tool-call': {
        if (typeof block.name === 'string') total += block.name.length
        if (typeof block.argsRaw === 'string') total += block.argsRaw.length
        break
      }
      default:
        break
    }
  }
  return total
}

/**
 * 流式节奏累计器：把每次观察到的「partial 字符量」折算成单调不减的累计
 * 字符序列。步进更替会让 partial 突然变小（新 step 的 blocks 从零开始），
 * 此时差分钳制为 0 并重立基线——既有增量不丢、负差分不重复计数。
 */
export class StreamPaceMeter {
  private lastRaw = 0
  private acc = 0
  /** 首次观察只立基线：挂载时 partial 可能已含存量字符，不能记成瞬时爆发。 */
  private armed = false

  /** 观察一次原始字符量，返回累计后的单调总量。 */
  observe(raw: number): number {
    if (this.armed && raw > this.lastRaw) this.acc += raw - this.lastRaw
    this.armed = true
    this.lastRaw = raw
    return this.acc
  }

  /** 全量重置（切换统计对象 / 字符口径变化）；下一次观察重立基线。 */
  reset(): void {
    this.lastRaw = 0
    this.acc = 0
    this.armed = false
  }
}

/**
 * 滚动窗口速率。契约：调用方每个刷新 tick 推一次「当前累计总量」；
 * 窗口内的首尾差分即为速率，空闲 tick 的零增量让速率自然衰减为 0。
 * 累计值回退（speedScope 切换 / 会话集合变化）时重置基线，避免负差分。
 */
export class SpeedWindow {
  private samples: Sample[] = []
  private readonly windowMs: number

  constructor(windowMs = 10_000) {
    this.windowMs = windowMs
  }

  push(t: number, inTotal: number, outTotal: number): void {
    const last = this.samples[this.samples.length - 1]
    if (last !== undefined && (inTotal < last.inTotal || outTotal < last.outTotal)) {
      this.samples = []
    }
    this.samples.push({ t, inTotal, outTotal })
    const cutoff = t - this.windowMs
    while (this.samples.length > 1 && this.samples[0].t < cutoff) this.samples.shift()
  }

  rates(): SpeedRates {
    if (this.samples.length === 0) return { inPerSec: 0, outPerSec: 0 }
    const first = this.samples[0]
    const lastSample = this.samples[this.samples.length - 1]
    if (lastSample === first) return { inPerSec: 0, outPerSec: 0 }
    const dtSec = Math.max((lastSample.t - first.t) / 1000, 1e-6)
    return {
      inPerSec: Math.max(lastSample.inTotal - first.inTotal, 0) / dtSec,
      outPerSec: Math.max(lastSample.outTotal - first.outTotal, 0) / dtSec,
    }
  }

  reset(): void {
    this.samples = []
  }
}

/** 由可见行 + 当前速率组装整块视图数据。token 三桶只对今日行求和。 */
export function buildView(visible: RowLike[], rates: SpeedRates, nowMs: number): DashView {
  const usage = sumUsage(visible.filter((row) => isToday(row.updatedAt, nowMs)))
  let activeCount = 0
  let todayCount = 0
  for (const row of visible) {
    if (row.running === true) activeCount++
    if (isToday(row.updatedAt, nowMs)) todayCount++
  }
  return {
    activeCount,
    todayCount,
    todayIn: usage.uncachedInputTokens,
    todayOut: usage.outputTokens,
    todayCacheRead: usage.cacheReadTokens,
    todayCacheWrite: usage.cacheWriteTokens,
    speedIn: rates.inPerSec,
    speedOut: rates.outPerSec,
  }
}
