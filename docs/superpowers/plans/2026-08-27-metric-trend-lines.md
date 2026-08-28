# 悬浮窗指标趋势线 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为悬浮窗八个指标的背景处添加可选变化趋势线（sparkline），范围六档（1m/5m/30m/1h/5h/1d），配置页逐指标开关。

**Architecture:** 单数组配置字段 `metricTrends`（`"<metricId>:<range>"` 编码）+ 客户端内存分层序列缓冲 `TrendBuffer`（原始点保 35min 全分辨率、5min 桶聚合回看 24h）+ Grid 卡片 / Detail 行背景垫 SVG sparkline；⚙ 浮层与设置页共用 `SortableVisibleList` 行尾下拉控件。

**Tech Stack:** TypeScript(strict) + React 18 + schemastery + esbuild 双入口 + node:test/jsdom。Spec：`docs/superpowers/specs/2026-08-27-metric-trend-lines-design.md`。

## Global Constraints

- 配置只新增一个顶层字段 `metricTrends: string[]`，默认 `['speedIn:5m', 'speedOut:5m']`；settings 写路径 `set(field, value)` 只接受顶层标量/整体数组。
- 范围枚举唯一事实源：`type TrendRange = '1m' | '5m' | '30m' | '1h' | '5h' | '1d'`，毫秒映射 `{60000,300000,1800000,3600000,18000000,86400000}`。
- 历史仅内存；不做 localStorage；面板隐藏（×关闭）时继续采样、总开关关闭时暂停（对 spec §2 的修正，理由：OverlayRoot 返回 null 但组件常驻挂载，继续采样让重开窗口有完整历史）。
- Compact 布局不渲染趋势线；Grid 用面积填充渐变、Detail 仅描边。
- 序列不足 2 点不渲染任何 SVG 节点；部件不得对 buffer 做 `instanceof` 检查（跨 esbuild bundle 传实例靠结构鸭子类型）。
- `npx tsc --noEmit` strict 通过；测试命令 `pnpm test`（pretest 自动 esbuild 出 `.testout/*.mjs`）；git 提交一律显式 `git add <文件>`（工作区存在无关未跟踪调试文件）。
- 命名统一：ID 前缀 `dsh-mdb-trend`；词典键 `trendOff/trend1m/trend5m/trend30m/trend1h/trend5h/trend1d`。

---

### Task 1: 配置面——metricTrends 字段、清洗与读取助手

**Files:**
- Modify: `src/config.ts`
- Test: `test/config.test.mjs`

**Interfaces:**
- Consumes: 现有 `METRIC_BASE_ORDER`、`normalizeConfig()`、schema `Config`。
- Produces（后续任务依赖的精确签名）：`type TrendRange = '1m'|'5m'|'30m'|'1h'|'5h'|'1d'`；`const TREND_RANGE_MS: Record<TrendRange,number>`；`const TREND_DEFAULTS: ['speedIn:5m','speedOut:5m']`；`function encodeTrendToken(id: MetricId, range: TrendRange): string`；`function parseTrendToken(token: unknown): { id: MetricId; range: TrendRange } | null`；`function trendMap(cfg: MiniDashboardConfig): ReadonlyMap<MetricId, TrendRange>`；`MiniDashboardConfig.metricTrends: string[]`；`normalizeConfig` 同时清洗 `metricTrends`。

- [ ] **Step 1: 写失败测试**

`test/config.test.mjs` 顶部 import 行替换：

```js
// 旧：
import { NS, Config, CONFIG_DEFAULTS } from '../src/config.ts'
// 新：
import {
  NS, Config, CONFIG_DEFAULTS, normalizeConfig,
  parseTrendToken, trendMap, TREND_DEFAULTS,
} from '../src/config.ts'
```

文件末尾追加：

```js
// ===== metricTrends 趋势线配置 =====

test('metricTrends 默认值：速度两条', () => {
  assert.deepEqual(CONFIG_DEFAULTS.metricTrends, ['speedIn:5m', 'speedOut:5m'])
  assert.deepEqual(Config({}).metricTrends, TREND_DEFAULTS)
})

test('parseTrendToken 合法/非法矩阵', () => {
  assert.deepEqual(parseTrendToken('cacheRead:1d'), { id: 'cacheRead', range: '1d' })
  assert.equal(parseTrendToken('banana:5m'), null, '未知指标')
  assert.equal(parseTrendToken('active:9h'), null, '未知范围')
  assert.equal(parseTrendToken('active'), null, '缺分隔符')
  assert.equal(parseTrendToken('a:b:c'), null, '多段')
  assert.equal(parseTrendToken(null), null)
})

test('normalizeConfig 清洗脏元素并去重保首个', () => {
  const cleaned = normalizeConfig(Config({
    metricTrends: ['nonsense', 'active:9h', 'speedIn:5m', 'speedIn:1m', 'todayOut:1h'],
  }))
  assert.deepEqual(cleaned.metricTrends, ['speedIn:5m', 'todayOut:1h'])
})

test('非数组 metricTrends 清洗为空且不抛', () => {
  const bogus = { ...CONFIG_DEFAULTS, metricTrends: 'oops' }
  assert.doesNotThrow(() => normalizeConfig(bogus))
  assert.deepEqual(normalizeConfig(bogus).metricTrends, [])
})

test('trendMap 输出指标→范围映射且容忍缺失字段', () => {
  const map = trendMap({ ...CONFIG_DEFAULTS })
  assert.equal(map.get('speedIn'), '5m')
  assert.equal(map.get('speedOut'), '5m')
  assert.equal(map.has('active'), false)
  assert.equal(trendMap({ ...CONFIG_DEFAULTS, metricTrends: undefined }).size, 0)
})
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test --experimental-strip-types test/config.test.mjs`
Expected: FAIL（`parseTrendToken` 等导出不存在 / 字段缺失）

- [ ] **Step 3: 实现**

`src/config.ts` 三处插入。① 在 `METRIC_UNION` 定义之后追加常量块：

```ts
/** 趋势线时间范围档位。 */
export type TrendRange = '1m' | '5m' | '30m' | '1h' | '5h' | '1d'

/** 各档位对应毫秒宽。 */
export const TREND_RANGE_MS: Record<TrendRange, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '5h': 18_000_000,
  '1d': 86_400_000,
}

/** 各指标趋势线默认值：速度类开 5 分钟，其余关闭（用户选定）。 */
export const TREND_DEFAULTS: readonly ['speedIn:5m', 'speedOut:5m'] = ['speedIn:5m', 'speedOut:5m']
```

② 接口与默认值/schema 加字段（接口中 `metricOrder` 注释行后）：

```ts
  /** 指标显示顺序（整组覆盖写） */
  metricOrder: MetricId[]
  /** 各指标趋势线 `"id:range"` 编码数组；未列出的指标为关闭 */
  metricTrends: string[]
```

```ts
  metricOrder: [...METRIC_BASE_ORDER],
  metricTrends: [...TREND_DEFAULTS],
}
```

schema 尾部同位插入：

```ts
  metricOrder: z.array(z.string()).default([...METRIC_BASE_ORDER]),
  metricTrends: z.array(z.string()).default([...TREND_DEFAULTS]),
})
```

③ `normalizeConfig` 之后追加三个函数：

```ts
/** 解析单个 `"id:range"` 趋势编码；非法输入一律返回 null。 */
export function parseTrendToken(token: unknown): { id: MetricId; range: TrendRange } | null {
  if (typeof token !== 'string') return null
  const cut = token.indexOf(':')
  if (cut <= 0 || token.indexOf(':', cut + 1) !== -1) return null
  const id = token.slice(0, cut)
  const range = token.slice(cut + 1)
  if (!(METRIC_BASE_ORDER as readonly string[]).includes(id)) return null
  if (!Object.hasOwn(TREND_RANGE_MS, range)) return null
  return { id: id as MetricId, range: range as TrendRange }
}

export function encodeTrendToken(id: MetricId, range: TrendRange): string {
  return `${id}:${range}`
}

/** 整份配置的 指标→范围 映射；对缺失/脏数据防御式清洗（首个生效）。 */
export function trendMap(cfg: MiniDashboardConfig): ReadonlyMap<MetricId, TrendRange> {
  const out = new Map<MetricId, TrendRange>()
  const tokens = Array.isArray(cfg.metricTrends) ? cfg.metricTrends : []
  for (const tok of tokens) {
    const parsed = parseTrendToken(tok)
    if (parsed !== null && !out.has(parsed.id)) out.set(parsed.id, parsed.range)
  }
  return out
}
```

`normalizeConfig` 的 return 改为同时清洗（保持原 metricOrder 逻辑不动）：

```ts
  const cleanTrends: string[] = []
  const seenTrend = new Set<string>()
  const rawTrends = Array.isArray(cfg.metricTrends) ? cfg.metricTrends : []
  for (const tok of rawTrends) {
    const parsed = parseTrendToken(tok)
    if (parsed === null || seenTrend.has(parsed.id)) continue
    seenTrend.add(parsed.id)
    cleanTrends.push(encodeTrendToken(parsed.id, parsed.range))
  }
  return { ...cfg, metricOrder: seen, metricTrends: cleanTrends }
```

- [ ] **Step 4: 运行确认通过**

Run: `node --test --experimental-strip-types test/config.test.mjs && pnpm test && npx tsc --noEmit`
Expected: PASS（既有空对象 deepEqual 测试自动纳入新默认值）

- [ ] **Step 5: Commit**

