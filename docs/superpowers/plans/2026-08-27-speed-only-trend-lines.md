# 速度专属趋势线（1m/3m/5m） Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 删除速度以外六类指标的趋势线实现与配置项，速度趋势线时间范围收敛为 1m/3m/5m 三档（spec：`docs/superpowers/specs/2026-08-27-speed-only-trend-lines-design.md`）。

**Architecture:** 配置载体保留 `metricTrends` 单数组，靠 `parseTrendToken` 的 id 白名单 + 档位表收窄完成旧值静默清洗；`TrendBuffer` 从「8 维向量 + 35min 原始层 + 5 分钟桶×24h 聚合层」彻底简化为「2 维向量 + 单层原始点（保 6 分钟，硬顶 720 点）」；UI 侧只在速度两行渲染下拉。规格依据节拍采样的数据流（OverlayRoot）不变。

**Tech Stack:** TypeScript（node `--experimental-strip-types` 直跑）、React 18（jsdom 冒烟）、esbuild 双入口、node:test、zod（@deepseek-ai/schemastery）。

## Global Constraints

- 趋势指标白名单只有 `speedIn` / `speedOut`（spec §1 新增导出 `TREND_METRIC_IDS`）。
- `TrendRange = '1m' | '3m' | '5m'`，`TREND_RANGE_MS = { '1m': 60_000, '3m': 180_000, '5m': 300_000 }`。
- `RAW_KEEP_MS = 6 * 60_000`；`MAX_RAW_POINTS = 720`；聚合层（`BUCKET_MS` / `COARSE_KEEP_MS` / `Acc` / 折桶）全部删除。
- 旧落盘值迁移语义 = **静默丢弃**（非速度 token、超档位 token 整条解析失败丢弃），不做就近迁移、不做提示、不写回清理。
- 默认配置不变：`TREND_DEFAULTS = ['speedIn:5m', 'speedOut:5m']`；`metricTrends` 字段类型仍是 `string[]`。
- `sparkPaths()` 几何一行不动；`series(index, rangeMs, nowMs)` 对外语义不变（index ∈ {0,1}，越界返回 `[]`）。
- 测试命令固定为 `pnpm build && node --test --experimental-strip-types test/<file>.mjs`（pretest 已含 build，单独跑时先显式 build）；工作区存在与本计划无关的未提交改动，**每次提交只 add 本任务列出的文件**。
- 提交信息用中文常规提交格式（仓库既有惯例，如 `feat(client): …` / `docs(spec): …`）。

---

### Task 1: config.ts —— 档位收敛与指标白名单

**Files:**
- Modify: `src/config.ts:39-50`（TrendRange/TREND_RANGE_MS）、`src/config.ts:145-155`（parseTrendToken）
- Modify: `src/config.ts:52-53` 附近（新增 TREND_METRIC_IDS 导出）
- Test: `test/config.test.mjs`

**Interfaces:**
- Consumes: 现有 `MetricId` 联合类型、`METRIC_BASE_ORDER`。
- Produces:
  - `export type TrendRange = '1m' | '3m' | '5m'`
  - `export const TREND_RANGE_MS: Record<TrendRange, number>`
  - `export const TREND_METRIC_IDS: readonly MetricId[]`（值恒为 `['speedIn', 'speedOut']`）
  - `parseTrendToken(token: unknown): { id: MetricId; range: TrendRange } | null`（签名不变，id 校验改用 TREND_METRIC_IDS）
  - `normalizeConfig` / `encodeTrendToken` / `trendMap` 签名行为不变。

- [ ] **Step 1: 更新失败测试**

替换 `test/config.test.mjs:37-44` 的 `parseTrendToken 合法/非法矩阵` 用例：

