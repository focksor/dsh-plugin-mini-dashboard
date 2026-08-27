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
- `sparkPaths()` 函数体与其四条既有测试**保持现状一字不动**（2026-08-27 修正流后的铺满归一化语义：变化序列 min/max 双侧 12% 铺满、持平贴底 `Y_FLOOR_DRAW`）；本计划只重写其上方的缓冲段。`series(index, rangeMs, nowMs)` 对外语义不变（index ∈ {0,1}，越界返回 `[]`）。
- 测试命令固定为 `pnpm build && node --test --experimental-strip-types test/<file>.mjs`（pretest 已含 build，单独跑时先显式 build）。
- 工作区存在**用户并行线的未提交改动**（`README.md`、`src/client/index.tsx`、`src/client/GearPopover.tsx`、`src/client/OverlayRoot.tsx`、`src/client/services.ts`、`src/core/stats.ts`、`test/gear-popover.test.mjs` 等）。触碰这些文件的任务必须**精准暂存**：只把本任务的 hunk 加进暂存区，绝不把并行线增量卷入提交（沿用上轮台账纪律；无法精准暂存时立即上报控制器裁决）。`src/config.ts`、`src/core/trend.ts`、`src/client/layouts.tsx`、`test/config.test.mjs`、`test/trend.test.mjs`、`test/layouts.test.mjs` 当前无脏区，可整文件 add。
- 提交信息用中文常规提交格式（仓库既有惯例）。

---

### Task 1: config.ts —— 档位收敛与指标白名单

**Files:**
- Modify: `src/config.ts`（TrendRange/TREND_RANGE_MS 段、新增 TREND_METRIC_IDS 导出、parseTrendToken 一行）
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

替换 `test/config.test.mjs` 中 `parseTrendToken 合法/非法矩阵` 用例：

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

替换 normalize 清洗用例：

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

在 `非数组 metricTrends 清洗为空且不抛` 用例之后追加：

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

① 替换 `TrendRange` / `TREND_RANGE_MS` 两段：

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

② `parseTrendToken` 内的 id 校验行由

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
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/config.ts test/config.test.mjs
git commit -m "refactor(config): 趋势档位收敛 1m/3m/5m 并限定速度双指标白名单"
```

---

### Task 2: trend.ts —— 缓冲彻底简化为 2 维单层原始点（sparkPaths 段保持现状）

**Files:**
- Modify: `src/core/trend.ts`（重写文件头部至 TrendBuffer 类结束；其下 sparkPaths 段从 `/** 变化序列双侧余量：窗口 lo 距底、hi 距顶各 12%。 */` 起**逐字保留**）
- Test: `test/trend.test.mjs`（重写缓冲相关用例；四个 sparkPaths 用例段逐字保留）

**Interfaces:**
- Consumes: `DashView`（src/core/stats.ts）的 `speedIn` / `speedOut` 字段。
- Produces:
  - `export const RAW_KEEP_MS = 6 * 60_000`
  - `export const MAX_RAW_POINTS = 720`
  - `export function viewSample(view: DashView): number[]`（返回 `[view.speedIn, view.speedOut]`）
  - `export class TrendBuffer`：`push(t, values)` / `series(index, rangeMs, nowMs)` 签名与语义不变
  - 移除导出：`BUCKET_MS`、`COARSE_KEEP_MS`；顶部 `import type { MetricId }` 随 INDEX_OF 死代码一并移除
  - `sparkPaths(points, rangeMs, nowMs)` 不变（依赖的 `PAD`/`Y_FLOOR_DRAW` 常量与其注释一并保留）。

- [ ] **Step 1: 重写 test/trend.test.mjs**

整个文件替换为：下方缓冲段全文 + 文件尾追加分隔注释 `// ===== sparkPaths（原样保留，一段不动）=====` 后，**逐字复制当前文件**中从修复注（path 输出形如…）开始的 `coords` 工具函数与以下四个用例（勿凭记忆默写——现场拷贝防漂移）：
1. `sparkPaths 变化序列铺满 min/max 带：lo→底 88、hi→顶 12`
2. `sparkPaths 持平序列贴底（不分正负），不再画悬空中线`
3. `sparkPaths：X 绝对时间锚定与结构守卫、<2 点空串`
4. `sparkPaths 含负值退回 min/max 双侧余量归一化`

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
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm build && node --test --experimental-strip-types test/trend.test.mjs`
Expected: FAIL（导入的 `MAX_RAW_POINTS` 不存在等模块级错误）

- [ ] **Step 3: 重写 src/core/trend.ts 缓冲段**

删除文件头部（模块注释起）至 TrendBuffer 类结束的全部内容，替换为（文件其余部分——`PAD`/`Y_FLOOR_DRAW` 常量及其注释、`sparkPaths` 全部——逐字保留）：

```ts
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
```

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
- Modify: `src/client/layouts.tsx`（INDEX_OF_TREND 函数，八项 switch 收敛为两项判定）
- Modify: 其余部分零改动（Grid chip 的 `flexShrink:1/minWidth:28`、value span 省略保护等 3f/3h 成果一律不碰）
- Test: `test/layouts.test.mjs`（fedBuf 与 thin 单点喂样换形；`'active:1m'` 改 `'todayIn:5m'`）

**Interfaces:**
- Consumes: Task 2 的 `TrendBuffer.series(index, …)`（index∈{0,1}）、`MetricId` 类型。
- Produces: `INDEX_OF_TREND(id: MetricId): number`（模块内私有函数，`speedIn→0`、`speedOut→1`、其余 `-1`）；`TrendSpark` / GridLayout / DetailLayout 组件签名与 JSX 结构完全不变。

- [ ] **Step 1: 更新失败测试**

fedBuf 改为 2 维喂样（断言无需变更，只换样本形状）：

```js
function fedBuf() {
  const buf = new TrendBuffer()
  buf.push(NOW - 60_000, [10, 20])
  buf.push(NOW - 30_000, [14, 26])
  buf.push(NOW, [18, 32])
  return buf
}
```

thin 用例的单点喂样同步换形：

```js
  const thin = await renderComp(React.createElement(GridLayout, { ...props(['speedIn:1m']), buf: (() => { const b = new TrendBuffer(); b.push(NOW, [1, 0]); return b })() }))