```bash
git add src/config.ts test/config.test.mjs
git commit -m "feat(config): metricTrends 单字段配置面与清洗助手"
```

### Task 2: 核心序列层——TrendBuffer 分层缓冲与 sparkPaths 几何

**Files:**
- Create: `src/core/trend.ts`
- Test: `test/trend.test.mjs`

**Interfaces:**
- Consumes: Task 1 的 `MetricId`（`../config.ts`）、现有 `DashView`（`./stats.ts`）。
- Produces（后续任务依赖的精确签名）：
  - `export const RAW_KEEP_MS = 3_500_000`（35min）、`export const BUCKET_MS = 300_000`（5min）、`export const COARSE_KEEP_MS = 86_400_000`（24h）
  - `export function viewSample(view: DashView): number[]`（8 元素，固定顺序 active/todaySessions/speedIn/speedOut/todayIn/todayOut/cacheRead/cacheWrite）
  - `export class TrendBuffer { push(t: number, values: readonly number[]): void; series(index: number, rangeMs: number, nowMs: number): Array<{ t: number; v: number }> }`
  - `export function sparkPaths(points: Array<{ t: number; v: number }>, rangeMs: number, nowMs: number): { line: string; area: string }`
- 约束：类不持有 Node/DOM API；`push` 假定 t 单调不减（防御性容忍乱序，仅可能造成单桶均值微小偏差）；非有限数值按 0 折入。

- [ ] **Step 1: 写失败测试**

创建 `test/trend.test.mjs`：

```js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  TrendBuffer, viewSample, sparkPaths,
  RAW_KEEP_MS, BUCKET_MS, COARSE_KEEP_MS,
} from '../src/core/trend.ts'
import { buildView } from '../src/core/stats.ts'

const N8 = (a) => [a[0] ?? 0, a[1] ?? 0, a[2] ?? 0, a[3] ?? 0, a[4] ?? 0, a[5] ?? 0, a[6] ?? 0, a[7] ?? 0]

test('viewSample 与 DashView 字段一一对应', () => {
  const view = buildView([], { inPerSec: 1.5, outPerSec: 2.5 }, Date.now())
  assert.deepEqual(viewSample(view), [0, 0, 1.5, 2.5, 0, 0, 0, 0])
})

test('原始层保留 35 分钟内全分辨率', () => {
  const buf = new TrendBuffer()
  const T0 = 1_800_000_000_000
  for (let i = 0; i < 10; i++) buf.push(T0 + i * 1000, N8([i]))
  // 窗口 30min：10 点全部保留
  assert.equal(buf.series(0, 30 * 60_000, T0 + 9000).length, 10)
})

test('超龄点折入 5 分钟聚合桶，桶代表时刻取中点', () => {
  const buf = new TrendBuffer()
  const T0 = 1_800_000_000_000 - 40 * 60_000 // 基准前移，制造超龄
  // 同一 5 分钟桶内的三点：t=…00/60/120s
  buf.push(T0, N8([4]))           // 桶 idx = floor(T0/BW)
  buf.push(T0 + 60_000, N8([6]))
  buf.push(T0 + 120_000, N8([8]))
  buf.push(T0 + 40 * 60_000, N8([1])) // 新鲜点推进 fold
  const pts = buf.series(0, COARSE_KEEP_MS, T0 + 40 * 60_000)
  const coarse = pts.filter((p) => p.t < T0 + 40 * 60_000)
  assert.equal(coarse.length, 1)
  const mid = Math.floor((T0 / BUCKET_MS) * BUCKET_MS + BUCKET_MS / 2)
  assert.equal(coarse[0].t, mid)
  assert.equal(coarse[0].v, 6) // (4+6+8)/3
})

test('series 六档窗口裁剪正确且区间外点不出现', () => {
  const buf = new TrendBuffer()
  const NOW = 1_800_000_000_000
  buf.push(NOW - 90 * 60_000, N8([9]))   // 只属于 1h 以上窗口
  buf.push(NOW - 40 * 60_000, N8([7]))   // 属于 1h/5h/1d
  buf.push(NOW - 30_000, N8([5]))
  buf.push(NOW, N8([1]))
  assert.equal(buf.series(0, 60_000, NOW).map((p) => p.v).join(','), '5,1')
  assert.ok(buf.series(0, 5 * 60_000, NOW).every((p) => p.t >= NOW - 300_000))
  assert.equal(buf.series(0, 86_400_000, NOW).length, 4)
})

test('长跑内存有界（模拟 36 小时 @1 分钟采样）', () => {
  const buf = new TrendBuffer()
  const base = 1_800_000_000_000
  let t = base
  for (; t < base + 36 * 3_600_000; t += 60_000) buf.push(t, N8([t % 7]))
  const total = buf.series(0, COARSE_KEEP_MS, t).length
  assert.ok(total <= 24 * 12 + 36, `层数上限=${total}`) // 288 桶 + 35min 原始点余量
})

test('非有限值按 0 折入；坏索引返回空', () => {
  const buf = new TrendBuffer()
  buf.push(1000, [NaN, undefined, Infinity, 0, 0, 0, 5, 6])
  const got = buf.series(0, 60_000, 2000)
  assert.equal(got.length, 1)
  assert.deepEqual(got[0].v.slice(0, 3), [0, 0, 0])
  assert.deepEqual(got[0].v.slice(6), [5, 6])
  assert.deepEqual(buf.series(9, 60_000, 2000), [])
  assert.deepEqual(buf.series(-1, 60_000, 2000), [])
})

test('sparkPaths：min/max 归一化、持平中线、X 绝对时间锚定', () => {
  const range = 100_000
  const now = 1_800_000_000_000
  const rising = sparkPaths([
    { t: now - 50_000, v: 0 },
    { t: now, v: 10 },
  ], range, now)
  assert.match(rising.line, /^M[\d.]+ [\d.]+/)
  assert.match(rising.area, / Z$/)
  const [mY, lY] = rising.line.match(/([\d.]+) (?=M|L|$)/g) ?? []
  // 第一条 y 应在下半区（低值），末条在上半区
  const y0 = Number(rising.line.split(' ')[1])
  const y1 = Number(rising.line.split('L ')[1]?.split(' ')[0])
  assert.ok(y0 > y1, `低值应在下 y0=${y0} y1=${y1}`)
  // 年轻缓冲：曲线贴右（首点 x > 50）
  assert.ok(Number(rising.line.split(' ')[0]) > 50)
  const flat = sparkPaths([{ t: now - 50_000, v: 3 }, { t: now, v: 3 }], range, now)
  const ys = flat.line.replace('M ', '').split(' L ').map((pair) => Number(pair.split(' ')[1]))
  assert.ok(ys.every((y) => Math.abs(y - 50) < 0.01), `持平应为 y=50 中线 ${ys}`)
  assert.deepEqual(sparkPaths([{ t: now, v: 1 }], range, now), { line: '', area: '' })
})
```

- [ ] **Step 2: 运行确认失败**

Run: `node --test --experimental-strip-types test/trend.test.mjs`
Expected: FAIL with Cannot find module（或导出不存在）

- [ ] **Step 3: 实现 core/trend.ts**

```ts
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

const PAD = 0.12

/**
 * 序列 → SVG path（viewBox 0..100 × 0..100）。X 按 [now-rangeMs, now] 绝对时间映射
 * （右缘=最新，缓冲年轻时贴右留空）；Y 取窗口 min/max 加 PAD*span 余量归一化，
 * 高值朝上；持平退化为 y=50 水平中线。points<2 返回空串。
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
  const yOf =
    spanY > 0
      ? (v: number): number => {
          const clipped = Math.min(Math.max(v, lo), hi)
          return 1 - (PAD + ((clipped - lo) / spanY) * (1 - 2 * PAD))
        }
      : () => 0.5
  let line = ''
  for (let i = 0; i < points.length; i++) {
    const px = (xOf(points[i]!.t) * 100).toFixed(2)
    const py = (yOf(points[i]!.v) * 100).toFixed(2)
    line += `${i === 0 ? 'M' : 'L'}${px} ${py}`
  }
  const xFirst = (xOf(points[0]!.t) * 100).toFixed(2)
  const xLast = (xOf(points[points.length - 1]!.t) * 100).toFixed(2)
  const area = `${line} L${xLast} 100 L${xFirst} 100 Z`
  return { line, area }
}
```

注意：Step 1 测试里的「非有限值」用例与本实现共同构成该行为契约，无额外修正说明。

- [ ] **Step 4: 运行确认通过**

Run: `node --test --experimental-strip-types test/trend.test.mjs && npx tsc --noEmit`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/core/trend.ts test/trend.test.mjs
git commit -m "feat(core): TrendBuffer 分层序列缓冲与 sparkPaths 几何"
```

### Task 3: 渲染层——TrendSpark 组件接入 Grid/Detail 背景

**Files:**
- Modify: `src/client/layouts.tsx`
- Modify: `scripts/build.mjs`（新增 layouts 测试副本入口）
- Test: `test/layouts.test.mjs`（新建）

**Interfaces:**
- Consumes: Task 1 `trendMap/TREND_RANGE_MS/MetricId`；Task 2 `TrendBuffer/sparkPaths/viewSample 不需要在此用`。
- Produces（后续任务依赖的精确签名）：
  - `LayoutProps` 增加可选字段 `buf?: TrendBuffer`
  - `export function TrendSpark(props: { cfg: MiniDashboardConfig; buf?: TrendBuffer; metricKey: MetricId; area: boolean }): React.ReactElement | null`
  - GridLayout / DetailLayout 每个指标格行内渲染 `<TrendSpark cfg={cfg} buf={buf} metricKey={cell.key as MetricId} area={grid ? true : false}/>`；SVG 带 `className="dsh-mdb-trend"` 与 `aria-hidden`
  - 禁止 instanceof 检查 buffer；组件只调用 `buf.series(...)`

- [ ] **Step 1: 新增构建副本**

`scripts/build.mjs` 在 GearPopover 副本块之后追加：

```js
// Layouts 独立副本：sparkline 渲染冒烟
await build({
  entryPoints: ['src/client/layouts.tsx'],
  outfile: '.testout/layouts.mjs',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'chrome120',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', 'react-dom/client'],
})
```

- [ ] **Step 2: 写失败测试**

创建 `test/layouts.test.mjs`：

```js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' })
globalThis.window = dom.window
globalThis.document = dom.window.document