```js
test('parseTrendToken 合法/非法矩阵', () => {
  assert.deepEqual(parseTrendToken('speedIn:5m'), { id: 'speedIn', range: '5m' })
  assert.deepEqual(parseTrendToken('speedOut:3m'), { id: 'speedOut', range: '3m' })
  // 非速度指标整条拒绝（spec：静默丢弃）
  assert.equal(parseTrendToken('cacheRead:1d'), null, '非速度指标')
  assert.equal(parseTrendToken('active:1m'), null, '非速度指标')
  // 超档位 range 拒绝
  assert.equal(parseTrendToken('speedIn:30m'), null, '未知范围')
  assert.equal(parseTrendToken('speedIn:9h'), null, '未知范围')
  assert.equal(parseTrendToken('banana:5m'), null, '未知指标')
  assert.equal(parseTrendToken('active'), null, '缺分隔符')
  assert.equal(parseTrendToken('a:b:c'), null, '多段')
  assert.equal(parseTrendToken(null), null)
})
```

替换 `test/config.test.mjs:46-51` 的 normalize 清洗用例：

```js
test('normalizeConfig 清洗脏元素并去重保首个', () => {
  const cleaned = normalizeConfig(Config({
    metricTrends: [
      'nonsense', 'active:9h', 'cacheRead:5m', 'todayOut:1h',
      'speedIn:5m', 'speedIn:1m', 'speedIn:30m',
    ],
  }))
  assert.deepEqual(cleaned.metricTrends, ['speedIn:5m'])
})
```

在 `test/config.test.mjs:53-57`（非数组用例）之后追加：

```js
test('新建档位 3m 属于合法范围', () => {
  const cleaned = normalizeConfig(Config({ metricTrends: ['speedOut:3m'] }))
  assert.deepEqual(cleaned.metricTrends, ['speedOut:3m'])
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm build && node --test --experimental-strip-types test/config.test.mjs`
Expected: FAIL（`parseTrendToken('cacheRead:1d')` 返回对象而非 null；normalize 清洗后仍含 `todayOut:1h`）

- [ ] **Step 3: 实现 config.ts**

① 替换 `src/config.ts:39-50`：

```ts
/** 趋势线时间范围档位（2026-08-27 收缩：仅速度类可用）。 */
export type TrendRange = '1m' | '3m' | '5m'

/** 各档位对应毫秒宽。 */
export const TREND_RANGE_MS: Record<TrendRange, number> = {
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
}

/** 允许配置趋势线的指标白名单（仅速度两类）。 */
export const TREND_METRIC_IDS: readonly MetricId[] = ['speedIn', 'speedOut']
```

② `src/config.ts:152` 一行（`parseTrendToken` 内的 id 校验）由

```ts
  if (!(METRIC_BASE_ORDER as readonly string[]).includes(id)) return null
```

改为

```ts
  if (!(TREND_METRIC_IDS as readonly string[]).includes(id)) return null
```

其余（字段接口、CONFIG_DEFAULTS、schema 行、normalize 循环、trendMap）一律不动。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm build && node --test --experimental-strip-types test/config.test.mjs`
Expected: PASS（全部用例绿）

- [ ] **Step 5: Commit**

```bash
git add src/config.ts test/config.test.mjs
git commit -m "refactor(config): 趋势档位收敛 1m/3m/5m 并限定速度双指标白名单"
```

---

### Task 2: trend.ts —— 缓冲彻底简化为 2 维单层原始点

**Files:**
- Modify: `src/core/trend.ts`（整文件重写；`sparkPaths()` 及其后的 `PAD` 段原样保留）
- Test: `test/trend.test.mjs`（重写缓冲相关用例；sparkPaths 段原样保留）

**Interfaces:**
- Consumes: `DashView`（src/core/stats.ts）的 `speedIn` / `speedOut` 字段。
- Produces:
  - `export const RAW_KEEP_MS = 6 * 60_000`
  - `export const MAX_RAW_POINTS = 720`
  - `export function viewSample(view: DashView): number[]`（返回 `[view.speedIn, view.speedOut]`）
  - `export class TrendBuffer`：`push(t, values)` / `series(index, rangeMs, nowMs)` 签名与语义不变
  - `export function sparkPaths(points, rangeMs, nowMs): { line: string; area: string }` 不变
  - 移除导出：`BUCKET_MS`、`COARSE_KEEP_MS`。

- [ ] **Step 1: 重写 test/trend.test.mjs**

整个文件替换为（注意：文件尾部的 `coords` 工具函数与四个 `sparkPaths` 用例逐字保留原文，见下方完整内容中标注区段——以下给出的即最终全文）：

```js
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  TrendBuffer, viewSample, sparkPaths,
  RAW_KEEP_MS, MAX_RAW_POINTS,
} from '../src/core/trend.ts'
import { buildView } from '../src/core/stats.ts'