```

`'active:1m'` 换成同为非速度白名单的 `'todayIn:5m'`（语义等价：未映射指标不得出现条带）：

```js
  const none = await renderComp(React.createElement(GridLayout, { ...props(['todayIn:5m']), buf: fedBuf() }))
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm build && node --test --experimental-strip-types test/layouts.test.mjs`
Expected: FAIL（八项 switch 与 2 维缓冲错位，趋势格取错向量下标）

- [ ] **Step 3: 实现 INDEX_OF_TREND 收敛**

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
- Modify: `src/client/fields.tsx`（import、TREND_OPTIONS、select 条件渲染）
- Modify: `src/client/index.tsx`（zh/en 词典趋势键增删；该文件含并行线脏区，须精准暂存）
- Test: `test/gear-popover.test.mjs`（select 总数断言、#trend 三用例重写；该文件含并行线脏区，须精准暂存）

**Interfaces:**
- Consumes: Task 1 的 `TREND_METRIC_IDS: readonly MetricId[]`、`TrendRange='1m'|'3m'|'5m'`；现有 `nextTrendTokens(cfg, id, next)`。
- Produces: UI 行为契约——每个指标行的尾部 select 仅对 `TREND_METRIC_IDS` 内的 id 渲染；四选项 off/1m/3m/5m；词典键 `trendOff/trend1m/trend3m/trend5m` 存在且 `trend30m/trend1h/trend5h/trend1d` 不再被引用。

- [ ] **Step 1: 更新失败测试**

① select 总数断言（现值 12）改为：

```js
    assert.equal(p.container.querySelectorAll('select').length, 6, '4 个全局 + 2 行速度趋势下拉')
```

② 整个 `#trend` 区块三个用例替换为：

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

① fields.tsx import 行增加 `TREND_METRIC_IDS`：

```ts
import { METRIC_BASE_ORDER, TREND_METRIC_IDS, encodeTrendToken, parseTrendToken, trendMap, type MetricId, type MiniDashboardConfig, type TrendRange } from '../config.ts'
```

② `TREND_OPTIONS` 注释与数组替换：

```ts
/** 趋势范围选项：off=关闭；2026-08-27 收缩为速度专属三档。 */
export const TREND_OPTIONS: Array<{ value: string; key: string }> = [
  { value: 'off', key: 'trendOff' },
  { value: '1m', key: 'trend1m' },
  { value: '3m', key: 'trend3m' },
  { value: '5m', key: 'trend5m' },
]
```

③ SortableVisibleList 内 `<select …>` 元素整体包白名单条件（属性与子元素逐字不动）：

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

④ zh 词典趋势键六行（trendOff…trend1d）替换为四行：

