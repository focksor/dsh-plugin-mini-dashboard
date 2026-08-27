/**
 * 趋势线序列纯函数层：视图采样、内存分层缓冲（原始 35min 全分辨率 +
 * 5min 定宽桶聚合回看 24h）、单位空间 path 几何。零 React/DOM 依赖。
 */
import type { MetricId } from '../config.ts'
import type { DashView } from './stats.ts'

/** 原始层保留窗（覆盖 30m 档全分辨率 + 余量）。 */
export const RAW_KEEP_MS = 35 * 60_000
/** 聚合层桶宽。 */
export const BUCKET_MS = 5 * 60_000
/** 聚合层最长回看。 */
export const COARSE_KEEP_MS = 24 * 3_600_000
/** 防御硬顶：等时刻连发时原始层数量上限。 */
const MAX_RAW_POINTS = 6_000

const TREND_FIELDS = [
  'activeCount', 'todayCount', 'speedIn', 'speedOut',
  'todayIn', 'todayOut', 'todayCacheRead', 'todayCacheWrite',
] as const satisfies readonly (keyof DashView)[]

const DIM = TREND_FIELDS.length

const INDEX_OF: Record<MetricId, number> = {
  active: 0,
  todaySessions: 1,
  speedIn: 2,
  speedOut: 3,
  todayIn: 4,
  todayOut: 5,
  cacheRead: 6,
  cacheWrite: 7,
}

/** 由当前视图产出固定顺序的 8 元素采样向量。 */
export function viewSample(view: DashView): number[] {
  return TREND_FIELDS.map((f) => view[f])
}

interface RawPoint { t: number; v: number[] }
interface Acc { idx: number; sum: number[]; n: number }

