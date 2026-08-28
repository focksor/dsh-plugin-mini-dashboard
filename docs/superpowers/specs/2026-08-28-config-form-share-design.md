# 悬浮窗 ⚙ 弹层与「设置」页共享配置表单 — 设计

日期：2026-08-28　状态：已确认（用户逐项批准）

## 背景

`GearPopover`（悬浮窗 ⚙ 配置弹层）与 `SettingsPage`（设置 → 仪表盘页）的表单体约 70 行几乎逐行重复，且存在漂移：

| 差异 | GearPopover | SettingsPage（基准） |
| --- | --- | --- |
| 「外观」(secLook) 分组 | 无，字段混入「布局与节奏」 | 有（Divider + 独立分组） |
| 外观字段顺序 | 前景透明→吸附→阈值→背景透明 | 吸附→阈值→前景透明→背景透明 |
| 底部 configHint | 不显示 | 显示 |
| 写失败提示 | 显示（fontSize 10） | 只订阅不显示 |
| configUnavailable 字号 | 未设 | fontSize 11 |
| 配置订阅 | 依赖父级 OverlayRoot 间接重渲染 | 自行订阅 |

## 决策（用户确认）

1. **写失败提示：两页统一显示**（共享表单内置；设置页补上缺失的错误可见性）。
2. **configHint：悬浮窗也加上**（两页完全一致）。
3. 其余差异一律以设置页为准（secLook 分组、字段顺序、fontSize 11）。

## 方案

**方案 A（采纳）：新建 `src/client/configForm.tsx` 导出 `ConfigForm`。**
备选：塞进 `fields.tsx`（打破原子行组件分层）、SettingsPage 导出给 GearPopover（依赖方向别扭）——均否决。

## 设计

### `ConfigForm({ services })`（configForm.tsx）

- **自订阅**：`subscribeConfig` + `subscribeWriteErrors` 触发 bump 重渲染（沿用 SettingsPage 现有模式）→ 表单在任何宿主里自我保鲜，GearPopover 不再依赖父级间接重渲染。
- **字段结构（以设置页为准）**：
  `secBase`(启用) → `secBehavior`(布局/刷新/速度统计/包含思考/每行显示数) → `Divider`+`secLook`(吸附/阈值/前景透明度/背景透明度) → `Divider`+`secShow`(可显示项+趋势)。
- **统一页脚**：`configUnavailable`(opacity .7, fontSize 11，仅不可写时) → 写失败(红 #e5484d, fontSize 11，仅有错时) → `configHint`(opacity .6, fontSize 11)。

### 两入口瘦身

- `SettingsPage`：根容器 `.dsh-mdb-settings`（保留 `width:100%` 契约）+ `<ConfigForm/>`；删除自有订阅代码。
- `GearPopover`：遮罩 + `pickPopoverX` 定位外壳原样保留（平移、resize 监听、stopPropagation）+ `<ConfigForm/>`；删除表单 JSX、writeErr 状态与订阅。
- 两页各自的容器 gap（设置页 8 / 弹层 6）与字号风格不变（ConfigForm 是 fragment，间距由父容器控制）。

### 测试

- 现有断言全部兼容（select=6、checkbox=11、`#trendLabel`、禁用、定位 transform 不受影响）。
- 新增对齐回归：两页均渲染 `#secLook` 分组与 `#configHint`；写失败时两页均显示 `#writeFailed` 摘要。
- 全量 `npm test`（pretest 先构建）+ `tsc --noEmit` 验证。

## 不做的事

- 不改 `fields.tsx` 原子组件、不改 services 接口、不改弹层定位逻辑、不引入 variant prop。