const React = (await import('react')).default
const { createRoot } = await import('react-dom/client')
const { act } = React
const { GridLayout, DetailLayout, CompactLayout } = await import('../.testout/layouts.mjs')
const { TrendBuffer } = await import('../src/core/trend.ts')
import { CONFIG_DEFAULTS } from '../src/config.ts'

const NOW = 1_800_000_000_000

function fedBuf() {
  const buf = new TrendBuffer()
  buf.push(NOW - 60_000, [1, 2, 10, 20, 100, 50, 7, 8])
  buf.push(NOW - 30_000, [2, 3, 14, 26, 140, 66, 9, 9])
  buf.push(NOW, [3, 4, 18, 32, 180, 82, 11, 10])
  return buf
}

async function renderComp(el) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(el))
  return { container, unmount: async () => { await act(async () => root.unmount()); container.remove() } }
}

const t = (k) => k

test('Grid：配置了趋势的指标卡背景出现 svg（面积+描边两条 path）', async () => {
  const cfg = { ...CONFIG_DEFAULTS, metricTrends: ['speedIn:5m'] }
  const p = await renderComp(React.createElement(GridLayout, {
    view: { activeCount: 0, todayCount: 0, todayIn: 0, todayOut: 0, todayCacheRead: 0, todayCacheWrite: 0, speedIn: 12, speedOut: 5 },
    cfg, t, buf: fedBuf(),
  }))
  try {
    const svgs = p.container.querySelectorAll('svg.dsh-mdb-trend')
    assert.equal(svgs.length, 1, '只有 speedIn 一张')
    assert.equal(svgs[0].querySelectorAll('path').length, 2, 'area+line')
    assert.equal(svgs[0].getAttribute('preserveAspectRatio'), 'none')
  } finally { await p.unmount() }
})

test('Detail：仅描边一条 path 且不破坏行结构', async () => {
  const cfg = { ...CONFIG_DEFAULTS, layout: 'detail', metricTrends: ['speedIn:5m', 'speedOut:5m'] }
  const p = await renderComp(React.createElement(DetailLayout, {
    view: { activeCount: 0, todayCount: 0, todayIn: 0, todayOut: 0, todayCacheRead: 0, todayCacheWrite: 0, speedIn: 12, speedOut: 5 },
    cfg, t, buf: fedBuf(),
  }))
  try {
    const svgs = p.container.querySelectorAll('svg.dsh-mdb-trend')
    assert.equal(svgs.length, 2)
    for (const s of svgs) assert.equal(s.querySelectorAll('path').length, 1)
  } finally { await p.unmount() }
})

test('未配置/缓冲不足两点时不渲染；Compact 恒为 0', async () => {
  const props = (metricTrends) => ({
    view: { activeCount: 0, todayCount: 0, todayIn: 0, todayOut: 0, todayCacheRead: 0, todayCacheWrite: 0, speedIn: 12, speedOut: 5 },
    cfg: { ...CONFIG_DEFAULTS, metricTrends }, t,
  })
  const none = await renderComp(React.createElement(GridLayout, { ...props(['active:1m']), buf: fedBuf() }))
  assert.equal(none.container.querySelectorAll('.dsh-mdb-trend').length, 0)
  await none.unmount()
  const thin = await renderComp(React.createElement(GridLayout, { ...props(['speedIn:1m']), buf: (() => { const b = new TrendBuffer(); b.push(NOW, [0,0,1,0,0,0,0,0]); return b })() }))
  assert.equal(thin.container.querySelectorAll('.dsh-mdb-trend').length, 0)
  await thin.unmount()
  const compact = await renderComp(React.createElement(CompactLayout, { ...props(['speedIn:5m']), buf: fedBuf() }))
  assert.equal(compact.container.querySelectorAll('.dsh-mdb-trend').length, 0)
  await compact.unmount()
})
```

- [ ] **Step 3: 运行确认失败**

Run: `pnpm build && node --test --experimental-strip-types test/layouts.test.mjs`
Expected: FAIL（`svg.dsh-mdb-trend` 数量不符）

- [ ] **Step 4: 实现 layouts.tsx（以本步完整代码为准）**

① 文件头部导入与 LayoutProps 整体替换为：

```tsx
import { useId } from 'react'
import type { MiniDashboardConfig, MetricId } from '../config.ts'
import { TREND_RANGE_MS, trendMap } from '../config.ts'
import { formatRate, formatTokens } from '../core/format.ts'
import type { DashView } from '../core/stats.ts'
import { sparkPaths, type TrendBuffer } from '../core/trend.ts'

export interface LayoutProps {
  view: DashView
  cfg: MiniDashboardConfig
  t: (key: string) => string
  /** 趋势序列缓冲；compact 布局不消费。跨 bundle 按结构使用，禁止 instanceof。 */
  buf?: TrendBuffer
}
```

② 在 `metricCells` 函数之后新增索引表与绘制件：

```tsx
/** 与 core/trend.ts 的 viewSample 固定顺序一致。 */
function INDEX_OF_TREND(id: MetricId): number {
  switch (id) {
    case 'active': return 0
    case 'todaySessions': return 1
    case 'speedIn': return 2
    case 'speedOut': return 3
    case 'todayIn': return 4
    case 'todayOut': return 5
    case 'cacheRead': return 6
    case 'cacheWrite': return 7
  }
}

