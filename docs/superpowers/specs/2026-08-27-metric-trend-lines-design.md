# 悬浮窗指标趋势线 设计文档

日期：2026-08-27
状态：方案 A 已确认；三个关键决策点（数据生命周期、默认状态、渲染范围）已由用户逐项选定。执行期用户修正：趋势线改独立条带不与指标文字重叠（见 plan Task 3b）。

## 背景与目标

为悬浮窗仪表盘的每个指标增加「变化趋势线」：以极简 sparkline 形式绘制在该指标的背景处，直观呈现近期变化形态。用户可在配置页对应指标行上开启/关闭趋势线，并从 **1min、5min、30min、1h、5h、1day** 六档范围中选择时间窗口。

本文档取代《dsh-mini-dashboard 设计文档》(2026-08-26) 「明确不做」中「不做历史趋势图」一项——该决定针对首版范围控制，本特性按正式需求立项。

## 已确认决策

| 决策点 | 结论 |
|---|---|
| 历史数据生命周期 | 仅内存。页面刷新后序列清空、逐步积累；不做 localStorage 持久化 |
| 默认开关 | 输入/输出速度默认开启（范围 5min），其余六类指标默认关闭 |
| 渲染布局 | Grid 卡片背景 + Detail 行背景；Compact 单行跳过 |

整体方案选型为 **方案 A**：单数组配置字段 + 客户端共享内存序列缓冲。被否决的方案 B（每指标两个扁平字段共 16 个新字段）因 schema 与设置页装配重复膨胀而不采用。

## §1 配置面（src/config.ts）

新增单字段 `metricTrends: string[]`：

- 元素编码 `"<metricId>:<range>"`，如 `"speedIn:5m"`。
- `metricId` ∈ 现有八指标 ID；`range` ∈ `'1m' | '5m' | '30m' | '1h' | '5h' | '1d'`。
- 未出现在数组中的指标 = 该指标趋势线关闭。同一指标最多一个条目（首个生效）。
- 默认值：`['speedIn:5m', 'speedOut:5m']`。

```ts
export type TrendRange = '1m' | '5m' | '30m' | '1h' | '5h' | '1d'
export const TREND_RANGE_MS: Record<TrendRange, number> = {
  '1m': 60_000, '5m': 300_000, '30m': 1_800_000,
  '1h': 3_600_000, '5h': 18_000_000, '1d': 86_400_000,
}
export const TREND_DEFAULTS = ['speedIn:5m', 'speedOut:5m']
// Config 增补：
metricTrends: z.array(z.string()).default([...TREND_DEFAULTS]),
```

校验沿用 `metricOrder` 的宽松模式：schema 只约束为数组；`normalizeConfig()` 通过纯函数 `parseTrendToken(token)` 清洗——拆分非法格式、未知指标、未知范围的元素一律丢弃，同指标去重保首个，维持原顺序。`MiniDashboardConfig` 接口同步加 `metricTrends: string[]`。

辅助读取面供渲染与 UI 共用：

```ts
/** 解析整份配置为 指标→范围 映射（已清洗）。 */
export function trendMap(cfg: MiniDashboardConfig): ReadonlyMap<MetricId, TrendRange>
```

## §2 数据采集与序列存储（新文件 src/core/trend.ts，纯函数层）

### 值口径

与指标显示值完全一致：把 `DashView` 的八个数值 `[activeCount, todayCount, speedIn, speedOut, todayIn, todayOut, todayCacheRead, todayCacheWrite]` 按 `MetricId` 固定索引映射成一个采样点。累计类指标（今日输入/输出/缓存）画的就是当日累计原值曲线；速度类画 tok/s 原值曲线。

### TrendBuffer API

