# 悬浮窗高度比例填充 设计文档

日期：2026-08-27 · 状态：已批准（用户选定方案 A）

## 问题

悬浮窗拉宽时，Grid 指标卡列宽是 `repeat(n, minmax(0,1fr))`，卡片随窗口**等比变宽**；
但拖高时网格行高仍是内容自适应的绝对值 —— 多出的高度变成底部空白（过矮时改为滚动），
指标显示器不跟随窗口高度变化。

## 目标语义（与宽度对齐）

`floatHeight` 有确定值（≥120）时，指标显示器按比例**铺满可用高度**：

- **Grid**：根容器 `height:'100%'`，显式行模板 `repeat(ceil(格数/列数), minmax(min-content, 1fr))`
  —— 每行先保住内容下限，剩余高度按行 1fr 均分；单元格默认 stretch 撑满所在行轨。
- **Detail**：根容器 `height:'100%'`，每个指标行块 `flex:'1 0 auto'` —— 富余空间按行均分，
  shrink 0 保证行不低于内容高度。
- **Compact**：单行文本无可分配的行，改为内容区垂直居中（`height:'100%' + display:flex + alignItems:center`）。
- 文字/数值字号不变；趋势条带保持固定几何（Grid 内为 56px 芯片）。

## 修订（用户三次修正：内容按高度居中）

实现后用户反馈「拉升后，内容按高度居中」：初版内容组在拉伸容器内**顶部锚定**、
空白留在卡底，观感失衡。修订为——

- **Grid**：单元格追加 `justifyContent:'center'`，「数值行（含趋势芯片）+ 标签」内容组在卡内垂直居中；
- **Detail**：行块同追加 `justifyContent:'center'`，「行线 + 描边条带」组在拉伸块内垂直居中；
- **Compact**：本就垂直居中，不变。

居中是纯 flex 主轴对齐，不改变均分与滚动回退语义；`fillV` 缺省时同样不产生任何样式差异。

## 关键取舍

1. **行下限用 `min-content` 而非宽度方向的 `0`**：垂直方向用 0 会把过矮窗口压成裁字。
   保留外层 `overflowY:auto` 的既有滚动契约 —— 行总高超出容器时产生布局溢出，
   由最近滚动容器接管（回退为今天的滚动行为）；空间富余时按比例铺满。
2. **auto 高度模式（`floatHeight:-1`）零影响**：`fillV=false` 时所有新增样式键为
   条件展开的空对象，DOM 样式与改动前完全一致。
3. **持久化不变**：仍写 px 值到 `floatWidth/floatHeight`，多窗口夹取逻辑不动；
   「比例」只作用于显示层填充。
4. 布局组件仅被 FloatWindow 经 `layoutBody` 使用，无其他调用方受影响。

## 实现面

- `src/client/layouts.tsx`：`LayoutProps` 增加 `fillV?: boolean`；三个布局按上表加条件样式。
- `src/client/OverlayRoot.tsx`：`layoutBody(...)` 追加 `fillV` 形参并在 `FloatWindow`
  渲染期以 `size.h !== null` 传入（拖高过程中逐帧生效）。
- 无新配置字段、无测量代码、无 ResizeObserver —— 纯声明式 CSS 分支。

## 测试计划

沿用 `test/layouts.test.mjs` 的 jsdom 渲染断言模式（断言样式串而非真实布局）：

1. Grid：`fillV=true` 断言根 `height:100%` 与 `gridTemplateRows: repeat(R, minmax(min-content, 1fr))`；
   缺省/false 时两键均不存在。
2. Detail：`fillV=true` 断言根 `height:100%` 且每行块 `flex:'1 0 auto'`；缺省时不存在。
3. Compact：`fillV=true` 断言 `display:flex / alignItems:center / height:100%`；缺省时不存在。
4. float 集成：初始 `floatHeight>=120` 渲染出的网格带比例行模板；`floatHeight=-1` 不带。
5. 全量既有测试回归通过。