// ===== viewSample：2 维向量 [speedIn, speedOut] =====

test('viewSample 只取速度两字段', () => {
  const view = buildView([], { inPerSec: 1.5, outPerSec: 2.5 }, Date.now())
  assert.deepEqual(viewSample(view), [1.5, 2.5])
})

test('非有限值按 0 折入；坏索引返回空', () => {
  const buf = new TrendBuffer()
  buf.push(1000, [NaN, Infinity])
  assert.equal(buf.series(0, 60_000, 2000)[0]?.v, 0)
  assert.equal(buf.series(1, 60_000, 2000)[0]?.v, 0)
  assert.deepEqual(buf.series(2, 60_000, 2000), [], '越界索引')
  assert.deepEqual(buf.series(-1, 60_000, 2000), [])
})

// ===== 单层原始点：窗口裁剪与超龄即弃 =====

test('窗口内全分辨率保留，区间外点不出现', () => {
  const buf = new TrendBuffer()
  const NOW = 1_800_000_000_000
  buf.push(NOW - 290_000, [9, 0])   // 仅出 5m 窗口
  buf.push(NOW - 120_000, [7, 1])   // 出 3m，入 5m
  buf.push(NOW - 30_000, [5, 2])    // 入 1m
  buf.push(NOW, [1, 3])
  assert.equal(buf.series(0, 60_000, NOW).map((p) => p.v).join(','), '5,1')
  assert.equal(buf.series(0, 180_000, NOW).length, 3)
  assert.equal(buf.series(0, 300_000, NOW).length, 3)
  assert.ok(buf.series(1, 300_000, NOW).every((p) => p.t >= NOW - 300_000))
})

test(`超出 RAW_KEEP(${6}min) 的点弹出即弃`, () => {
  const buf = new TrendBuffer()
  const T0 = 1_800_000_000_000 - 40 * 60_000
  buf.push(T0, [4, 4])
  buf.push(T0 + 40 * 60_000, [1, 1]) // 新鲜点推进淘汰
  assert.deepEqual(buf.series(0, RAW_KEEP_MS, T0 + 40 * 60_000), [{ t: T0 + 40 * 60_000, v: 1 }])
  // 弹出的点不复现于任何更大的查询窗
  assert.equal(buf.series(0, 24 * 3_600_000, T0 + 40 * 60_000).length, 1)
})

test('高频长跑内存有界：硬顶 MAX_RAW_POINTS=720', () => {
  const buf = new TrendBuffer()
  const base = 1_800_000_000_000
  let t = base
  // 1500 点 × 50ms 间隔 = 75s，均处 6min 保留窗内 ⇒ 若无硬顶应为 1500 点
  for (; t < base + 75_000; t += 50) buf.push(t, [t % 7, t % 3])
  const total = buf.series(0, 24 * 3_600_000, t).length
  assert.equal(total, MAX_RAW_POINTS)
  // 最新点仍在窗口内可查
  assert.ok(buf.series(0, 60_000, t).some((p) => p.t >= t - 60_000))
})

// ===== sparkPaths（原样保留，一段不动）=====

// 修复注：path 输出形如 M{x} {y}L{x} {y}…（命令符与坐标间无空格），split 子串解析
// 与该格式互斥会取到 NaN；统一按数值对提取各命令点坐标（x、y 交替出现）。
const coords = (line) => {
  const nums = line.match(/\d+(?:\.\d+)?/g).map(Number)
  const out = []
  for (let i = 0; i < nums.length; i += 2) out.push({ x: nums[i], y: nums[i + 1] })
  return out
}

