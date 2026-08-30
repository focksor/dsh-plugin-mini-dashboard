/**
 * 仪表盘统计纯函数层：行过滤、今日判定、用量求和、滚动速度窗口。
 * 只消费从会话快照提取的标量行（RowLike），不触碰任何内部活对象。
 */

/** 四互斥桶形状真源在 daily-usage.ts（槽位折算与客户端求和共用）；此处转出口。 */
import {
  dailyUsageInWindow,
  zeroBuckets,
  type DailyUsageView,
  type TokenUsageBuckets,
} from './daily-usage.ts'

export type { TokenUsageBuckets } from './daily-usage.ts'

/** 会话列表行的最小标量投影。 */
export interface RowLike {
  id?: string
  running?: boolean
  blank?: boolean
  updatedAt?: number
  origin?: string
  parentId?: unknown
  projectionValues?: {
    tokenUsage?: Partial<TokenUsageBuckets> | undefined
    /** dailyUsage 投影（宿主 daily-usage 单元）：30 分钟槽位的提供方实报用量。 */
    dailyUsage?: DailyUsageView | undefined
  } | undefined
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
  /** 当前会话 git 分支（宿主 SSE 推送；null/缺省 = 不可用，显示 —）。 */
  gitBranch?: string | null
  /** 当前会话工作区变更（null/缺省 = 不可用）。 */
  gitChanges?: { files: number; additions: number; deletions: number } | null
}

interface Sample {
  t: number
  inTotal: number
  outTotal: number
}

/**
 * 过滤规则（固定）：排除空白会话与子代理会话。
 * excludedIds 为 workspace registry 的归档集合 —— web UI 侧边栏对归档行
 * 「不可见即不计」（dsh-client-ui-workspace sessionVisible），仪表盘必须
 * 同口径，否则悬浮窗活跃数与用户在侧边栏数出来的行对不上。
 */
export function visibleRows(rows: RowLike[], excludedIds?: ReadonlySet<string>): RowLike[] {
  return rows.filter((row) => {
    if (row.blank === true) return false
    if (row.origin === 'subagent') return false
    if (row.id !== undefined && excludedIds !== undefined && excludedIds.has(row.id)) return false
    return true
  })
}

/**
 * 每个可能的祖先 id 聚合「沿子代理链可达、正在运行的后代」数量。
 * 与宿主 indexSubagentDescendants 同源同值（dsh-client-runtime）：
 * 只有 origin==='subagent' 的行参与成链，fork 分支不算子会话；
 * 运行中的每个后代向它经过的每一级祖先各计一次；环 fail soft、
 * 缺失的父 id 留作无害键。侧边栏正是用该计数给自身空闲但后台
 * 有子在跑的父行点「运行中」灯（"N 个子代理运行中"）。
 */
export function subagentDescendantActivity(rows: RowLike[]): Map<string, number> {
  const byId = new Map<string, RowLike>()
  for (const row of rows) {
    if (typeof row.id !== 'string' || row.id === '') continue
    byId.set(row.id, row)
  }
  const indexed = new Map<string, number>()
  for (const descendant of byId.values()) {
    if (descendant.origin !== 'subagent') continue
    const inc = descendant.running === true ? 1 : 0
    const seen = new Set<string>()
    let current: RowLike | undefined = descendant
    while (
      current !== undefined &&
      current.origin === 'subagent' &&
      typeof current.parentId === 'string' &&
      current.id !== undefined &&
      !seen.has(current.id)
    ) {
      seen.add(current.id)
      const parentId = current.parentId as string
      indexed.set(parentId, (indexed.get(parentId) ?? 0) + inc)
      current = byId.get(parentId)
    }
  }
  return indexed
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
  const total: TokenUsageBuckets = zeroBuckets()
  for (const row of rows) {
    const b = bucketOf(row)
    total.uncachedInputTokens += b.uncachedInputTokens
    total.outputTokens += b.outputTokens
    total.cacheReadTokens += b.cacheReadTokens
    total.cacheWriteTokens += b.cacheWriteTokens
  }
  return total
}