function finite(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

const emptyV = (): number[] => new Array<number>(DIM).fill(0)

/**
 * 分层趋势缓冲。语义：
 * - push 后维持不变式 raw[0].t >= lastPushTime - RAW_KEEP_MS；
 *   弹出的超龄点按 floor(t/BUCKET_MS) 归桶累加（升序到达 ⇒ 单调追加，
 *   仅最后一个桶可继续接收成员）；
 * - series 恰好拼接 [ws=cutoff 内] 的粗桶中点均值与原始点；两层时间域
 *   以 lastPushTime-RAM_KEEP_MS 为界互不相交，无重复计数。
 */
export class TrendBuffer {
  private raw: RawPoint[] = []
  private coarse: Acc[] = []
  private lastT = -Infinity

  push(t: number, values: readonly number[]): void {
    if (!Number.isFinite(t)) return
    this.lastT = t
    const v = emptyV().map((_, i) => finite(values[i]))
    this.raw.push({ t, v })
    if (this.raw.length > MAX_RAW_POINTS) this.fold(t, true)
    this.fold(t, false)
  }

  private fold(nowMs: number, forceOne: boolean): void {
    const cutoff = nowMs - RAW_KEEP_MS
    while (
      this.raw.length > 0 &&
      (forceOne ? this.raw.length > MAX_RAW_POINTS : this.raw[0]!.t < cutoff)
    ) {
      const point = this.raw.shift()!
      const bi = Math.floor(point.t / BUCKET_MS)
      const last = this.coarse[this.coarse.length - 1]
      if (last !== undefined && last.idx === bi) {
        for (let i = 0; i < DIM; i++) last.sum[i]! += point.v[i]!
        last.n += 1
      } else {
        this.coarse.push({ idx: bi, sum: [...point.v], n: 1 })
      }
    }
    const keepFrom = nowMs - COARSE_KEEP_MS
    while (this.coarse.length > 0 && (this.coarse[0]!.idx + 1) * BUCKET_MS < keepFrom) {
      this.coarse.shift()
    }
  }

  /** 取 [now-rangeMs, now] 内某指标的序列（升序）；index 越界或不足两点域时为空数组。 */
  series(index: number, rangeMs: number, nowMs: number): Array<{ t: number; v: number }> {
    if (!Number.isInteger(index) || index < 0 || index >= DIM || !(rangeMs > 0)) return []
    const ws = nowMs - rangeMs
    const out: Array<{ t: number; v: number }> = []
    for (const acc of this.coarse) {
      const rep = (acc.idx + 0.5) * BUCKET_MS
      if (rep >= ws && rep <= nowMs) out.push({ t: rep, v: acc.sum[index]! / acc.n })
    }
    for (const p of this.raw) {
      if (p.t >= ws && p.t <= nowMs) out.push({ t: p.t, v: p.v[index]! })
    }
    return out
  }
}

/** 非负分支顶部余量：峰值距条带顶 12%。 */
const PAD_TOP = 0.12
/** 含负分支双侧余量：沿用旧 [min,max] 归一化间距。 */
const PAD_BOTH = 0.12
/** 底边绘制上收量：防 stroke 半像素被 overflow:hidden 裁掉。 */
const Y_FLOOR_DRAW = 0.985

/**
 * 序列 → SVG path（viewBox 0..100 × 0..100）。X 按 [now-rangeMs, now] 绝对时间映射
 * （右缘=最新，缓冲年轻时贴右留空）。Y 归一化分三支：
 * - 全非负（速度/累计值永不为负）：以 0 锚定条带底边、峰值带 PAD_TOP 顶部余量；
 *   y 写入前统一 clamp 到 Y_FLOOR_DRAW，故 v=0 实际绘制位为底边上收 1.5%；
 * - 非负持平退化：不再画悬空中线，直接贴底；
 * - 含负值窗口（真负值兜底）：沿用旧 [min,max] 加 PAD_BOTH 双侧余量归一化，
 *   高值朝上；含负持平退化为 y=50 水平中线。
 * points<2 返回空串。
 */
export function sparkPaths(
  points: Array<{ t: number; v: number }>,
  rangeMs: number,
  nowMs: number,
): { line: string; area: string } {
  if (points.length < 2 || !(rangeMs > 0)) return { line: '', area: '' }
  let lo = Number.POSITIVE_INFINITY
  let hi = Number.NEGATIVE_INFINITY
  for (const p of points) {
    if (p.v < lo) lo = p.v
    if (p.v > hi) hi = p.v
  }
  const spanY = hi - lo
  const xOf = (t: number): number =>
    Math.min(Math.max((t - (nowMs - rangeMs)) / rangeMs, 0), 1)
  let yOf: (v: number) => number
  if (lo >= 0) {
    // 全非负：零锚定底边（单位空间 y=1），峰值带上收至顶部余量线。
    const maxV = Math.max(hi, Number.EPSILON)
    yOf =
      spanY > 0
        ? (v: number): number => 1 - (v / maxV) * (1 - PAD_TOP)
        : () => Y_FLOOR_DRAW
  } else if (!(spanY > 0)) {
    yOf = () => 0.5
  } else {
    yOf = (v: number): number => {
      const clipped = Math.min(Math.max(v, lo), hi)
      return 1 - (PAD_BOTH + ((clipped - lo) / spanY) * (1 - 2 * PAD_BOTH))
    }
  }
  // y 写入前统一 clamp 到 Y_FLOOR_DRAW：非负分支 v=0 的单位空间 1.0 收到 0.985，
  // 避免 stroke 恰好压 viewBox 边缘被 overflow:hidden 裁半像素；其余分支不受影响。
  const pyOf = (y: number): number => Math.min(y, Y_FLOOR_DRAW) * 100
  let line = ''
  for (let i = 0; i < points.length; i++) {
    const px = (xOf(points[i]!.t) * 100).toFixed(2)
    const py = pyOf(yOf(points[i]!.v)).toFixed(2)
    line += `${i === 0 ? 'M' : 'L'}${px} ${py}`
  }
  const xFirst = (xOf(points[0]!.t) * 100).toFixed(2)
  const xLast = (xOf(points[points.length - 1]!.t) * 100).toFixed(2)
  const area = `${line} L${xLast} 100 L${xFirst} 100 Z`
  return { line, area }
}