test('sparkPaths 零锚定：非负窗口 0 在底边、峰值带顶部余量', () => {
  const now = 1_800_000_000_000
  const p = sparkPaths([
    { t: now - 60_000, v: 0 },
    { t: now - 30_000, v: 5 },
    { t: now, v: 10 },
  ], 120_000, now)
  assert.match(p.line, /^M[\d.]+ [\d.]+/)
  assert.match(p.area, / Z$/)
  const ys = coords(p.line).map((c) => c.y)
  assert.equal(ys.length, 3)
  assert.ok(ys[0] >= 96, `0 应贴底 ${ys[0]}`)
  assert.ok(Math.abs(ys[ys.length - 1] - 12) < 0.5, `峰值应在 12 上余量 ${ys.at(-1)}`)
})

test('sparkPaths：X 绝对时间锚定、零值持平贴底、<2 点空串', () => {
  const range = 100_000
  const now = 1_800_000_000_000
  const rising = sparkPaths([
    { t: now - 45_000, v: 0 },
    { t: now, v: 10 },
  ], range, now)
  assert.match(rising.line, /^M[\d.]+ [\d.]+/)
  assert.match(rising.area, / Z$/)
  const pairs = coords(rising.line)
  assert.equal(pairs.length, 2)
  // 第一条 y 应在下半区（低值），末条在上半区
  assert.ok(pairs[0].y > pairs[pairs.length - 1].y,
    `低值应在下 y0=${pairs[0].y} y1=${pairs[pairs.length - 1].y}`)
  // 年轻缓冲：曲线贴右（首点 x > 50）
  assert.ok(pairs[0].x > 50)
  // 零锚定语义：非负持平不再画悬空中线，而是贴条带底边
  const flatZero = sparkPaths([{ t: now - 50_000, v: 0 }, { t: now, v: 0 }], range, now)
  const fy = coords(flatZero.line).map((c) => c.y)
  assert.ok(fy.length === 2 && fy.every((y) => y >= 96 && y <= 98.5),
    `非负持平应贴底而非悬空中线 ${fy}`)
  assert.deepEqual(sparkPaths([{ t: now, v: 1 }], range, now), { line: '', area: '' })
})