```ts
    trendOff: '关闭',
    trend1m: '1分',
    trend3m: '3分',
    trend5m: '5分',
```

⑤ en 词典同样替换：

```ts
    trendOff: 'Off',
    trend1m: '1m',
    trend3m: '3m',
    trend5m: '5m',
```

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm build && node --test --experimental-strip-types test/gear-popover.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit（精准暂存！）**

```bash
# src/client/fields.tsx 无脏区，整文件 add；index.tsx 与 gear-popover.test.mjs 只暂存本任务 hunk
git add src/client/fields.tsx
git add -p src/client/index.tsx test/gear-popover.test.mjs   # 仅选趋势相关 hunk
git commit -m "refactor(ui): 趋势下拉收缩为速度行专属三档(off/1m/3m/5m)"
```

提交后自检：`git show --stat HEAD` 应只见 fields.tsx 全量 + 另两文件的部分改动；若无法精准暂存，停下上报控制器，不得整文件卷入。

---

### Task 5: README 同步与全量验证

**Files:**
- Modify: `README.md` 功能段趋势线 bullet 与配置表 `metricTrends` 行；该文件含并行线脏区，须精准暂存

**Interfaces:**
- Consumes: Task 1–4 的最终行为。
- Produces: 文档与实现一致；全仓验证命令三连绿。

- [ ] **Step 1: 功能段 bullet 整行替换**

以 `- **指标趋势线**` 开头的整行为锚（现行文本含"曲线按窗口 min/max 双侧 12% 铺满条带高度，持平贴底，窄卡下芯片可收缩避让数值"等 3g/3h 措辞），替换为：

```markdown
- **速度趋势线（仅输入/输出速度两指标）** — 悬浮窗速度旁的独立 16px 条带 sparkline（不与文字重叠）：Grid 卡片中条带与数值同行、固定宽度右对齐并带渐变面积，Detail 行纯描边、位于行内容下方，Compact 不绘制、条带底边与数值文字底边对齐，曲线按窗口 min/max 双侧 12% 铺满条带高度，持平贴底，窄卡下芯片可收缩避让数值。历史为纯客户端内存单层原始点序列（保 6 分钟，上限 720 点），页面刷新后从零积累。分辨率下限 = 刷新间隔。
```

- [ ] **Step 2: 配置表 metricTrends 行整行替换**

以 `| `metricTrends` |` 开头的整行为锚，替换为：

```markdown
| `metricTrends` | `["speedIn:5m","speedOut:5m"]` | 速度两指标的趋势线 `"id:range"` 编码数组（范围 1m/3m/5m），未列出即关闭；仅在 ⚙ 浮层或设置页「显示项」速度两行的下拉里调整，其余指标无趋势线 |
```

- [ ] **Step 3: 全量回归**

Run: `pnpm build && pnpm test && npx tsc --noEmit`
Expected: 构建成功、全部测试文件 PASS、tsc 无错误输出。

- [ ] **Step 4: Commit（精准暂存！）**

```bash
git add -p README.md   # 仅暂存上述两处 hunk
git commit -m "docs(readme): 同步速度专属趋势线的档位与存储说明"
```

提交后自检同 Task 4 Step 5：并行线 hunk 必须仍在工作区未暂存状态。

---

## Self-Review 记录（2026-08-27 二稿，随并行修正流刷新）

- **Spec 覆盖**：§1→Task 1；§2→Task 2；§3→Task 3；§4→Task 4；§5 错误处理表由 Task 1 清洗矩阵覆盖；§6(1)(2)→Task 2/1，§6(3)→Task 4，§6(4)→Task 3/4，§6(5)→Task 5；§7 维持项无代码任务。无缺口。
- **并行修正流同步**：3g/3h 后 `sparkPaths` 段与其四条测试列为「保持现状」约束对象（Global Constraints 明示）；Grid chip 防挤压成果（flexShrink/minWidth/value-ellipsis）列入 Task 3 不触碰面；README 锚句与替换文案取当前基线。
- **占位符扫描**：所有步骤给出完整代码；唯一复制型指令是 Task 2 Step 1 尾部的「四个 sparkPaths 用例逐字取自当前文件」——防漂移的刻意设计（台账曾有简报笔误事故，现场拷贝优于计划转抄）。
- **类型一致性**：`TREND_METRIC_IDS`（Task 1 定义，Task 4 消费）、`'3m'` 档位、`MAX_RAW_POINTS` 导出并在同任务测试消费、2 维向量在 Task 2/3 间一致、`trend3m` 词条键在 fields/词典/测试三处一致。
