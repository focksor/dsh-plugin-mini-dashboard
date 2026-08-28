# 速度单位可配置（num/s → num+unit/s，默认 t） 设计文档

日期：2026-08-28
状态：方案 A（配置字段 + formatRate 参数）已确认；关键决策点由用户选定（做成可配置设置项，且允许配置为空）。

## 背景与目标

速度类指标（speedIn / speedOut）当前显示为 `12.3/s`（纯数字 + `/s`）。目标：改为 `数字 + 单位 + /s` 形式，单位默认 `t`（token），即 `12.3t/s`；单位做成用户可配置设置项，**允许配置为空**——为空时回退为现有的 `12.3/s` 形式。

speedIn 与 speedOut 共用同一单位（一个配置字段管两个速度指标）。

## 已确认决策

| 决策点 | 结论 |
|---|---|
| 单位是否可配置 | **做成配置项** `speedUnit`（自由文本，默认 `'t'`），⚙ 弹层与设置页暴露 |
| 空值语义 | 配置为空字符串（或纯空白）→ 不拼单位，显示 `12.3/s`（旧行为） |
| 两个速度指标 | 共用一个 `speedUnit` 字段，不拆分 |

## 方案取舍

- **方案 A（采纳）**：`speedUnit` 配置字段 + `formatRate(perSec, unit?)` 可选参数，布局层从 `cfg` 传入。核心纯函数化，配置走既有 settings 流（`{ ...CONFIG_DEFAULTS, ...value }` 合并使旧落盘配置自动获得默认 `'t'`）。
- 方案 B（否决）：把单位塞进 `buildView` 产出的 `DashView`——显示层关注点污染视图契约，跨宿主/客户端边界改动面更大。
- 方案 C（否决）：单位走 locale 词条（按语言给后缀）——单位是度量语义不是翻译，且无法满足"用户可配置"。

## §1 配置面（src/config.ts）

- `MiniDashboardConfig` 新增 `speedUnit: string`；`CONFIG_DEFAULTS.speedUnit = 't'`。
- zod schema 新增 `speedUnit: z.string().default('t')`；空字符串合法（schema 为普通 string，不做 min(1) 收紧）。
- `normalizeConfig()` 不触碰该字段（字符串透传，无需清洗）。
- 旧落盘配置无该键 → 合并默认 `'t'`，无需迁移代码。

## §2 格式化（src/core/format.ts）

- 签名改为 `formatRate(perSec: number, unit?: string): string`。
- 回退判定看 trim：空串 / 纯空白 / 未传 / 非字符串 → 后缀 `/s`；有效单位**原样拼接、保留用户输入的空格**（执行期用户修正：不 strip）→ 后缀 `${unit}/s`。示例：`' t'` → `12.3 t/s`、`' tok '` → `12.3 tok /s`。
- 数字部分逻辑不变：`0 → "0"`、`≥100 取整`、`<100 保留 1 位小数`。示例：默认 → `12.3t/s`、`0t/s`；空单位 → `12.3/s`、`0/s`。

## §3 渲染接线（src/client/layouts.tsx）

- `cellValues()` 增加 `unit` 参数，speedIn / speedOut 分支以 `formatRate(view.speedX, unit)` 取值；`metricCells()` 传 `cfg.speedUnit`。
- 其余指标、布局结构、趋势线渲染零改动。

## §4 配置 UI 与 i18n（fields.tsx + configForm.tsx + locales.ts）

- `fields.tsx` 新增 `TextRow`：label + `<input type="text">`，`disabled` 遵循 `configWritable`，onChange 经 `services.setConfig('speedUnit', v)` 写回；样式沿用 `rowStyle`/`selectStyle` 同族。
- `configForm.tsx` 在 `speedIncludeThinking` 开关之后插入一行，label 取 `services.t('speedUnit')`。
- 词典 zh/en 同步新增 `speedUnit`（'速度单位' / 'Speed unit'）；键集一致性由 `test/locales.test.mjs` 守护。

## §5 错误处理

| 场景 | 行为 |
|---|---|
| unit 传入非字符串（含 undefined） | 视同空，后缀 `/s` |
| unit 为纯空白 | trim 后为空 → 后缀 `/s` |
| 落盘 speedUnit 非字符串 | 客户端合并不做 schema 重校验；formatRate 的 typeof 防御视同空 → 后缀 `/s`，不抛错 |
| 旧配置无 speedUnit 键 | 合并默认 `'t'` |
| 只读模式（configWritable=false） | TextRow 禁用，不可写 |

## §6 测试策略

1. `test/stats.test.mjs`：formatRate 用例扩充——默认/显式 `'t'`、空串、纯空白、非字符串入参；数字边界（0 / <100 / ≥100）× 单位拼接组合。
2. `test/float.test.mjs`：两处 `'0/s'` 静止断言改为 `'0t/s'`（默认单位下）；非零估算断言改查非 `'0t/` 前缀形态。
3. `test/layouts.test.mjs`：新增用例——默认配置渲染出 `…t/s`；`speedUnit: ''` 时回退 `…/s`；自定义单位（如 `'tok'`）渲染 `…tok/s`。
4. `test/gear-popover.test.mjs`（⚙ 弹层渲染共享 ConfigForm，`sets` 数组捕获 setConfig）：speedUnit 行渲染、只读禁用、输入触发 `setConfig('speedUnit', …)`。
5. `test/locales.test.mjs`：zh/en 键集自动校验，新增键双侧补齐即过。
6. 验证命令：`pnpm test`（pretest 先构建）、`pnpm build`。

## 明确不做（YAGNI）

- 不做 per-metric 单位（speedIn/speedOut 各一个单位）。
- 不做单位候选下拉/预设列表——自由文本即可。
- 不做单位换算（t/K/M 进制联动），数字格式保持现状。
- 不做持久化旧值迁移提示。