```ts
export class TrendBuffer {
  /** t 毫秒时间戳；v 为上表固定顺序的 8 元素数组。幂等节流由调用方保证。 */
  push(t: number, v: readonly number[]): void
  /** 取 [now-rangeMs, now] 内某指标的采样序列（升序）；不足时不做任何合成。 */
  series(index: number, rangeMs: number, nowMs: number): Array<{ t: number; v: number }>
}

/** 纯几何：序列 → SVG path 字符串（单位空间 0..1×0..1）。
 * X 按 [now-rangeMs, now] 绝对时间映射：右缘恒为最新数据，缓冲不足整窗时
 * 曲线贴右、左侧留空。Y 归一化：变化序列按窗口 [min,max] 归一化、双侧各留 12% 铺满
 * 条带高度（lo→底 88%、hi→顶 12%，高值朝上）；持平序列不分正负一律贴底。条带底部
 * 恒显基准线仅作视觉参照，不参与归一化。 */
export function sparkPaths(
  points: Array<{ t: number; v: number }>,
  rangeMs: number,
  nowMs: number,
): { line: string; area: string }
```

### 分层存储

单层等距抽稀会随运行时间恶化短范围的分辨率（1min 窗口最终只剩两三个点），故按时间分层：

| 层 | 覆盖 | 分辨率 |
|---|---|---|
| 原始层 | 最近 35 分钟（覆盖 30m 档全部 + 余量） | 采样频率本身（= refreshMs） |
| 聚合层 | 35 分钟前至 24 小时前 | 5 分钟定宽桶，桶内平均，代表时刻取桶中点 |

每次 push 按时间顺序推进：新点进原始层尾部；原始层头部超出 35 分钟的点在弹出前折入所属 5 分钟桶（桶闭合即固化均值）；聚合层超 24 小时的桶整体剔除。采样间隙（标签页休眠、面板隐藏）不补偿，恢复后按新时间点继续。

内存上限约两千余点（<200KB），与 refreshMs 无关地有界。

### 采集时机与守卫

- 由 `useDashboardView` 在渲染体内、节拍到点（beatDue）时同步采样；严格按 refreshMs 节流，节拍外的快照噪声渲染与视图未就绪的首拍均不采样。
- 总开关关闭时停止渲染与采样；仅关闭悬浮窗（×）时组件仍常驻挂载、按 refreshMs 继续采样，重开窗口即见连续历史（对首版措辞的实现期修正，行为更有利且不改配置面）。
- `sessions` 服务缺失时无值可采，缓冲保持空，趋势自然不渲染。

### 已知边界（接受）

- 日切换瞬间累计类指标回落到接近 0，曲线上表现为悬崖；原样呈现，不做差分校正。
- 标签页休眠产生的长时间空白直接连线跨过。
- 页面刷新丢历史：长期范围（5h/1d）需持续挂机攒数据才完整。

## §3 渲染层（layouts.tsx + OverlayRoot.tsx）

新组件 `TrendSpark({ buf, index, rangeMs, showArea })`：

- 渲染为专用条带 `div.dsh-mdb-trend`：高度 16px 的相对定位块级元素，走常规文档流（不在文字下层）；Grid 卡片内由调用方经可选 `style` 覆盖几何为与数值同行、固定宽度右对齐的芯片形态，Detail 内仍追加在行内容之后。内部 SVG 在条带内 `absolute inset:0`、`preserveAspectRatio="none"`、viewBox `0 0 100 100`；`pointerEvents:none`。序列不足整体返回 null，条带零占位、不占空间。
- `<path>` 用 `sparkPaths` 产出的单位空间路径，`vector-effect="non-scaling-stroke"` 保证非均匀缩放下描边宽度不变形；描边色 `color-mix(in srgb, currentColor 45%, transparent)`。
- `showArea=true`（Grid 卡片）附带 12%→透明渐变填充（渐变 id 用 React `useId` 保证实例唯一）；Detail 行仅描边。
- 序列不足 2 点时不渲染任何节点。

接入点：

