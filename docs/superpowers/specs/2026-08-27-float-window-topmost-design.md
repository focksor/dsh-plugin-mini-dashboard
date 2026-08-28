# 悬浮窗置于最顶层 — 设计

日期：2026-08-27 · 状态：已确认（用户选定方案 1）

## 问题

悬浮窗（`FloatWindow`，根 `zIndex:50`）挂在宿主 `shell.overlay` 槽位。宿主把该槽位渲染在
`.overlayLayer` 容器（`position:absolute; inset:0; z-index:20; pointer-events:none`）内 ——
这是一个**层叠上下文**。悬浮窗自身的 z-index 只在该上下文内部比较，因此整个仪表盘永远被
压在宿主更高层级之下：下拉/浮卡（z 100/101）、模态遮罩（z 1000）、对话框（z 1100）。

结论：单纯调大悬浮窗的 z-index 无效，必须脱离该层叠上下文。

## 方案（已选定）：Portal 到 document.body + 顶层 z-index

- `OverlayRoot` 用 `react-dom` 的 `createPortal(<FloatWindow/>, document.body)` 渲染。
- 悬浮窗根层 `zIndex: 50 → 2147483000`（int32 近顶约定，压过宿主最高 1100）。
- ⚙ 配置弹层（backdrop 51 / panel 60）是悬浮窗内部相对层级，随 portal 整体到顶，
  相对顺序不变，不改。
- 主题安全：宿主把 `color-scheme` 设在 `<html>` 上，`Canvas/CanvasText` 系统色在 body 下
  解析不变，深浅色外观不受影响。
- 拖拽/拉伸/多窗口几何全部基于 window 监听 + fixed 定位，portal 不影响。
- 模块边界：宿主模块注册表（web 前端 `Jd()`）提供 `"react-dom"`，构建把它加入 esbuild
  external 即可，不增大产物。

### 被否决的备选

1. 注入 CSS 抬高整个 `[data-shell-overlay]` 层 —— 会把共享该槽位的其它插件（右缘启动
   Tab 等）一并抬到对话框之上，越权影响宿主分层契约。
2. 仅调大 z-index —— 被层叠上下文困住，无效。

## 行为影响（接受的取舍）

- 悬浮窗与 ⚙ 弹层打开期间会盖住宿主对话框（弹层 backdrop 全屏）。关闭即恢复；
  这是「置于最顶层」的直接语义。
- 其它 `shell.overlay` 插件不受影响（portal 只搬走本插件内容）。

## 测试（TDD）

- `float.test.mjs` 全部悬浮窗查询从挂载容器切到 `document.body`（契约变更：悬浮窗是
  body 直接子节点）。
- 新增断言：`.dsh-mdb-float` 的 `parentElement === document.body`、`zIndex === 2147483000`、
  挂载容器内不再出现悬浮窗。
- 红 → 实现绿 → 全量 `pnpm test` + `pnpm build` + `npx tsc --noEmit`。

## 验收

- [ ] 悬浮窗盖在宿主设置对话框（z 1100）之上
- [ ] ⚙ 弹层相对悬浮窗层级关系不变
- [ ] 深浅色主题下外观不变
- [ ] 拖动/拉伸/吸附/多窗口夹取行为不变
