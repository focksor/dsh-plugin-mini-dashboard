# dsh-mini-dashboard 设计文档

日期：2026-08-26
状态：已与用户逐段确认（方案 A；§1–§6 全部通过）

## 目标

为 DSH Web GUI 提供一个树外插件包 `dsh-mini-dashboard`：在侧边栏底部「设置」按钮行上方显示一个迷你仪表盘，展示会话与 token 用量统计；所有显示项、布局、刷新节奏可通过 DSH 内置「设置」对话框及面板内浮层配置，配置持久化到 `~/.dsh/settings.yaml`。

## 展示指标

| 指标 | 定义 |
|---|---|
| 活跃会话 | 过滤后 `running === true` 的会话行数 |
| 今日总会话数 | 过滤后 `updatedAt ≥ 本地今天 00:00` 的会话行数 |
| 当前输入速度 | 滚动 10s 窗口内 `uncachedInputTokens` 累计增量 ÷ 时间差（tok/s） |
| 当前输出速度 | 同上，桶为 `outputTokens` |
| 今日输入 | 今日行的 `uncachedInputTokens` 求和 |
| 今日输出 | 今日行的 `outputTokens` 求和 |
| 今日缓存 | 默认 `cacheReadTokens + cacheWriteTokens` 合并；`cacheSplit: true` 时分开展示 |

**行过滤规则**（所有指标共用）：排除 `blank === true` 的空白会话；`includeSubSessions: false` 时排除 `origin === 'subagent'` 的子代理会话。带 `parentId` 的普通 fork 分支不算子会话。

**跨天近似语义**（用户已确认接受）：「今日 token」= 今天仍有活动的会话自创建以来的全部累计 provider 用量。客户端只持有每行的当前累计投影值，无法按事件时间戳把跨天会话切分到天。

**速度统计范围**（用户确认可配置）：`speedScope: 'all'` 聚合所有过滤后会话的累计增量；`'current'` 仅取当前选中会话。窗口固定 10s；无增量的采样点使速率自然衰减为 0。

## 方案（已选 A）

纯客户端计算 + 宿主注册配置命名空间。数据全部来自客户端现成事实源 `ctx.get('sessions').list`（`ObservableSnapshot<SessionListState>`），不建宿主 RPC、不扫日志。

被否决的备选：
- 方案 B（宿主扫 JSONL 日志折叠 + RPC 轮询）：需重写 token-meter 折叠语义，成本高。
- 方案 C（A + B 兜底双路径）：首版复杂度翻倍。

## §1 包结构与交付形态

```
dsh-plugin-mini-dashboard/
├── package.json            # "main": "./lib/index.js"；exports["./client"]；
│                           # dsh.bundle.patch = "./cordis.patch.yml"；
│                           # dsh.client = { platform: "web", inject: [...] }
├── cordis.patch.yml        # - insert: [{ id: ui-mini-dashboard, name: dsh-mini-dashboard }]
├── tsdown.config.ts        # 双入口：src/index.ts → lib/index.js（宿主）
│                           #           src/client/index.ts → lib/client.js（浏览器）
├── src/
│   ├── index.ts            # 宿主入口：installSettingsSection(ctx, 'mini-dashboard', …)
│   ├── config.ts           # schemastery schema（宿主/客户端共用唯一事实源）
│   ├── core/stats.ts       # 纯函数聚合层（零 React 依赖，node:test 直测）
│   ├── client/
│   │   ├── index.ts        # apply/inject：locale 注册 + slots.inject('sidebar.footer.action')
│   │   ├── Panel.tsx       # 仪表盘组件
│   │   ├── layouts/        # compact / grid / detail 三套布局组件
│   │   ├── SpeedMeter.ts   # 滚动窗口环形缓冲
│   │   └── GearPopover.tsx # 齿轮迷你浮层
│   └── locale/             # zh / en 词典（ctx.locale.register）
└── README.md
```

- 浏览器半区遵循官方外置插件约定：classic script + `window.__ModuleLoader__.load({id, factory})`，react 由模块表注入（external），产物内联其余依赖。
- 安装：`dsh plugin --profile web add <本仓库路径>`（pnpm 装入 profile，bundle 名追加进 `dsh.profile.bundles`），重启 web profile 生效。
- 参照物：`dsh-effort-slider`、`dsh-context`（同机已装的社区插件）。

## §2 数据流与计算

1. `ctx.get('sessions')` 判空；存在则 `ctx.effect(() => list.subscribe(...))` 订阅快照变化。
2. 每次快照到达：按过滤规则取行 → 重算四个静态指标（活跃数、今日数、今日三桶和）→ 把速度采样推入环形缓冲 → 输出聚合视图对象。
3. React 侧以 `refreshMs` 为节拍（cordis `timer.interval`，`inject: ['timer']`）重渲染；数据本身由推送驱动，间隔只影响渲染节流与速度采样平滑度。
4. 速度环形缓冲：`(t, inTotal, outTotal)` 序列；速率 =（最新 − 窗口最旧）/ Δt；样本来自相邻两次快照的 tokenUsage totals 差分，totals 单调不减（计费口径不受 compaction 影响）。

