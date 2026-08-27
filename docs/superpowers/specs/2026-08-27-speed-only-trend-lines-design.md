# 速度专属趋势线（1m/3m/5m） 设计文档

日期：2026-08-27
状态：方案 A（保留 metricTrends 单数组收窄合法集合）已确认；两个关键决策点（旧配置迁移语义、缓冲层简化深度）由用户选定。

## 背景与目标

对《悬浮窗指标趋势线》（2026-08-27）做范围收缩：**删除速度以外六类指标的趋势线实现与配置项**，速度档位从六档收敛为 **1min / 3min / 5min** 三档。

本文档取代《悬浮窗指标趋势线 设计文档》中与本次收缩冲突的条目；历史序列仍为纯客户端内存采样，生命周期语义不变。

## 已确认决策

| 决策点 | 结论 |
|---|---|
| 旧落盘配置迁移 | **静默丢弃**：非速度指标的 token、不在新档位表内的 range 整条丢弃，对应趋势回到关闭态；不做就近迁移 |
| 缓冲层简化 | **彻底简化**：TrendBuffer 只保 2 维向量与单层原始点，聚合层整套删除 |
| 配置载体 | 保留 `metricTrends` 单数组（方案 A）；每指标双扁平字段路线维持否决 |

## §1 配置面（src/config.ts）

- `TrendRange` 收敛为 `'1m' | '3m' | '5m'`；`TREND_RANGE_MS = { '1m': 60_000, '3m': 180_000, '5m': 300_000 }`。
- 新增导出 `TREND_METRIC_IDS: readonly ['speedIn', 'speedOut']`，作为趋势配置的唯一指标白名单。
- `parseTrendToken()` 校验收紧两处：id 必须属于 `TREND_METRIC_IDS`（非速度 id 返回 null）、range 必须在 `TREND_RANGE_MS` 表内（否则 null）。由此 `normalizeConfig()` 的现有清洗循环天然完成静默丢弃，无需新增迁移代码。
- `metricTrends` 字段类型 `string[]`、zod schema 行、`TREND_DEFAULTS = ['speedIn:5m', 'speedOut:5m']` 均不变；`trendMap()` 逻辑不变。
- 用户可见效果：曾配置 `"speedIn:30m"` 的用户升级后输入速度趋势变为关闭态（非降级到 5m）。

## §2 序列层（src/core/trend.ts）

- 采样向量 DIM 由 8 → 2：`TREND_FIELDS = ['speedIn', 'speedOut']`；`viewSample(view)` 只读这两个字段。
- 单层原始点存储：
  - 删除聚合层全部机制：`BUCKET_MS`、`COARSE_KEEP_MS`、`Acc` 接口、`fold()` 折桶逻辑、`coarse` 数组及其在 `series()` 的拼接分支。
  - `RAW_KEEP_MS` 由 35 分钟缩至 **6 分钟**（最大档 5min + 余量），超龄点弹出即弃。
- 防御硬顶：`MAX_RAW_POINTS` 由 6000 改为 **720**（最快 refreshMs=1000 时约 12 分钟容量），超限 shift 弹出最老点直弃。
- 对外 API 形态不变：`push(t, values)`（values 取前两维）、`series(index, rangeMs, nowMs)`（index ∈ {0,1}，越界返回空数组）、非有限值按 0 折入的过滤不变；`sparkPaths()` 一行不动。

## §3 渲染层（layouts.tsx + OverlayRoot.tsx）

- `INDEX_OF_TREND(id)` 八项映射缩为 `speedIn→0 / speedOut→1`，注释同步。
- 其余零改动：`TrendSpark` 经 `trendMap(cfg)` 查不到非速度指标的 range 自然渲染 null（条带零占位契约延续）；Grid/Detail/Compact 结构、`TREND_CHIP_W_PX`、渐变与描边样式全部保持。
- OverlayRoot 的采样接线（节拍闸门、refreshMs 节流）不动。

## §4 配置 UI 与 i18n（fields.tsx + client/index.tsx）

- `TREND_OPTIONS` 变四项：off / 1m / 3m / 5m（中文 关闭/1分/3分/5分）。
- `SortableVisibleList` 中 select 仅当 `id ∈ TREND_METRIC_IDS` 时渲染；其余六行不再出现该控件。`nextTrendTokens` 整组写回逻辑不变（解析失败的 token 本就被过滤）。
- 词典（zh/en 同步）：删 `trend30m/trend1h/trend5h/trend1d` 四键，增 `trend3m`（'3分' / '3m'）；`trendOff/trend1m/trend5m` 保留。

## §5 错误处理

| 场景 | 行为 |
|---|---|
| 落盘 metricTrends 为非数组 | schema 兜底取默认（同现状） |
| 含非速度指标 token（如 `"todayIn:5m"`） | parseTrendToken 返回 null，normalize 静默丢弃 |
| 含超档位 token（如 `"speedIn:1h"`） | 同上整条丢弃，趋势关闭 |
| 同指标重复条目 | 首个生效（同现状） |
| push 非有限值 | 按 0 折入（同现状） |

## §6 测试策略

1. `test/trend.test.mjs` 重写缓冲相关用例：2 维 `viewSample` 映射断言；三档窗口（60s/180s/300s）裁剪正确、区间外点不出现；RAW_KEEP 超龄点弹出即丢（不再出现桶中点代表值）；模拟 ≥12 分钟 @1s 高频推入断言 `series` 总点数 ≤ 720 且窗口内完整；`sparkPaths` 用例原样保留。
2. `test/config.test.mjs` 清洗矩阵补充：默认值不变；`'speedIn:3m'` 合法；`"todayIn:5m"`、`"speedIn:30m"` 等被清洗；同指标去重保首个。
3. `test/gear-popover.test.mjs`：速度行下拉选项数 4；active 等「显示项」行不再渲染 select（负断言）；改选触发 `setConfig('metricTrends', …)` 断言沿用。
4. `test/layouts.test.mjs` / `test/float.test.mjs`：喂样构造随 DIM=2 同步（N8→N2）；Grid/Detail 渲染 `<path>`、Compact 不出 SVG 的既有断言方向不变。
5. README 功能段与配置表 `metricTrends` 行同步更新（档位、白名单、内存上限描述）。

## §7 维持不变的边界（确认不再改）

日切换悬崖原样呈现；标签页休眠空洞直接连线跨过；页面刷新后序列清零从零积累；Compact 不绘制趋势线；分辨率下限 = 刷新间隔。

## 明确不做（YAGNI）

- 不做旧值就近迁移提示或一次性写回清理。
- 不恢复其它指标的任何采样路径（含隐藏的 8 维向量保底）。
- 不做历史持久化。