- `GridLayout` 卡片格第一行为横向 flex 的「数值 + 右对齐定宽趋势条带（`TREND_CHIP_W_PX = 56`）」同行结构，标签保持第二行（执行期二次用户修正：条带不再独占一行；三次修正：同行容器 `alignItems:'flex-end'`，条带底边与数值文字底边对齐）；`DetailLayout` 每行两段式：先「标签 …… 数值」行内容，随后追加趋势条带。
- 执行期五次用户修正：Grid 行内芯片改可收缩（`flexShrink:1`、`minWidth:28`）在窄卡下避让数值（数值 span 加溢出省略保护）；同时 `TrendSpark` 新增可选 `baseline` 入参（Grid 传 true），条带底部经排在调用方 style 展开之后的 `borderBottom` 恒显 1px 底部基准线，作常驻视觉参照（不代表 0；执行期六次用户修正：3e 的绝对 0 锚定为过度矫正已回退——曲线按窗口 min/max 双侧 12% 铺满、仅持平贴底）。
- 数据来源：`useDashboardView` 创建 `useRef(new TrendBuffer())` 并每 tick 推入；经 `LayoutProps` 下传 `buf`，各布局按 `cfg` 经 `trendMap()` 查得自身范围。
- 趋势条带独占自己的区域，不与指标文字重叠、不改变其排版。

## §4 配置 UI 与 i18n（fields.tsx + client/index.tsx 词典）

`SortableVisibleList` 每个「显示项」行的尾部追加一个下拉框，单个控件同时承担开关与范围两个语义：

- 选项：关闭 / 1分 / 5分 / 30分 / 1时 / 5时 / 1天（英文 Off / 1m / 5m / 30m / 1h / 5h / 1d）。
- 当前值取 `trendMap(cfg)`；变更时整组写回：移除该指标旧条目，若选择了非「关闭」则追加 `${id}:${range}`，走现有 `setConfig('metricTrends', arr)` 防抖写路径与本地即时覆盖机制。
- ⚙ 浮层与内置设置页共用该组件，自动同时获得能力。
- 宽度预算：下拉约 4.5em，`GearPopover` minWidth 290 容纳无虞；不可写时控件 disabled。

词典增补键：`trendOff` 与六个范围标签（zh/en 各七条）。

## §5 错误处理

| 场景 | 行为 |
|---|---|
| 落盘配置中 metricTrends 为非数组 | schema 兜底取默认 |
| 含脏元素（乱码格式/未知指标/未知范围） | normalize 静默清洗丢弃 |
| 同指标重复条目 | 首个生效，其余丢弃 |
| 缓冲空 / 窗口内不足 2 点 | 不渲染趋势线节点 |
| 数值异常（NaN 等） | 上游 buildView 已保证数值性；push 侧再做一次 Number 有限性过滤 |
| localStorage 不可用等存储问题 | 不适用（无持久化） |

## §6 测试策略

1. 新文件 `test/trend.test.mjs`（node:test）：push 后原始层保留密度；超龄点正确折入聚合层且桶宽/保留期正确；series 对六档范围的窗口裁剪正确；长跑内存有界（模拟 36h 推入断言层数上限）；sparkPaths 的 min/max 归一化、持平中线、面积路径合法性。
2. `config.test.mjs` 补充：默认含两条速度条目；schema 拒绝非数组；normalize 清洗脏元素/去重的矩阵断言。
3. jsdom 冒烟（client-skeleton / gear-popover 测试扩展）：配置了趋势的指标行出现 select 且选项数 = 7；改选触发 `setConfig('metricTrends', …)` 整组写入；喂假缓冲后 GridLayout 渲染出 `<path>`、未配置的格与 Compact 布局不出 SVG。
4. README 更新配置表、功能说明与验收清单。

## 明确不做（YAGNI）

- 不做多指标叠加对比图、坐标轴刻度、hover 数值提示。
- 不做历史持久化与跨设备同步。
- 不做插值/缺失段平滑、离群点处理。
- Compact 布局不支持趋势线。