/**
 * 行集合里是否存在任一 dailyUsage 投影值。客户端据此选择今日口径：
 * 存在 → 槽位精确求和（sumTodayUsage）；整集合缺失（宿主半区未加载/无投影
 * seam）→ 回退 legacy（updatedAt 过滤 × 全生命周期桶），避免显示清零。
 */
export function hasDailyUsage(rows: RowLike[]): boolean {
  return rows.some((row) => {
    const value = row.projectionValues?.dailyUsage
    return typeof value === 'object' && value !== null
  })
}

/**
 * 今日用量覆盖缺口判定：投影 seam 已在（任一行携带 projectionValues）但仍存在
 * 缺 dailyUsage 的行。该状态只应短暂出现在「宿主冷会话缓存回填完成前」的窗口
 * —— 客户端据此以有限节奏触发 sessions.refresh() 全量重拉，把逐步写回的缓存行
 * 收进本页快照。整集合无任何 projectionValues（无投影 seam 的组合）返回 false：
 * 那是 legacy 回退口径的世界，重拉不会带来 dailyUsage。
 */
export function needsDailyUsageBackfill(rows: RowLike[]): boolean {
  let seamSeen = false
  let missing = false
  for (const row of rows) {
    if (row.projectionValues !== undefined) seamSeen = true
    if (row.projectionValues?.dailyUsage === undefined) missing = true
  }
  return seamSeen && missing
}

/**
 * 今日用量（dailyUsage 口径）：对每行取 [本地零点, +24h) 窗口的槽位合计后求和。
 * 用量口径刻意不同于可见性口径 —— 统计的是「今天真实消耗了多少 token」：
 * - 归档会话照计（花掉的 token 不因归档消失；active/todaySessions 仍走 visibleRows 对齐侧边栏）；
 * - 子代理会话由 includeSubagents 开关决定（默认计入）；
 * - 空白会话无用量，排除只是省一次无谓求和。
 */
export function sumTodayUsage(rows: RowLike[], nowMs: number, includeSubagents: boolean): TokenUsageBuckets {
  const total: TokenUsageBuckets = zeroBuckets()
  const start = startOfLocalDay(nowMs)
  const end = start + 86_400_000
  for (const row of rows) {
    if (row.blank === true) continue
    if (!includeSubagents && row.origin === 'subagent') continue
    const b = dailyUsageInWindow(row.projectionValues?.dailyUsage, start, end)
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

/** 由可见行 + 当前速率组装整块视图数据。token 三桶只对今日行求和。
 *  descendantRunning：祖先 id → 运行中的子代理后代数（web UI 的
 *  runningSubagentCount 口径）；自身空闲但后台有子代理在跑的父会话同样算活跃，
 *  与侧边栏的运行中状态灯一致。
 *
 *  todayUsage：调用方预计算的今日用量（dailyUsage 槽位口径）。提供时直接采用，
 *  覆盖下方的 legacy 求和；省略时走 legacy —— updatedAt 落在今日的可见行 ×
 *  各自全生命周期桶。legacy 的已知偏差：跨天会话把历史用量一并计入「今日」。 */
export function buildView(
  visible: RowLike[],
  rates: SpeedRates,
  nowMs: number,
  descendantRunning?: ReadonlyMap<string, number>,
  todayUsage?: TokenUsageBuckets,
): DashView {
  const usage = todayUsage ?? sumUsage(visible.filter((row) => isToday(row.updatedAt, nowMs)))
  let activeCount = 0
  let todayCount = 0
  for (const row of visible) {
    const descRun = row.id === undefined ? 0 : descendantRunning?.get(row.id) ?? 0
    if (row.running === true || descRun > 0) activeCount++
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