已知边界：会话列表若存在平台侧上限导致截断，今日汇总可能低估；实现时验证列表覆盖度（对照 `~/.dsh/sessions` 目录数），如有缺口再评估是否补宿主 RPC（超出首版范围）。

## §3 UI 与布局

- 注册目标：`slots.inject('sidebar.footer.action', () => slots.register({ name: 'sidebar.footer.action', id: 'mini-dashboard' }, Panel))`。该插槽为 list 型、root scope、owner props `{ wide }`，渲染于 foot 区「设置」按钮行上方（`footerActions` 先于 `settingsArea`）。
- 三种布局：
  - **compact 单行**：一行等宽小字指标流，超宽省略号截断。
  - **grid 卡片**（默认）：2 列迷你卡片，数值大字 + 标签小字；卡片随显隐开关自动重排。
  - **detail 详细列表**：每指标一行「标签 …… 数值」对齐列表。
- `wide === false`（56px rail）→ 面板整体不渲染。
- 七个独立显隐开关：active / todaySessions / speedIn / speedOut / todayIn / todayOut / todayCache；全部关闭时仅剩齿轮图标行。
- 齿轮按钮（面板右上角）→ 面板内迷你浮层（点击外部关闭）：布局、刷新间隔、速度范围、含子会话、缓存合并/分开、各指标快捷显隐；经 settingsScope `update` 写入同一命名空间，与内置设置页实时同步。
- 样式：`styles.insert(css)` + 主题 CSS 变量（跟随亮暗主题）；不改全局主题、不碰产品 DOM 选择器。

**齿轮不做的事**：内置设置对话框的打开状态无程序化入口（源码核实），故齿轮不跳转设置页，而是打开上述浮层。

## §4 配置命名空间 `mini-dashboard`

```ts
Config = z.object({
  enabled:            z.boolean().default(true),
  layout:             z.union(['compact', 'grid', 'detail']).default('grid'),
  refreshMs:          z.union([1000, 2000, 5000, 10000, 30000]).default(2000),
  speedScope:         z.union(['all', 'current']).default('current'),
  includeSubSessions: z.boolean().default(false),
  cacheSplit:         z.boolean().default(false),
  show: z.object({
    active:        z.boolean().default(true),
    todaySessions: z.boolean().default(true),
    speedIn:       z.boolean().default(true),
    speedOut:      z.boolean().default(true),
    todayIn:       z.boolean().default(true),
    todayOut:      z.boolean().default(true),
    todayCache:    z.boolean().default(true),
  }).default({}),
})
```

- 宿主：`installSettingsSection(ctx, 'mini-dashboard', Config, base, hooks)`（`@deepseek-ai/dsh-settings` + `@deepseek-ai/schemastery`）→ 自动出现在内置「设置」，持久化 `~/.dsh/settings.yaml`，`settings/updated` 热生效。
- 客户端：`ctx.get('settingsScope').bind(spec)` 得到绑定本插件 fiber 的 scope（getSnapshot / subscribe / update）；读值驱动渲染，浮层写值；变更经快照订阅流入 React。
- 动态插件无需持久配置的约束不适用：本插件是常驻树外包，走正式 settings 命名空间是官方路径。

## §5 错误处理与边界

| 场景 | 行为 |
|---|---|
| `sessions` 服务不存在 | 面板不注册（ctx.get 判空返回） |
| `settingsScope` / settings 不可用 | 全部走 schema 默认值，浮层隐藏写入口 |
| 行缺 `projectionValues.tokenUsage` | 该行按 0 计 |
| `running` / `updatedAt` 缺失 | 按 false / 不计入今日 |
| 远程非回环连接 | settings 走 memory 持久化（进程内生效），不报错 |
| 渲染异常 | cordis run 卡片诊断呈现；修复流程定义新 Package |

## §6 测试策略

1. 纯函数单测（node:test）：午夜边界今日判定；blank/subagent 过滤矩阵；四桶求和与 cacheSplit；滚动窗口速率（增量、空闲归零、窗口滑动）；speedScope 两模式。
2. schema 默认值解析测试。
3. jsdom smoke：三布局 × 显隐矩阵 DOM 断言；rail 模式渲染 null。
4. 真机验收：装入 profile → 重启 web → GUI 对照检查位置（设置上方）、布局切换、浮层即时生效且重启保留。

## 明确不做（YAGNI）

- 不做历史趋势图、按小时曲线、导出。
- 不做严格按天切分的日志扫描（近似语义已获接受）。
- 不做 TUI/其他 profile 适配（platform: web）。
- 不做多语言之外的皮肤定制。
