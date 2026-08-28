/**
 * 趋势线序列纯函数层：视图采样、内存单层原始点缓冲（仅保 6 分钟内速度样本）、
 * 单位空间 path 几何。零 React/DOM 依赖。
 * （2026-08-27 范围收缩：趋势仅限速度两指标，档位 1m/3m/5m；
 * 原 35min 原始层 + 5 分钟桶×24h 聚合层随最大窗口缩水整体移除；
 * sparkPaths 的铺满归一化语义同期确立，保持不变。）
 */
import type { DashView } from './stats.ts'

/** 原始层保留窗（覆盖最大档 5min 全分辨率 + 余量）。 */
export const RAW_KEEP_MS = 6 * 60_000
/** 防御硬顶：异常高频注入时直接丢最老点，内存上界与此常量绑定。 */
export const MAX_RAW_POINTS = 720

/** 采样向量固定顺序：[speedIn, speedOut]。 */
const SPEED_FIELDS = ['speedIn', 'speedOut'] as const satisfies readonly (keyof DashView)[]

const DIM = SPEED_FIELDS.length

/** 由当前视图产出固定顺序的 2 元素采样向量。 */
export function viewSample(view: DashView): number[] {
  return SPEED_FIELDS.map((f) => view[f])
}

interface RawPoint { t: number; v: number[] }

function finite(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

const emptyV = (): number[] => new Array<number>(DIM).fill(0)

/**
 * 单层趋势缓冲。语义：
 * - push 后维持不变式 raw[0].t >= lastPushTime - RAW_KEEP_MS；
 *   超龄点弹出即弃（无聚合层）；
 * - 长度恒 ≤ MAX_RAW_POINTS：超顶按最老优先丢弃。
 */
export class TrendBuffer {
  private raw: RawPoint[] = []

  push(t: number, values: readonly number[]): void {
    if (!Number.isFinite(t)) return
    const v = emptyV().map((_, i) => finite(values[i]))
    this.raw.push({ t, v })
    this.evict(t)
  }

  private evict(nowMs: number): void {
    const cutoff = nowMs - RAW_KEEP_MS
    while (this.raw.length > 0 && this.raw[0]!.t < cutoff) this.raw.shift()
    const overflow = this.raw.length - MAX_RAW_POINTS
    if (overflow > 0) this.raw.splice(0, overflow)
  }

  /** 取 [now-rangeMs, now] 内某指标的序列（升序）；index 越界或范围非法时空数组。 */
  series(index: number, rangeMs: number, nowMs: number): Array<{ t: number; v: number }> {
    if (!Number.isInteger(index) || index < 0 || index >= DIM || !(rangeMs > 0)) return []
    const ws = nowMs - rangeMs
    const out: Array<{ t: number; v: number }> = []
    for (const p of this.raw) {
      if (p.t >= ws && p.t <= nowMs) out.push({ t: p.t, v: p.v[index]! })
    }
    return out
  }
}

/** 变化序列双侧余量：窗口 lo 距底、hi 距顶各 12%。 */
const PAD = 0.12
/** 底边绘制上收量：防 stroke 半像素被 overflow:hidden 裁掉；持平序列贴此线。 */
const Y_FLOOR_DRAW = 0.985
/** 零锚定触发阈值：窗口 lo 非负且 ≤ 跨度 5% 时视作「含零窗口」，0 值锚定条带底边。 */
const ZERO_ANCHOR_RATIO = 0.05

/**
 * 序列 → SVG path（viewBox 0..100 × 0..100）。X 按 [now-rangeMs, now] 绝对时间映射
 * （右缘=最新，缓冲年轻时贴右留空）。Y 归一化分三支：
 * - 含零窗口（lo 非负且 ≤ 跨度 5%）：0 值锚定条带底边（y=1，写入前 clamp 到
 *   Y_FLOOR_DRAW），hi 留顶部 PAD 余量——速度序列空闲归零，纯铺满会把零段悬在
 *   88% 处脱离底缘；锚定后零段贴底、峰值仍留呼吸空间；
 * - 其余变化序列（lo≫0 的累计值、含负值兜底）：按窗口 [min,max] 双侧 PAD 铺满
 *   ——lo→底 88%、hi→顶 12%，高值朝上，可见性语义不回退；
 * - 持平退化（span≤0，不分正负）：全部点画在 Y_FLOOR_DRAW 贴底，不画悬空中线。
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
  const xOf = (t: number): number =>
    Math.min(Math.max((t - (nowMs - rangeMs)) / rangeMs, 0), 1)
  const span = hi - lo
  const flat = !(hi > lo)
  const anchorZero = !flat && lo >= 0 && lo <= span * ZERO_ANCHOR_RATIO
  const yOf: (v: number) => number = flat
    ? (): number => Y_FLOOR_DRAW
    : anchorZero
      ? (v: number): number => 1 - (Math.min(Math.max(v, 0), hi) / hi) * (1 - PAD)
      : (v: number): number => {
          const clipped = Math.min(Math.max(v, lo), hi)
          return 1 - (PAD + ((clipped - lo) / span) * (1 - 2 * PAD))
        }
  // y 写入前统一 clamp 到 Y_FLOOR_DRAW：持平分支恰在此线；零锚定分支的 0 值（y=1）
  // 与铺满分支的 [12,88] 都经此兜底，防点被送出条带底缘被 overflow:hidden 裁半像素。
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