test('sparkPaths 含负值退回 min/max 双侧余量归一化', () => {
  const p = sparkPaths([{ t: 0, v: -10 }, { t: 1, v: 10 }], 100, 1)
  const ys = coords(p.line).map((c) => c.y)
  assert.ok(Math.abs(ys[0] - 88) < 0.5 && Math.abs(ys[1] - 12) < 0.5, JSON.stringify(ys))
  // 兜底分支：含负值的持平序列仍是水平中线
  const flatNeg = sparkPaths([{ t: 0, v: -5 }, { t: 1, v: -5 }], 100, 1)
  const fys = coords(flatNeg.line).map((c) => c.y)
  assert.ok(fys.every((y) => Math.abs(y - 50) < 0.01), JSON.stringify(fys))
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm build && node --test --experimental-strip-types test/trend.test.mjs`
Expected: FAIL（导入的 `MAX_RAW_POINTS` 不存在；聚合层用例已不存在但导入声明报错在先）

- [ ] **Step 3: 重写 src/core/trend.ts 缓冲段（sparkPaths 段保持原样）**

将文件头部至 `const PAD = 0.12` 之前的内容整体替换为：

```ts
/**
 * 趋势线序列纯函数层：视图采样、内存单层原始点缓冲（仅保 6 分钟内速度样本）、
 * 单位空间 path 几何。零 React/DOM 依赖。
 * （2026-08-27 范围收缩：趋势仅限速度两指标，档位 1m/3m/5m；
 * 原 35min 原始层 + 5 分钟桶×24h 聚合层随最大窗口缩水整体移除。）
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
  private lastT = -Infinity

  push(t: number, values: readonly number[]): void {
    if (!Number.isFinite(t)) return
    this.lastT = t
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
```

（`lastT` 为 push 时序留痕，防御未来调试需求之外无读者——若实现者判断无用可直接删去该私有字段及其赋值，两种形态都算达标。）

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm build && node --test --experimental-strip-types test/trend.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/core/trend.ts test/trend.test.mjs
git commit -m "refactor(core): TrendBuffer 收敛为速度双通道单层缓冲,移除24h聚合层"
```

---

### Task 3: layouts.tsx —— 指标→向量索引映射收敛

**Files:**
- Modify: `src/client/layouts.tsx:78-90`（INDEX_OF_TREND）
- Modify: `src/client/layouts.tsx` 其余部分零改动
- Test: `test/layouts.test.mjs:23-29`（fedBuf）与 `test/layouts.test.mjs:95`（thin 用例 push）

**Interfaces:**
- Consumes: Task 2 的 `TrendBuffer.series(index, …)`（index∈{0,1}）、`MetricId` 类型。
- Produces: `INDEX_OF_TREND(id: MetricId): number`（模块内私有函数，`speedIn→0`、`speedOut→1`、其余 `-1`）；`TrendSpark` / GridLayout / DetailLayout 组件签名与 JSX 结构完全不变。

- [ ] **Step 1: 更新失败测试**

`test/layouts.test.mjs:23-29` 的 fedBuf 改为 2 维喂样（断言无需变更，只换样本形状）：

```js
function fedBuf() {
  const buf = new TrendBuffer()
  buf.push(NOW - 60_000, [10, 20])
  buf.push(NOW - 30_000, [14, 26])
  buf.push(NOW, [18, 32])
  return buf
}
```

`test/layouts.test.mjs:95` thin 用例的单点喂样同步换形：

```js
  const thin = await renderComp(React.createElement(GridLayout, { ...props(['speedIn:1m']), buf: (() => { const b = new TrendBuffer(); b.push(NOW, [1, 0]); return b })() }))
```

同文件 `test/layouts.test.mjs:92` 的 `'active:1m'` 换成同为非速度白名单的 `'todayIn:5m'`（语义等价：未映射指标不得出现条带）：

```js
  const none = await renderComp(React.createElement(GridLayout, { ...props(['todayIn:5m']), buf: fedBuf() }))
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm build && node --test --experimental-strip-types test/layouts.test.mjs`
Expected: FAIL（Grid/Detail 趋势格内的 path 取错了向量下标或断言前逻辑抛错——INDEX_OF_TREND 八项 switch 在收缩后必然与 2 维缓冲错位）

- [ ] **Step 3: 实现 INDEX_OF_TREND 收敛**

替换 `src/client/layouts.tsx:78-90`：

```ts
/** 与 core/trend.ts 的 viewSample 固定顺序一致；非速度指标无趋势向量，
 * 返回 -1 由 series() 越界防护兜底为空序列（条带随之渲染 null）。 */
function INDEX_OF_TREND(id: MetricId): number {
  if (id === 'speedIn') return 0
  if (id === 'speedOut') return 1
  return -1
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm build && node --test --experimental-strip-types test/layouts.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/client/layouts.tsx test/layouts.test.mjs
git commit -m "refactor(ui): 趋势向量索引收敛到速度双指标"
```

---

### Task 4: fields.tsx + 词典 —— 三档下拉只出现在速度行

**Files:**
- Modify: `src/client/fields.tsx:1-16`（import 与 TREND_OPTIONS）、`src/client/fields.tsx:275-287`（条件渲染 select）
- Modify: `src/client/index.tsx:57-63`（zh 词典趋势键）、`src/client/index.tsx:94-100`（en 词典趋势键）
- Test: `test/gear-popover.test.mjs:52-60`（select 总数）、`:191-236`（#trend 三个用例）

**Interfaces:**
- Consumes: Task 1 的 `TREND_METRIC_IDS: readonly MetricId[]`、`TrendRange='1m'|'3m'|'5m'`；现有 `nextTrendTokens(cfg, id, next)`。
- Produces: UI 行为契约——每个指标行的尾部 select 仅对 `TREND_METRIC_IDS` 内的 id 渲染；四选项 off/1m/3m/5m；词典键 `trendOff/trend1m/trend3m/trend5m` 存在且 `trend30m/trend1h/trend5h/trend1d` 不再被引用。

- [ ] **Step 1: 更新失败测试**

① `test/gear-popover.test.mjs:56` 断言总数：

```js
    assert.equal(p.container.querySelectorAll('select').length, 6, '4 个全局 + 2 行速度趋势下拉')
```

② 整个 `#trend` 区块（`test/gear-popover.test.mjs:191-236`）替换为：

```js
test('#trend 趋势下拉整组写回：原位替换保序（三档选项）', async () => {
  const { services, sets } = makeServices()
  const p = await renderPopover(services)
  try {
    const sel = p.container.querySelector('[aria-label="speedIn-trend"]')
    assert.equal(sel.value, '5m', '初始值来自配置')
    assert.equal(sel.options.length, 4, '关闭+三档范围')
    await act(async () => {
      sel.value = '3m'
      sel.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    assert.deepEqual(sets[0], ['metricTrends', ['speedIn:3m', 'speedOut:5m']])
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

test('#trend 速度行从尾部追加未配置项；非速度行不再有下拉', async () => {
  const setsTail = []
  const value = {
    enabled: true, layout: 'grid', refreshMs: 2000, speedScope: 'current',
    includeSubSessions: false, cacheSplit: false,
    activeVisible: true, todaySessionsVisible: true, speedInVisible: true,
    speedOutVisible: true, todayInVisible: true, todayOutVisible: true, todayCacheVisible: true,
    metricTrends: ['speedIn:5m'],
  }
  const tailServices = {
    writeErrorBox: { current: null }, sessions: undefined,
    getConfig: () => value,
    subscribeConfig: () => () => {},
    subscribeWriteErrors: () => () => {},
    setConfig: (field, val) => setsTail.push([field, val]),
    configWritable: true,
    t: (k) => `#${k}`,
    interval: () => () => {},
  }
  const p = await renderPopover(tailServices)
  try {
    assert.equal(p.container.querySelector('[aria-label="active-trend"]'), null, '非速度指标不渲染趋势下拉')
    assert.equal(p.container.querySelectorAll('[aria-label$="-trend"]').length, 2, '仅两个速度行有下拉')
    const sel = p.container.querySelector('[aria-label="speedOut-trend"]')
    assert.equal(sel.value, 'off')
    await act(async () => {
      sel.value = '1m'
      sel.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    assert.deepEqual(setsTail[0], ['metricTrends', ['speedIn:5m', 'speedOut:1m']])
  } finally { await p.unmount() }
  const ro = makeServices(false).services
  const q = await renderPopover(ro)
  try {
    for (const s of q.container.querySelectorAll('select')) assert.equal(s.disabled, true)
  } finally { await q.unmount() }
})
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm build && node --test --experimental-strip-types test/gear-popover.test.mjs`
Expected: FAIL（仍渲染 12 个 select；active 行仍有下拉；options 数为 7）

- [ ] **Step 3: 实现 fields.tsx 与词典**

① `src/client/fields.tsx:2` import 增加 `TREND_METRIC_IDS`：

```ts
import { METRIC_BASE_ORDER, TREND_METRIC_IDS, encodeTrendToken, parseTrendToken, trendMap, type MetricId, type MiniDashboardConfig, type TrendRange } from '../config.ts'
```

② `src/client/fields.tsx:7-16` 注释与数组替换：

```ts
/** 趋势范围选项：off=关闭；2026-08-27 收缩为速度专属三档。 */
export const TREND_OPTIONS: Array<{ value: string; key: string }> = [
  { value: 'off', key: 'trendOff' },
  { value: '1m', key: 'trend1m' },
  { value: '3m', key: 'trend3m' },
  { value: '5m', key: 'trend5m' },
]
```

③ `src/client/fields.tsx:275-287` 的 `<select …>` 元素整体包一层白名单条件（JSX 内三元包裹，属性与子元素逐字不动）：

```tsx
            {(TREND_METRIC_IDS as readonly string[]).includes(id) ? (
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
            ) : null}
```

④ `src/client/index.tsx` zh 词典（`trendOff/trend1m/trend5m` 之间插入 3 分，删除四个超档位键）：

```ts
    trendOff: '关闭',
    trend1m: '1分',
    trend3m: '3分',
    trend5m: '5分',
```

⑤ en 词典同样处理：

```ts
    trendOff: 'Off',
    trend1m: '1m',
    trend3m: '3m',
    trend5m: '5m',
```

（以上两块各替换原先含 `trend30m/trend1h/trend5h/trend1d` 的六行。）

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm build && node --test --experimental-strip-types test/gear-popover.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/client/fields.tsx src/client/index.tsx test/gear-popover.test.mjs
git commit -m "refactor(ui): 趋势下拉收缩为速度行专属三档(off/1m/3m/5m)"
```

---

### Task 5: README 同步与全量验证

**Files:**
- Modify: `README.md:13`（功能段趋势线 bullet）
- Modify: `README.md:41`（配置表 metricTrends 行）

**Interfaces:**
- Consumes: Task 1–4 的最终行为。
- Produces: 文档与实现一致；全仓验证命令三连绿。

- [ ] **Step 1: README 功能段 bullet 替换**

`README.md:13` 整行替换为：

```markdown
- **速度趋势线（仅输入/输出速度两指标）** — 悬浮窗速度旁的独立 16px 条带 sparkline（不与文字重叠）：Grid 卡片中条带与数值同行、固定宽度右对齐并带渐变面积，Detail 行纯描边、位于行内容下方，Compact 不绘制、条带底边与数值文字底边对齐，0 值即条带底边。历史为纯客户端内存单层原始点序列（保 6 分钟，上限 720 点），页面刷新后从零积累。分辨率下限 = 刷新间隔。
```

- [ ] **Step 2: README 配置表 metricTrends 行替换**

`README.md:41` 整行替换为：

```markdown
| `metricTrends` | `["speedIn:5m","speedOut:5m"]` | 速度两指标的趋势线 `"id:range"` 编码数组（范围 1m/3m/5m），未列出即关闭；仅在 ⚙ 浮层或设置页「显示项」速度两行的下拉里调整，其余指标无趋势线 |
```

- [ ] **Step 3: 全量回归**

Run: `pnpm build && pnpm test && npx tsc --noEmit`
Expected: 构建成功、全部测试文件 PASS、tsc 无错误输出。

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "docs(readme): 同步速度专属趋势线的档位与存储说明"
```

---

## Self-Review 记录（写计划后自查）

- **Spec 覆盖**：§1→Task 1；§2→Task 2；§3→Task 3；§4→Task 4；§5 错误处理表由 Task 1 的清洗矩阵用例覆盖；§6(1)(2)→Task 2/1，§6(3)→Task 4，§6(4)→Task 3/Task 4，§6(5)→Task 5；§7 维持项无任务、无需代码。无缺口。
- **占位符扫描**：所有步骤给出完整代码/替换全文；「类似 Task N」式引用无；唯一自由度是 Task 2 Step 3 中 `lastT` 私有字段的去留，已在正文写明两种形态均可接受。
- **类型一致性**：`TREND_METRIC_IDS`（Task 1 定义，Task 4 消费）、`TrendRange '3m'`、`MAX_RAW_POINTS`/`RAW_KEEP_MS`（Task 2 导出并在其测试消费）、`series(index,…)` 2 维语义在 Task 3 映射处一致；`trend3m` 词条键在 fields.tsx `key:'trend3m'` 与词典两端一致。