/** 单指标背景 sparkline；无配置或窗口内不足 2 点渲染 null。 */
export function TrendSpark({ cfg, buf, metricKey, area }: {
  cfg: MiniDashboardConfig
  buf?: TrendBuffer
  metricKey: MetricId
  area: boolean
}): React.ReactElement | null {
  // useId 必须先于任何早退调用，保证钩子顺序稳定
  const gid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const range = trendMap(cfg).get(metricKey)
  if (range === undefined || buf === undefined) return null
  const now = Date.now()
  const rangeMs = TREND_RANGE_MS[range]
  const paths = sparkPaths(buf.series(INDEX_OF_TREND(metricKey), rangeMs, now), rangeMs, now)
  if (paths.line === '') return null
  return (
    <svg
      aria-hidden
      className="dsh-mdb-trend"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
    >
      {area ? (
        <>
          <defs>
            <linearGradient id={`dsh-mdb-tg-${gid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="color-mix(in srgb, currentColor 14%, transparent)" />
              <stop offset="1" stopColor="transparent" />
            </linearGradient>
          </defs>
          <path d={paths.area} fill={`url(#dsh-mdb-tg-${gid})`} stroke="none" />
        </>
      ) : null}
      <path
        d={paths.line}
        fill="none"
        stroke="color-mix(in srgb, currentColor 45%, transparent)"
        strokeWidth={1}
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}
```

③ GridLayout 整函数替换为：

```tsx
/** 网格卡片：列数可配置，格子按 metricOrder 排列；配置了趋势的卡背景垫 sparkline。 */
export function GridLayout({ view, cfg, t, buf }: LayoutProps): React.ReactElement {
  const cells = metricCells(view, cfg, t)
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cfg.gridColumns}, minmax(0, 1fr))`, gap: 4 }}>
      {cells.map((cell) => (
        <div
          key={cell.key}
          style={{
            position: 'relative',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            gap: 1,
            padding: '4px 6px',
            borderRadius: 6,
            background: 'color-mix(in srgb, currentColor 6%, transparent)',
            minWidth: 0,
          }}
        >
          <TrendSpark cfg={cfg} buf={buf} metricKey={cell.key as MetricId} area={true} />
          <span style={{ ...valueStyle, position: 'relative' }}>{cell.value}</span>
          <span style={{ ...labelStyle, position: 'relative', overflow: 'hidden', textOverflow: 'ellipsis' }}>{cell.label}</span>
        </div>
      ))}
    </div>
  )
}
```

④ DetailLayout 整函数替换为：

```tsx
/** 详细列表：每指标一行「标签 …… 数值」，背景垫仅描边的 sparkline。 */
export function DetailLayout({ view, cfg, t, buf }: LayoutProps): React.ReactElement {
  const cells = metricCells(view, cfg, t)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      {cells.map((cell) => (
        <div key={cell.key} style={{ ...rowStyle, position: 'relative' }}>
          <TrendSpark cfg={cfg} buf={buf} metricKey={cell.key as MetricId} area={false} />
          <span style={{ ...labelStyle, position: 'relative' }}>{cell.label}</span>
          <span style={{ flex: 1, borderBottom: '1px dotted color-mix(in srgb, currentColor 25%, transparent)' }} />
          <span style={{ ...valueStyle, position: 'relative' }}>{cell.value}</span>
        </div>
      ))}
    </div>
  )
}
```

⑤ CompactLayout 保持原样不动。

- [ ] **Step 5: 运行确认通过**

Run: `pnpm build && node --test --experimental-strip-types test/layouts.test.mjs && pnpm test && npx tsc --noEmit`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/client/layouts.tsx scripts/build.mjs test/layouts.test.mjs
git commit -m "feat(ui): 指标卡背景 sparkline(TrendSpark) 接入 Grid/Detail"
```

### Task 3b: 用户需求修正——趋势线改为独立条带，不与指标文字重叠

> 用户指令（执行期）：「趋势线不要与指标文字重叠」。原 §3 的「绝对定位铺满格子背景」
> 设计废弃：TrendSpark 从铺满卡片背景改为在卡片内容流末尾预留一条独立绘区条带
> （Grid 卡片置于数值/标签之下；Detail 行由单行结构变为「行内容+条带」两段）。
> 无配置或样本不足时组件仍返回 null，条带不占任何空间。spec 文档的对应句在 Task 6 一并修正。

**Files:**
- Modify: `src/client/layouts.tsx`（仅 TrendSpark 与 GridLayout/DetailLayout 的接入方式）
- Test: `test/layouts.test.mjs`
- Test: `test/float.test.mjs`（仅趋势用例选择器跟随结构调整，两行）

**Interfaces:**
- Consumes: Task 2 `sparkPaths`、Task 1 `trendMap/TREND_RANGE_MS` 不变。
- Produces:
  - `TrendSpark` 同签名 `{ cfg, buf, metricKey, area }`，但返回**块级条带容器**：外层 `div.dsh-mdb-trend`（`position:relative; height:16px; width:100%; margin-top:2px; overflow:hidden; pointerEvents:none`），内层 svg absolute 铺满该条带（不再触碰格子的其它区域）
  - GridLayout 卡片子元素顺序：value → label → `<TrendSpark …>`；value/label 恢复普通样式（删除原先为穿透背景而加的 `position:relative` 抬升）
  - DetailLayout 外层每项变为列容器，内部保留原单行结构，其后追加 `<TrendSpark area={false}>`
  - 禁止 instanceof buffer；useId 先于早退

- [ ] **Step 1: 更新失败测试**

`test/layouts.test.mjs` 全部选择器从 `'svg.dsh-mdb-trend'` 改为 `'.dsh-mdb-trend'`（计数断言不变：Grid 配置一项=1 个容器、Detail 两项=2、compact/未配置/单点=0）。追加不重叠契约断言——Test 1 内追加：

```js
    const strip = p.container.querySelector('.dsh-mdb-trend')
    assert.equal(strip.style.position, 'relative', '条带走常规文档流，非绝对定位覆盖')
    assert.equal(strip.style.height, '16px', '固定条带高')
    const svgInStrip = strip.querySelector('svg')
    assert.notEqual(svgInStrip, null)
```

并断言 value span 已无 `position:relative` 抬升：

```js
    const card = strip.parentElement
    const valueSpan = [...card.children].find((el) => el.textContent !== '' && el.tagName === 'SPAN')
    assert.notEqual(valueSpan.style.position, 'relative', '文字不再需要抗重叠抬升')
```

Test 2（Detail）追加：

```js
    for (const s of svgsPathOnly) {
      const wrap = s.closest('.dsh-mdb-trend')
      assert.equal(wrap.style.position, 'relative')
      assert.equal(wrap.parentElement.children.length, 2, '行内容 + 条带两段')
    }
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm build && node --test --experimental-strip-types test/layouts.test.mjs`
Expected: FAIL（旧实现为 absolute 覆盖层 / 选择器失配）

- [ ] **Step 2b: 同步 float.test.mjs 趋势断言**

旧：

```js
      const svgs = p.container.querySelectorAll('svg.dsh-mdb-trend')
      assert.equal(svgs.length, 2, `speedIn/speedOut 各一张，实际 ${svgs.length}`)
      assert.ok(svgs[0].querySelector('path'))
```

新：

```js
      const strips = p.container.querySelectorAll('.dsh-mdb-trend')
      assert.equal(strips.length, 2, `speedIn/speedOut 各一条带，实际 ${strips.length}`)
      assert.ok(strips[0].querySelector('path'), '条带内含描边')
```

- [ ] **Step 3: 实现**

layouts.tsx 中 `TrendSpark` 整体替换为：

```tsx
export const TREND_STRIP_PX = 16

/** 单指标趋势条带：独占一块固定高度区域，绝不与指标文字重叠；
 * 无配置或窗口内不足 2 点渲染 null（条带同时不占空间）。 */
export function TrendSpark({ cfg, buf, metricKey, area }: {
  cfg: MiniDashboardConfig
  buf?: TrendBuffer
  metricKey: MetricId
  area: boolean
}): React.ReactElement | null {
  // useId 必须先于任何早退调用，保证钩子顺序稳定
  const gid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const range = trendMap(cfg).get(metricKey)
  if (range === undefined || buf === undefined) return null
  const now = Date.now()
  const rangeMs = TREND_RANGE_MS[range]
  const paths = sparkPaths(buf.series(INDEX_OF_TREND(metricKey), rangeMs, now), rangeMs, now)
  if (paths.line === '') return null
  return (
    <div
      aria-hidden
      className="dsh-mdb-trend"
      style={{
        position: 'relative',
        height: TREND_STRIP_PX,
        width: '100%',
        marginTop: 2,
        overflow: 'hidden',
        pointerEvents: 'none',
      }}
    >
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
      >
        {area ? (
          <>
            <defs>
              <linearGradient id={`dsh-mdb-tg-${gid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="color-mix(in srgb, currentColor 14%, transparent)" />
                <stop offset="1" stopColor="transparent" />
              </linearGradient>
            </defs>
            <path d={paths.area} fill={`url(#dsh-mdb-tg-${gid})`} stroke="none" />
          </>
        ) : null}
        <path
          d={paths.line}
          fill="none"
          stroke="color-mix(in srgb, currentColor 45%, transparent)"
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  )
}
```

GridLayout 子元素顺序与样式（整函数替换）：卡片保持 `overflow:hidden`；value/label 为普通样式；条带最后：

```tsx
          <span style={valueStyle}>{cell.value}</span>
          <span style={{ ...labelStyle, overflow: 'hidden', textOverflow: 'ellipsis' }}>{cell.label}</span>
          <TrendSpark cfg={cfg} buf={buf} metricKey={cell.key as MetricId} area={true} />
```

DetailLayout 每项改为列容器（整函数替换）：

```tsx
export function DetailLayout({ view, cfg, t, buf }: LayoutProps): React.ReactElement {
  const cells = metricCells(view, cfg, t)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      {cells.map((cell) => (
        <div key={cell.key} style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
          <div style={rowStyle}>
            <span style={labelStyle}>{cell.label}</span>
            <span style={{ flex: 1, borderBottom: '1px dotted color-mix(in srgb, currentColor 25%, transparent)' }} />
            <span style={valueStyle}>{cell.value}</span>
          </div>
          <TrendSpark cfg={cfg} buf={buf} metricKey={cell.key as MetricId} area={false} />
        </div>
      ))}
    </div>
  )
}
```

- [ ] **Step 4: 运行确认通过**

Run: `pnpm build && node --test --experimental-strip-types test/layouts.test.mjs && pnpm test && npx tsc --noEmit`
Expected: PASS（float.test 的 `.dsh-mdb-trend` 存在性断言不受影响）

- [ ] **Step 5: Commit**

```bash
git add src/client/layouts.tsx test/layouts.test.mjs test/float.test.mjs
git commit -m "fix(ui): 趋势线改独立条带,不再与指标文字重叠(用户修正)"
```

### Task 3c: 用户二次修正——卡片布局趋势条带与数值同行

> 用户指令：「在卡片布局中，趋势线的独立渲染区应当于数值显示区同行，占据适当独立宽度，
> 而不是独自渲染为一行」。Task 3b 的 Grid 结构（value→label→条带三段纵排）在 Grid 中改为：
> 第一行为横向 flex（数值 + 右对齐定宽条带），label 保持第二行；Detail 两段式不变；
> 条带未激活时依旧返回 null（行内仅剩数值，零占位）。

**Files:**
- Modify: `src/client/layouts.tsx`（TrendSpark 增加可选 style 覆盖；GridLayout 重排）
- Test: `test/layouts.test.mjs`
- Modify: `README.md` 与 spec 文档的 Grid 措辞同步（避免再次遗留终审文档债）

**Interfaces:**
- Produces:
  - `export const TREND_CHIP_W_PX = 56`
  - `TrendSpark(props)` 增加可选末位参数 `style?: React.CSSProperties`：与外层条带默认样式按序合并（调用方覆盖优先：`width/marginTop/marginLeft/flexShrink`）
  - Grid 单元结构：`<div row: display:flex,alignItems:center,gap:6,minWidth:0><span value/><TrendSpark … style={{width:TREND_CHIP_W_PX,marginTop:0,marginLeft:'auto',flexShrink:0}}/></div><span label/>`
  - 不重叠契约延续：条带仍在常规文档流（position:relative），svg 仅填充条带

- [ ] **Step 1: 更新失败测试**

test/layouts.test.mjs Test 1（Grid 用例）重写断言：

```js
    const strips = p.container.querySelectorAll('.dsh-mdb-trend')
    assert.equal(strips.length, 1)
    const wrap = strips[0]
    assert.equal(wrap.style.position, 'relative')
    assert.equal(wrap.style.width, '56px', '同行情内固定独立宽度')
    assert.equal(wrap.style.marginLeft, 'auto', '条带右对齐于数值行')
    assert.equal(wrap.style.flexShrink, '0')
    const rowEl = wrap.parentElement
    assert.equal(rowEl.style.display, 'flex', '与数值同行')
    const valueSpanInRow = rowEl.querySelector('span')
    assert.notEqual(valueSpanInRow, null, '数值与条带同一父容器')
    const svgInStrip = wrap.querySelector('svg')
    assert.equal(svgInStrip.querySelectorAll('path').length, 2)
    assert.equal(svgInStrip.getAttribute('preserveAspectRatio'), 'none')
```

其余用例不动（Detail 断言继续两段式纵排语义；计数用例不变）。

- [ ] **Step 2: 运行确认失败**

Run: `pnpm build && node --test --experimental-strip-types test/layouts.test.mjs`
Expected: FAIL（现实现条带独占一行）

- [ ] **Step 3: 实现**

① TrendSpark 签名与外层样式合并：

```tsx
export const TREND_CHIP_W_PX = 56

export function TrendSpark({ cfg, buf, metricKey, area, style }: {
  cfg: MiniDashboardConfig
  buf?: TrendBuffer
  metricKey: MetricId
  area: boolean
  /** 调用方可覆盖条带几何（Grid 同行情内为固定宽度芯片形态）。 */
  style?: React.CSSProperties
}): React.ReactElement | null {
  // 钩子照旧最先调用
  const gid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const range = trendMap(cfg).get(metricKey)
  if (range === undefined || buf === undefined) return null
  const now = Date.now()
  const rangeMs = TREND_RANGE_MS[range]
  const paths = sparkPaths(buf.series(INDEX_OF_TREND(metricKey), rangeMs, now), rangeMs, now)
  if (paths.line === '') return null
  return (
    <div
      aria-hidden
      className="dsh-mdb-trend"
      style={{
        position: 'relative',
        height: TREND_STRIP_PX,
        width: '100%',
        marginTop: 2,
        overflow: 'hidden',
        pointerEvents: 'none',
        ...(style ?? {}),
      }}
    >
      {/* svg 内层不变 */}
    </div>
  )
}
```

② GridLayout 卡片第一段改横排行（整函数替换）：

```tsx
export function GridLayout({ view, cfg, t, buf }: LayoutProps): React.ReactElement {
  const cells = metricCells(view, cfg, t)
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cfg.gridColumns}, minmax(0, 1fr))`, gap: 4 }}>
      {cells.map((cell) => (
        <div key={cell.key} style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: 1, padding: '4px 6px', borderRadius: 6, background: 'color-mix(in srgb, currentColor 6%, transparent)', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span style={valueStyle}>{cell.value}</span>
            <TrendSpark cfg={cfg} buf={buf} metricKey={cell.key as MetricId} area={true}
              style={{ width: TREND_CHIP_W_PX, marginTop: 0, marginLeft: 'auto', flexShrink: 0 }} />
          </div>
          <span style={{ ...labelStyle, overflow: 'hidden', textOverflow: 'ellipsis' }}>{cell.label}</span>
        </div>
      ))}
    </div>
  )
}
```

③ DetailLayout 不动。

④ README.md 功能项与验收清单里的 Grid 措辞改为「Grid 卡片中条带与数值同行、固定宽度右对齐」；spec §3 对应 bullet 同步一句。README 处于并行线脏状态——沿用精准暂存纪律只提交自己的 hunk。

- [ ] **Step 4: 运行确认通过**

Run: `pnpm build && node --test --experimental-strip-types test/layouts.test.mjs && pnpm test && npx tsc --noEmit`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
# 分两笔：代码笔(layouts+layouts.test) / 文档笔(README+spec)，均显式路径或 blob 构造暂存
git commit -m "fix(ui): 卡片趋势条带与数值同行,固定宽度右对齐(用户修正)"
git commit -m "docs: Grid 同行情措辞同步"
```

### Task 3d: 用户三次修正——卡片条带底边对齐数值文字底边

> 用户指令：「趋势线的底部对齐文字底部」。Task 3c 行容器是 `alignItems:'center'`，
> 改为 `alignItems:'flex-end'`：同一行内两盒子按底边对齐，条带底边即数值行盒底边。
> 仅 Grid 生效；Detail 两段式本就位于文字下方，不涉及。宽高几何与零占位语义不变。

**Files:**
- Modify: `src/client/layouts.tsx`（Grid 行容器对齐方式一处）
- Test: `test/layouts.test.mjs`（补一条断言）
- Modify: `README.md` / spec 措辞各一处（并行脏文件照旧精准暂存）

**Interfaces:**
- Produces: Grid 行容器样式 `alignItems:'flex-end'`；无新增导出。

- [ ] **Step 1: 失败测试**

test/layouts.test.mjs Test 1 追加：

```js
    assert.equal(rowEl.style.alignItems, 'flex-end', '条带底边对齐文字底边')
```

- [ ] **Step 2: 确认失败**

Run: `node --test --experimental-strip-types test/layouts.test.mjs`
Expected: FAIL（现值 center）

- [ ] **Step 3: 实现**

GridLayout 首个子行容器样式 `alignItems:'center'` 改 `alignItems:'flex-end'`。README 功能项句尾追加「、条带底边与数值文字底边对齐」；spec §3 Grid bullet 句尾同义补充。

- [ ] **Step 4: 全绿**

Run: `pnpm build && node --test --experimental-strip-types test/layouts.test.mjs && pnpm test && npx tsc --noEmit`

- [ ] **Step 5: Commit**

```bash
git commit -m "fix(ui): 卡片条带底边对齐数值文字(用户修正)"
git commit -m "docs: 底边对齐措辞同步"
```

### Task 3e: 用户四次修正——非负序列以 0 锚定底边，消失"中线悬空"

> 用户观察：「趋势线的 0 点是在文字的中间处，是不是考虑了负数轴」。诊断：现实现是纯
> min/max 归一化（无负数轴概念）；悬空中线的真实成因是**持平序列退化分支**画 y=50%
> （速度空闲/累计值两拍不变时触发）。修正语义：
> **窗口内全部值 ≥0 时，0 锚定条带底边、峰值带 12% 顶部余量；持平序列贴底；
> 仅存在真负值时保留旧 [min,max] 双侧余量归一化（含持平中线）作通用兜底。**
> sparkPaths 常量 PAD 更名拆分：PAD_TOP=0.12 / PAD_BOTH=0.12（仅负值分支用），
> 底边绘制上收 1.5% 防 stroke 半像素被 overflow:hidden 裁掉（Y_MAX=0.985）。

**Files:**
- Modify: `src/core/trend.ts`（sparkPaths 归一化分支重写，签名不变）
- Test: `test/trend.test.mjs`（sparkPaths 用例集更新）
- Modify: spec 文档 §3 Y 轴归一化句 + README 功能句尾补一句「0 值即条带底边」

**Interfaces:**
- Produces: `sparkPaths(points, rangeMs, nowMs)` 签名不变；语义变更——
  - 全非负：`y01(v)=1−(PAD_TOP+(v/maxV)·(1−PAD_TOP))`（maxV=max(hi, 极小正)；v=0 → 底边 0.985 实际绘制位）
  - 持平（spanY≤0）：非负 → 贴底；含负 → 中线
  - 含负值：沿用旧公式 `1−(PAD_BOTH+((v−lo)/span)·(1−2·PAD_BOTH))`

- [ ] **Step 1: 失败测试**

test/trend.test.mjs sparkPaths 段替换/追加断言：

```js
test('sparkPaths 零锚定：非负窗口 0 在底边、峰值带顶部余量', () => {
  const now = 1_800_000_000_000
  const p = sparkPaths([
    { t: now - 60_000, v: 0 },
    { t: now - 30_000, v: 5 },
    { t: now, v: 10 },
  ], 120_000, now)
  const ys = p.line.replace('M ', '').split(' L ').map((pair) => Number(pair.split(' ')[1]))
  assert.ok(ys[0] >= 96, `0 应贴底 ${ys[0]}`)
  assert.ok(Math.abs(ys[ys.length - 1] - 12) < 0.5, `峰值应在 12 上余量 ${ys.at(-1)}`)
})
```

原「持平中线」用例改写：

```js
  const flatZero = sparkPaths([{ t: now - 50_000, v: 0 }, { t: now, v: 0 }], 100_000, now)
  const fy = Number(flatZero.line.replace('M ', '').split(' ')[1])
  assert.ok(fy >= 96, '非负持平应贴底而非悬空中线')
```

另补一个含负值的兜底用例保持旧行为锚定：

```js
test('sparkPaths 含负值退回 min/max 双侧余量归一化', () => {
  const p = sparkPaths([{ t: 0, v: -10 }, { t: 1, v: 10 }], 100, 1)
  const ys = p.line.replace('M ', '').split(' L ').map((pair) => Number(pair.split(' ')[1]))
  assert.ok(Math.abs(ys[0] - 88) < 0.5 && Math.abs(ys[1] - 12) < 0.5, JSON.stringify(ys))
})
```

- [ ] **Step 2: 确认失败**

Run: `node --test --experimental-strip-types test/trend.test.mjs`
Expected: FAIL（现实现 0 映射到 88 而非 ≥96）

- [ ] **Step 3: 实现**

```ts
const PAD = 0.12 // 兼容命名保留给负值分支
const Y_FLOOR_DRAW = 0.985

export function sparkPaths(points, rangeMs, nowMs) {
  if (points.length < 2 || !(rangeMs > 0)) return { line: '', area: '' }
  let lo = Infinity, hi = -Infinity
  for (const p of points) { if (p.v < lo) lo = p.v; if (p.v > hi) hi = p.v }
  const flat = !(hi > lo)
  let yOf: (v: number) => number
  if (lo >= 0) {
    const maxV = Math.max(hi, Number.EPSILON)
    if (flat) {
      yOf = () => Y_FLOOR_DRAW
    } else {
      yOf = (v) => 1 - (PAD + (v / maxV) * (1 - PAD))
    }
  } else if (flat) {
    yOf = () => 0.5
  } else {
    const span = hi - lo
    yOf = (v) => {
      const clipped = Math.min(Math.max(v, lo), hi)
      return 1 - (PAD + ((clipped - lo) / span) * (1 - 2 * PAD))
    }
  }
  // x/y 组装照旧，但 y 写入前统一 clamp 到 Y_FLOOR_DRAW：
  const pyOf = (y: number): number => Math.min(y, Y_FLOOR_DRAW) * 100
  ...
}
```

组装循环里原来的 `(yOf(points[i].v)*100).toFixed(2)` 改为 `(pyOf(yOf(points[i].v))).toFixed(2)`；area 同步。其余逻辑不动。

- [ ] **Step 4: 全绿**

Run: `pnpm build && node --test --experimental-strip-types test/trend.test.mjs && pnpm test && npx tsc --noEmit`

- [ ] **Step 5: Commit**

```bash
git commit -m "fix(core): 非负趋势序列零值锚定条带底边,消除持平悬空中线(用户修正)"
git commit -m "docs: 零锚定归一化语义同步"
```

### Task 3f: 用户五次修正——零位基线恒显 + 芯片防挤压

> 用户反馈：①「0 点还在半空」——3e 后刻度已零锚定，但窗口内无 0 采样时线条不触底，
> 缺少"底边=0"的视觉锚；②「趋势线侵入指标文字框」——两列窄卡下 数值+间距+56px 不可收缩
> 芯片撑满行宽，数字与条带贴死。修复：
> **A. 条带底部恒显 1px 零位基线**（`borderBottom: 1px solid color-mix(currentColor 22%, transparent)`，
> 把"底=0"变成永远可见的参照）；**B. 芯片可收缩**（flexShrink 0→1、minWidth 28px），
> **数值 span 加 `minWidth:0 + overflow:hidden + textOverflow:ellipsis`** 防长值挤压越界。
> Detail 不涉及（其条带整行宽）。

**Files:**
- Modify: `src/client/layouts.tsx`（GridLayout 行内三处样式 + TrendSpark 无需改）
- Test: `test/layouts.test.mjs`（断言更新：flexShrink '1'、基线存在、数值省略保护）
- Modify: `README.md` / spec 各一句（零位基线 + 自适应收缩；README 精准暂存纪律照旧）

**Interfaces:**
- Produces: Grid 行内 chip 调用样式变为 `{ width: TREND_CHIP_W_PX, marginTop: 0, marginLeft: 'auto', flexShrink: 1, minWidth: 28 }`；wrapper（TrendSpark 外层）新增 `borderBottom` 零位基线——通过给 TrendSpark 增加可选 `baseline?: boolean`（默认 false）实现，Grid 传 true；value span 样式加 `minWidth:0, overflow:'hidden', textOverflow:'ellipsis'`。

- [ ] **Step 1: 失败测试**

test/layouts.test.mjs Test 1 修改/追加：

```js
    // 芯片可收缩防挤压
    assert.equal(wrap.style.flexShrink, '1')
    assert.equal(wrap.style.minWidth, '28px')
    // 恒显零位基线
    assert.ok(wrap.style.borderBottom.includes('solid'), `应含底部零位基线 ${wrap.style.borderBottom}`)
    // 数值省略保护
    const vSpan = rowEl.querySelector('span')
    assert.equal(vSpan.style.overflow, 'hidden')
    assert.equal(vSpan.style.textOverflow, 'ellipsis')
```

（原 `flexShrink === '0'` 断言删除。）

- [ ] **Step 2: 确认失败**

Run: `node --test --experimental-strip-types test/layouts.test.mjs`
Expected: FAIL（flexShrink 仍 0、无边框、span 无省略）

- [ ] **Step 3: 实现**

① TrendSpark 增加可选 `baseline` 布尔（默认 false）：外层 style 在 `...(style ?? {})` 之后追加

```tsx
        ...(baseline ? { borderBottom: '1px solid color-mix(in srgb, currentColor 22%, transparent)' } : {}),
```

（注意 borderBottom 必须排在 style 展开之后才能不被调用方覆盖；同时内层 svg 高度改为 `calc(100% - 1px)` 或外层加 `boxSizing:'border-box'` 保证基线不挤压波形——选外层 `boxSizing:'border-box'`，svg inset:0 自动让出边框内空间。）

② GridLayout 行内 chip 调用改为：

```tsx
            <TrendSpark cfg={cfg} buf={buf} metricKey={cell.key as MetricId} area={true} baseline={true}
              style={{ width: TREND_CHIP_W_PX, marginTop: 0, marginLeft: 'auto', flexShrink: 1, minWidth: 28 }} />
```

value span 改：

```tsx
            <span style={{ ...valueStyle, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{cell.value}</span>
```

③ README 功能句追加「；条带底部恒显零位基线，窄卡下芯片可收缩避让数值」；spec §3 同义一句。README 脏区照旧精准暂存。

- [ ] **Step 4: 全绿**

Run: `pnpm build && node --test --experimental-strip-types test/layouts.test.mjs && pnpm test && npx tsc --noEmit`

- [ ] **Step 5: Commit**

```bash
git commit -m "fix(ui): 趋势条带恒显零位基线并可收缩避让数值(用户修正)"
git commit -m "docs: 零位基线与自适应收缩措辞同步"
```

### Task 3g: 用户六次修正——回归 min/max 铺满归一化（3e 过度矫正回退）

> 用户复测（基线已现、运行时最新）：稳态速度段仍悬空。根因：3e 把非负序列改为
> 绝对 0 锚定后，稳态值相对窗口峰值处于中位（如 52.5/120→61% 高度），恒显悬空。
> 用户初始抱怨的真凶只是**持平退化分支的中线**。修正：
> **变窗口一律回归 min/max 双侧 12% 归一化（lo→底 88%、hi→顶 12%），持平序列贴底
> （Y_FLOOR_DRAW），不再有绝对 0 锚定分支；负值序列行为与现状一致（min/max，持平由
> 中线统一改为贴底）。** 恒显底部基线保留，语义改为"条带底部基准线"。
> sparkPaths 分支简化：flat→Y_FLOOR_DRAW；否则 min/max 公式（正负通用）。

**Files:**
- Modify: `src/core/trend.ts`（sparkPaths 分支合并简化，签名不变）
- Test: `test/trend.test.mjs`（断言翻新）
- Modify: `README.md` / spec（措辞：铺满归一化+持平贴底+底部基准线；README 精准暂存照旧）

**Interfaces:**
- Produces: `sparkPaths` 签名不变。语义——
  - 持平（spanY≤0，不分正负）：全部点画在 Y_FLOOR_DRAW（98.5）
  - 变化序列（不分正负）：`y01(v)=1−(PAD+((v−lo)/span)·(1−2·PAD))`，PAD=0.12
  - 上升样例 {0,5,10}→y 88/50/12；{-10,10}→88/12

- [ ] **Step 1: 失败测试**

test/trend.test.mjs sparkPaths 段更新（3e 的零锚定用例翻新为铺满语义）：

```js
test('sparkPaths 变化序列铺满 min/max 带：lo→底 88、hi→顶 12', () => {
  const now = 1_800_000_000_000
  const p = sparkPaths([
    { t: now - 60_000, v: 0 },
    { t: now - 30_000, v: 5 },
    { t: now, v: 10 },
  ], 120_000, now)
  const ys = coords(p.line).map((c) => c.y)
  assert.ok(Math.abs(ys[0] - 88) < 0.5, `lo 应在 88 ${ys[0]}`)
  assert.ok(Math.abs(ys[1] - 50) < 0.5, `中值应在 50 ${ys[1]}`)
  assert.ok(Math.abs(ys[2] - 12) < 0.5, `hi 应在 12 ${ys.at(-1)}`)
})

test('sparkPaths 持平序列贴底（不分正负），不再画悬空中线', () => {
  const now = 1_800_000_000_000
  for (const v of [0, 7, -5]) {
    const p = sparkPaths([{ t: now - 50_000, v }, { t: now, v }], 100_000, now)
    for (const c of coords(p.line)) assert.ok(c.y >= 96, `持平应贴底 ${JSON.stringify(c)}`)
  }
})
```

（`coords` 为仓库现有数值对解析助手；{-10,10} 兜底用例断言不变仍为 88/12。）

- [ ] **Step 2: 确认失败**

Run: `node --test --experimental-strip-types test/trend.test.mjs`
Expected: FAIL（3e 零锚定：v0→98.5 而非 88）

- [ ] **Step 3: 实现**

sparkPaths 的 y 计算合并为：

```ts
  const flat = !(hi > lo)
  const yOf = flat
    ? (): number => Y_FLOOR_DRAW
    : (v: number): number => {
        const clipped = Math.min(Math.max(v, lo), hi)
        return 1 - (PAD + ((clipped - lo) / (hi - lo)) * (1 - 2 * PAD))
      }
```

（PAD 常量保留 0.12 单值；Y_FLOOR_DRAW=0.985 保留；pyOf 组装与 x/area 逻辑不变；删除 PAD_TOP 与绝对零锚定分支及其注释。）

- [ ] **Step 4: 全绿**

Run: `pnpm build && node --test --experimental-strip-types test/trend.test.mjs && pnpm test && npx tsc --noEmit`

- [ ] **Step 5: Commit**

```bash
git commit -m "fix(core): 趋势曲线回归min/max铺满归一化,仅持平贴底(用户修正)"
git commit -m "docs: 铺满归一化措辞同步"
```

### Task 3h: 用户七次修正——删除恒显底部基准线

> 用户指令：「删除0点基准线」。Task 3f 引入的 `baseline` 属性与恒显 1px 底边线整体移除
> （连同 Grid 调用处的 `baseline={true}` 与 boxSizing 备注）；防挤压（flexShrink/minWidth/
> 数值省略）保留。归一化语义（3g 铺满）不变。文档同步删去基准线措辞。

**Files:**
- Modify: `src/client/layouts.tsx`（TrendSpark 删 baseline prop 与 borderBottom；Grid 调用处删 `baseline={true}`；外层 boxSizing:'border-box' 随边框一并移除——无 padding/border 下二者等价，恢复最简形态）
- Test: `test/layouts.test.mjs`（删 borderBottom 断言；其余同 Row 断言保留）
- Modify: `README.md` / spec（删除基准线相关从句；README 精准暂存照旧）

**Interfaces:**
- Produces: `TrendSpark(props)` 恢复为 `{ cfg, buf, metricKey, area, style? }` 五参；无新增导出。

- [ ] **Step 1: 失败测试**

test/layouts.test.mjs Test 1：删除 `borderBottom` 断言一行；新增反断言防回归：

```js
    assert.equal(wrap.style.borderBottomWidth, '', '不应存在恒显底边线')
```

- [ ] **Step 2: 确认失败**

Run: `node --test --experimental-strip-types test/layouts.test.mjs`
Expected: FAIL（baseline 仍在，borderBottomWidth 为 1px）

- [ ] **Step 3: 实现**

① TrendSpark：解构参数移除 `baseline`；类型移除该字段；外层 style 删除 `boxSizing:'border-box'` 与结尾的 `...(baseline ? { borderBottom: … } : {})` 行。
② GridLayout 调用处移除 `baseline={true}`。
③ README 功能句删去「；条带底部恒显零位基线」相关从句（保留收缩避让句）；spec §3 删去基准线句子（3f 加入的那条 bullet 整行移除，保留收缩说明）。README 脏区精准暂存照旧。

- [ ] **Step 4: 全绿**

Run: `pnpm build && node --test --experimental-strip-types test/layouts.test.mjs && pnpm test && npx tsc --noEmit`

- [ ] **Step 5: Commit**

```bash
git commit -m "fix(ui): 移除趋势条带恒显底边线(用户修正)"
git commit -m "docs: 移除基准线措辞"
```

### Task 4: 采集接线——useDashboardView 喂样并贯通到三布局





**Files:**
- Modify: `src/client/OverlayRoot.tsx`
- Test: `test/float.test.mjs`（追加集成用例）

**Interfaces:**
- Consumes: Task 2 的 `viewSample/TrendBuffer`。
- Produces（后续任务依赖）：
  - `useDashboardView(services)` 返回值增加第三键 `trends: TrendBuffer`
  - `FloatWindow` props 增加 `trends: TrendBuffer` 并下传 `layoutBody(view, cfg, services, buf)`
  - GridLayout / DetailLayout 收到 `buf={buf}`；CompactLayout 不传
  - 采样语义：随渲染节拍、严格按 `refreshMs` 节流（节拍间的快照噪声渲染不采样）；`enabled=false` 或 sessions 缺失时暂停

- [ ] **Step 1: 写失败测试**

`test/float.test.mjs` 首行 import 组替换：

```js
// 旧：
import { test } from 'node:test'
// 新：
import { test, mock } from 'node:test'
```

文件末尾追加：

```js

// ===== 指标趋势线采集与渲染接线 =====

test('#trend 默认速度两指标 @5m：两次喂样后格内出现趋势 svg', async () => {
  const T0 = new Date(2026, 7, 27, 12, 0, 0).getTime()
  mock.timers.enable({ apis: ['Date'] })
  mock.timers.setCurrentTime(T0)
  try {
    const m = makeServices()
    const p = await renderOverlay(m.services)
    try {
      assert.equal(p.container.querySelectorAll('.dsh-mdb-trend').length, 0, '单点样本不画线')
      // 推进时钟越过 refreshMs(2000) 节流并驱动一次渲染节拍 → 第二个采样点
      await act(async () => { mock.timers.tick(2_000); m.tick() })
      const svgs = p.container.querySelectorAll('svg.dsh-mdb-trend')
      assert.equal(svgs.length, 2, `speedIn/speedOut 各一张，实际 ${svgs.length}`)
      assert.ok(svgs[0].querySelector('path'))
    } finally { await p.unmount() }
  } finally { mock.timers.reset() }
})
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm test`
Expected: 新用例 FAIL（svg 数量 0），其余 PASS

- [ ] **Step 3: 实现 OverlayRoot 接线**

① import 增加（插在 `'../core/stats.ts'` 导入块之后）：

```tsx
import { TrendBuffer, viewSample } from '../core/trend.ts'
```

② 模块级空视图常量（放在 `EMPTY_LIST` 定义后）：

```tsx
const EMPTY_VIEW: DashView = {
  activeCount: 0,
  todayCount: 0,
  todayIn: 0,
  todayOut: 0,
  todayCacheRead: 0,
  todayCacheWrite: 0,
  speedIn: 0,
  speedOut: 0,
}
```

③ 钩子返回类型签名更新：

```ts
export function useDashboardView(services: ClientServices): {
  view: DashView
  cfgSafe: ReturnType<ClientServices['getConfig']>
  trends: TrendBuffer
} {
```

④ 缓冲实例创建（紧跟 `if (streamMeterRef.current === null) ...` 行之后插入）：

```tsx
  // 趋势序列缓冲：仅内存；跨 bundle 按结构使用
  const bufRef = useRef<TrendBuffer | null>(null)
  if (bufRef.current === null) bufRef.current = new TrendBuffer()
  const lastPushAtRef = useRef(Number.NEGATIVE_INFINITY)
  const latestViewRef = useRef<DashView | null>(null)
```

⑤ 视图计算完成后记录引用（替换函数体结尾四行）：

```tsx
  const view = buildView(
    visibleRows(Object.values(listSnapshot.byId)),
    { inPerSec: rates.inPerSec, outPerSec: Math.max(rates.outPerSec, estOutPerSec) },
    Date.now(),
  )
  latestViewRef.current = view
  return { view, cfgSafe, trends: bufRef.current! }
}
```

⑥ 速度采样的常驻 effect 尾部（`streamSpeed.push(...)` 行之后、该 effect 结束的 `})` 之前）插入趋势采样块：

```tsx
    // 趋势采样：跟随渲染节拍、严格按 refreshMs 节流（节拍间的快照噪声渲染不采样）；总开关停用时暂停
    const tNow = Date.now()
    if (cfgSafe.enabled && sessions !== undefined && tNow - lastPushAtRef.current >= cfgSafe.refreshMs) {
      lastPushAtRef.current = tNow
      bufRef.current?.push(tNow, viewSample(latestViewRef.current ?? EMPTY_VIEW))
    }
```

⑦ `layoutBody` 贯通 buffer：

```ts
function layoutBody(view: DashView, cfg: MiniDashboardConfig, services: ClientServices, buf?: TrendBuffer): React.ReactElement {
  const t = services.t
  if (cfg.layout === 'compact') return <CompactLayout view={view} cfg={cfg} t={t} />
  if (cfg.layout === 'detail') return <DetailLayout view={view} cfg={cfg} t={t} buf={buf} />
  return <GridLayout view={view} cfg={cfg} t={t} buf={buf} />
}
```

（若 `MiniDashboardConfig` 尚未在 OverlayRoot 导入，则在该文件 config 导入行改为 `import { CONFIG_DEFAULTS } from '../config.ts'` + `import type { MiniDashboardConfig } from '../config.ts'`。）

⑧ OverlayRoot 与 FloatWindow 传递：解构行改为

```tsx
  const { view, cfgSafe, trends } = useDashboardView(services)
```

渲染处改为

```tsx
  return <FloatWindow services={services} view={view} cfgSafe={cfgSafe} trends={trends} onClose={() => floatOpenStore.set(false)} />
```

FloatWindow props 解构与类型同步加 `trends`，内容卡调用改 `layoutBody(view, cfgSafe, services, trends)`。

- [ ] **Step 4: 运行确认通过**

Run: `pnpm test && npx tsc --noEmit`
Expected: 全部 PASS

- [ ] **Step 5: Commit**

```bash
git add src/client/OverlayRoot.tsx test/float.test.mjs
git commit -m "feat(client): 刷新节拍趋势采样接入悬浮窗数据流"
```

### Task 5: 配置 UI——显示项行内趋势下拉与 i18n

**Files:**
- Modify: `src/client/fields.tsx`
- Modify: `src/client/index.tsx`（DICT 两语言各加 7 键）
- Test: `test/gear-popover.test.mjs`（计数修正 + 新增写回用例）

**Interfaces:**
- Consumes: Task 1 的 `parseTrendToken/trendMap/MetricId`。
- Produces:
  - 每个指标行尾 `<select aria-label="<metricId>-trend">`，选项 `off|1m|5m|30m|1h|5h|1d`
  - 写回语义：整组替换且保持原序（同指标原位换值、追加新条目在尾部、选「关闭」移除）
  - `TREND_OPTIONS: Array<{ value: string; key: string }>` 导出常量
  - DICT 新键：`trendOff/trend1m/trend5m/trend30m/trend1h/trend5h/trend1d`

- [ ] **Step 1: 更新夹具与失败测试**

`test/gear-popover.test.mjs`：

① 夹具 value 增加默认趋势（贴近真实 CONFIG_DEFAULTS）：

```js
    metricTrends: ['speedIn:5m', 'speedOut:5m'],
```

② 计数断言更新：

```js
// 旧：
    assert.equal(p.container.querySelectorAll('select').length, 4)
// 新：
    assert.equal(p.container.querySelectorAll('select').length, 12, '4 个全局 + 8 行趋势下拉')
```

③ 文件末尾追加两个用例：

```js

test('#trend 趋势下拉整组写回：原位替换保序', async () => {
  const { services, sets } = makeServices()
  const p = await renderPopover(services)
  try {
    const sel = p.container.querySelector('[aria-label="speedIn-trend"]')
    assert.equal(sel.value, '5m', '初始值来自配置')
    assert.equal(sel.options.length, 7, '关闭+六档范围')
    await act(async () => {
      sel.value = '1h'
      sel.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    assert.deepEqual(sets[0], ['metricTrends', ['speedIn:1h', 'speedOut:5m']])
  } finally { await p.unmount() }
})

test('#trend 选关闭即整组移除该指标', async () => {
  const { services, sets } = makeServices()
  const p = await renderPopover(services)
  try {
    const sel = p.container.querySelector('[aria-label="speedOut-trend"]')
    await act(async () => {
      sel.value = 'off'
      sel.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    assert.deepEqual(sets[0], ['metricTrends', ['speedIn:5m']])
  } finally { await p.unmount() }
})

test('#trend 未配置过的指标从尾部追加；不可写时禁用', async () => {
  const { services, sets } = makeServices()
  const p = await renderPopover(services)
  try {
    const sel = p.container.querySelector('[aria-label="active-trend"]')
    assert.equal(sel.value, 'off')
    await act(async () => {
      sel.value = '30m'
      sel.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    assert.deepEqual(sets[0], ['metricTrends', ['speedIn:5m', 'speedOut:5m', 'active:30m']])
    const ro = makeServices(false).services
    const q = await renderPopover(ro)
    try {
      for (const s of q.container.querySelectorAll('select')) assert.equal(s.disabled, true)
    } finally { await q.unmount() }
  } finally { await p.unmount() }
})
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm test`
Expected: 新用例 FAIL（找不到 `[aria-label=speedIn-trend]`）、计数断言 FAIL，其余 PASS

- [ ] **Step 3: 实现**

① `src/client/index.tsx` DICT.zh 追加键（放 `writeFailed` 之后）：

```ts
    trendOff: '关闭',
    trend1m: '1分',
    trend5m: '5分',
    trend30m: '30分',
    trend1h: '1时',
    trend5h: '5时',
    trend1d: '1天',
```

DICT.en 对应追加：

```ts
    trendOff: 'Off',
    trend1m: '1m',
    trend5m: '5m',
    trend30m: '30m',
    trend1h: '1h',
    trend5h: '5h',
    trend1d: '1d',
```

② `src/client/fields.tsx` 头部导入改为：

```tsx
import { METRIC_BASE_ORDER, encodeTrendToken, parseTrendToken, type MetricId, type MiniDashboardConfig, type TrendRange } from '../config.ts'
```

`REFRESH_CHOICES` 之后新增常量：

```tsx
/** 趋势范围选项：off=关闭；其余为 spec 六档。 */
export const TREND_OPTIONS: Array<{ value: string; key: string }> = [
  { value: 'off', key: 'trendOff' },
  { value: '1m', key: 'trend1m' },
  { value: '5m', key: 'trend5m' },
  { value: '30m', key: 'trend30m' },
  { value: '1h', key: 'trend1h' },
  { value: '5h', key: 'trend5h' },
  { value: '1d', key: 'trend1d' },
]

/** 趋势选择 → 整组 token 数组（原位替换保序；off 移除；新指标追加尾部）。 */
function nextTrendTokens(cfg: MiniDashboardConfig, id: MetricId, next: string): string[] {
  const tokens = Array.isArray(cfg.metricTrends) ? cfg.metricTrends.filter((tok) => parseTrendToken(tok) !== null) : []
  const out: string[] = []
  let replaced = false
  for (const tok of tokens) {
    const parsed = parseTrendToken(tok)!
    if (parsed.id === id) {
      if (next !== 'off') out.push(encodeTrendToken(id, next as TrendRange))
      replaced = true
    } else {
      out.push(tok)
    }
  }
  if (!replaced && next !== 'off') out.push(encodeTrendToken(id, next as TrendRange))
  return out
}
```

③ `SortableVisibleList` 行 JSX 改造——在内层 label 元素之后插入下拉（并给 select 加 `flexShrink:0`）：

```tsx
            <span style={gripSt} title="drag">≡</span>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={Boolean(cfg[flagKey])}
                disabled={!services.configWritable}
                onChange={(e2) => services.setConfig(flagKey as string, e2.target.checked)}
              />
              <span>{services.t(id)}</span>
            </label>
            <select
              aria-label={`${id}-trend`}
              disabled={!services.configWritable}
              value={trendMap(cfg).get(id) ?? 'off'}
              onChange={(e2) => services.setConfig('metricTrends', nextTrendTokens(cfg, id, e2.target.value))}
              style={{ ...selectStyle, flexShrink: 0 }}
            >
              {TREND_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value} style={OPTION_STYLE}>
                  {services.t(opt.key)}
                </option>
              ))}
            </select>
```

（同时在该组件所在文件补一行导入 `trendMap`，并入头部 config 导入。）

- [ ] **Step 4: 运行确认通过**

Run: `pnpm test && npx tsc --noEmit`
Expected: 全部 PASS（含既有「改布局经 setConfig」用例——其 selects[0] 索引不受行尾新增影响）

- [ ] **Step 5: Commit**

```bash
git add src/client/fields.tsx src/client/index.tsx test/gear-popover.test.mjs
git commit -m "feat(ui): 显示项行内趋势开关与范围下拉"
```

### Task 6: 文档同步与全量校验

**Files:**
- Modify: `README.md`
- Modify: `docs/superpowers/specs/2026-08-27-metric-trend-lines-design.md`（采样语义边界句修正）

**Interfaces:**
- Consumes: Task 1–5 全部落地的行为。
- Produces: 与实现一致的对外文档；无代码接口。

- [ ] **Step 1: spec 边界句修正**

旧句：

```markdown
- 面板隐藏或总开关关闭时钩子卸载、采集暂停（内存历史的既定语义）；恢复后继续积累。
```

替换为：

```markdown
- 总开关关闭时停止渲染与采样；仅关闭悬浮窗（×）时组件仍常驻挂载、按 refreshMs 继续采样，重开窗口即见连续历史（对首版措辞的实现期修正，行为更有利且不改配置面）。
```

- [ ] **Step 2: README 更新**

①「功能」列表追加一条：

```markdown
- **指标趋势线** — 悬浮窗每个指标背景处的 sparkline；Grid 卡片带渐变面积、Detail 行纯描边，Compact 不绘制。历史为纯客户端内存序列：原始点保 35 分钟全分辨率 + 5 分钟桶聚合回看 24 小时；页面刷新后从零积累。分辨率下限 = 刷新间隔。
```

②「配置」表格末尾追加行：

```markdown
| `metricTrends` | `["speedIn:5m","speedOut:5m"]` | 各指标趋势线 `"id:range"` 编码数组（范围 1m/5m/30m/1h/5h/1d），未列出即关闭；在 ⚙ 浮层或设置页「显示项」每行的下拉里调整 |
```

③「验收清单」末尾追加：

```markdown
- [ ] 默认速度两指标卡片背景出现 5min 趋势线；在浮层里改范围/选关闭即时生效并落盘保留
- [ ] Detail 布局行内可见描边 sparkline；Compact 无趋势节点
```

- [ ] **Step 3: 全量校验**

```bash
pnpm build && pnpm test && npx tsc --noEmit
```

Expected: build ok / check-build ok / 全部测试 PASS / tsc 无输出。

- [ ] **Step 4: Commit**

```bash
git add README.md docs/superpowers/specs/2026-08-27-metric-trend-lines-design.md
git commit -m "docs: README 与 spec 同步指标趋势线特性"
```

---

## 任务依赖与 Spec 覆盖对照

T1 配置面 → T2 序列层 → T3 渲染 → T4 接线 → T5 UI；T6 文档收尾（依赖全部）。Spec §1→T1、§2→T2+T4（含边界句修正于 T6）、§3→T3+T4、§4→T5、§5→T1/T2/T3 对应兜底项、§6→各任务测试步骤。





