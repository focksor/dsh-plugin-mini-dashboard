# git 分支/变更指标 设计文档

日期：2026-08-30
状态：已与用户确认（SSE 推送通道；变更口径含未跟踪文件；追加 git 状态组合指标）

## 目标

为迷你仪表盘新增三个与「当前会话 git 仓库」相关的指标：

| 指标 | MetricId | 值（干净 / 有变更 / 不可用） |
|---|---|---|
| 分支 | `gitBranch` | `main` / `main` / `—` |
| 变更 | `gitChanges` | `0` / `3 · +42 -7` / `—` |
| git 状态（组合） | `gitStatus` | `main` / `main · 3 · +42 -7` / `—` |

统计对象固定为**当前会话 cwd 所在仓库**（单仓库，子模块不递归）。

## 已确认的口径与通道决策

- **通道：SSE 推送**。宿主半区用 `ctx.webServer.register({ kind: 'exact', path: '/mini-dashboard/events' })` 挂载 SSE 端点（与内置 client-hmr 的 `/plugins/events` 同机制）；客户端按当前会话开流，宿主轮询 git、值有变化才推帧。被否决：HTTP 单次拉取（用户首选推送）、复用 settings 命名空间（持续写 settings.yaml，语义滥用）。
- **变更口径：含未跟踪文件**。文件数 = `git status --porcelain=v1` 全部改动行（含 `??` 未跟踪、暂存、未暂存、冲突；v1 下 rename 一行计 1）；`+/−` 行数 = `git diff HEAD --numstat` 合计（暂存+未暂存合并、未跟踪不计行数、二进制 `-` 计 0）。
- 三项默认全部可见；重复展示由用户在 ⚙ 显示项里自行取舍。

## 架构

```
浏览器半区                                宿主半区（Node）
useDashboardView (OverlayRoot)            GET /mini-dashboard/events?session=<id>&interval=<ms>
  └─ GitStatusStore ──EventSource───────▶ webServer.register（exact 路由）
       getSnapshot/subscribe (uSES)        ├─ 校验 session id → 解析 cwd：
       会话切换 / 显隐 → 重连 / 关闭         │    live: ctx.sessions.get(id).header.cwd
                                           │    冷会话: sessionPersistence.list()（3s TTL 缓存）
                                           ├─ 按 cwd 复用轮询器（引用计数；execFile git，无 shell）
                                           └─ 与上次结果不同才推帧；初始帧立即推；20s 心跳注释
```

- SSE 帧形状：`{ type: 'git', repo: boolean, branch: string | null, files: number, additions: number, deletions: number }`
- `interval` 查询参数夹取 1s–30s，客户端传面板「刷新间隔」；同 cwd 多窗口共享一个轮询器（间隔取首个订阅者的请求值，文档注明）
- 宿主无持久状态：轮询器随连接引用计数生灭，插件卸载（fiber 释放）即整体释放（路由 disposer + clearInterval + 关闭全部 SSE 连接）

## git 解析规则（src/core/git.ts 纯函数）

`git --no-optional-locks -C <cwd> status --porcelain=v1 --branch`：

- `## ` 头行 → 分支：
  - `## main` → `main`
  - `## main...origin/main [ahead 1, behind 2]` → `main`（从 `...` 起截断）
  - `## HEAD (no branch)` → `HEAD`
  - `## No commits yet on main` → `main`
  - 无头行（极端异常）→ `branch: null`
- 其余非空行 → 文件数逐行 +1
- 输出含 CRLF 时按 `\r?\n` 切分

`git --no-optional-locks -C <cwd> diff HEAD --numstat`：

- 每行 `ins\tdel\tpath`；`-`（二进制）计 0；空输出 → 0/0
- 空仓库（无 HEAD）该命令失败 → additions/deletions 按 0，文件数仍有效

## 模块划分

| 文件 | 职责 |
|---|---|
| `src/core/git.ts`（新） | 纯函数：porcelain 头解析、numstat 解析、聚合成 `GitStatusView`；零 Node 依赖，node:test 直测 |
| `src/host/git-events.ts`（新） | SSE 端点：`WebServerFace`/`SessionsFace`/`PersistenceFace`/`GitRunner` 注入面、session→cwd 解析、按 cwd 轮询器注册表（引用计数）、帧差分、连接生命周期、fail-soft |
| `src/index.ts` | 接线：`inject(['webServer'], …)` 挂端点；sessions/persistence 沿用嵌套 inject 模式；服务缺失静默降级 |
| `src/client/gitStatus.ts`（新） | `GitStatusStore`：EventSource 生命周期（工厂可注入供测试）、会话切换重连、显隐/停用时关闭、错误 → `unavailable`（EventSource 自动重连兜底） |
| `src/client/index.tsx` | `resolveServices` 装配 git store（无需从 ctx 取新服务；URL 自建） |
| `src/client/OverlayRoot.tsx` | `useDashboardView`：uSES 订阅 git 快照并入 `DashView`（新增可选字段 `gitBranch`/`gitChanges`，`buildView` 本体不动）；effect 驱动 `setTarget(当前会话, 任一 git 指标可见 && enabled, refreshMs)` |
| `src/client/layouts.tsx` | `cellValues` 三个新 case；`VIS_FLAG` 补项 |
| `src/client/fields.tsx` | `VIS_FLAG` 补项（⚙ 显示项自动出现新指标） |
| `src/config.ts` | `MetricId`/`METRIC_BASE_ORDER`/`METRIC_UNION` 尾部追加 `gitBranch`、`gitChanges`、`gitStatus`；`gitBranchVisible`/`gitChangesVisible`/`gitStatusVisible` 默认 `true`；不进 `TREND_METRIC_IDS` |
| `src/client/locales.ts` | zh：`分支` / `变更` / `git 状态`；en：`Branch` / `Changes` / `Git status` |

git 执行器：`execFile('git', args, { timeout: 4000, maxBuffer: 8MB, windowsHide: true })`，固定参数、无 shell；`GitRunner` 接口注入便于测试与替换。

老用户升级：`normalizeConfig` 把三个新 id 自动追加到 `metricOrder` 尾部；⚙ 显示项列表与设置页由 `METRIC_BASE_ORDER` 驱动自动出现，无迁移。

## 错误处理与降级（全链路 fail-soft）

| 场景 | 行为 |
|---|---|
| 组合无 `webServer` / 宿主半区未升级 | EventSource 连不上 → `unavailable`，三指标显示 `—` |
| git 未安装 / cwd 非 git 仓库 | 推 `{repo:false}` 帧 → 显示 `—`；轮询继续（中途 git init 自动亮起） |
| session id 未知 / 会话无 cwd | HTTP 404，客户端标记 unavailable |
| git 执行超时/报错 | 该拍视为无变化不推帧；连续失败推 `{repo:false}` |
| 面板停用 / 三个指标全隐藏 | 客户端关闭 EventSource，零请求 |
| SSE 断线 | EventSource 自动重连；重连成功收到初始帧即恢复 |

## 安全姿态

- 端点只接受会话 id，绝不从 wire 收路径；cwd 一律由宿主解析，未知 id 一律 404（UUID 不可枚举）
- 不发 CORS 头（跨源响应不可读）；沿用 web 表面「回环默认、无鉴权」的整体姿态，README 注明
- git 调用固定参数、无 shell、超时熔断

## 测试策略

1. `test/git.test.mjs`：porcelain 头矩阵（正常/带 tracking/detached/空仓库/无头行/CRLF）、numstat（二进制 `-`、空输出）、聚合
2. `test/git-events.test.mjs`：假 webServer/res + 假 GitRunner —— 404 语义、初始帧、变更推/无变化不推、引用计数起停、interval 夹取
3. `test/git-status.test.mjs`：假 EventSource 工厂 —— 连接/重连/会话切换/显隐关闭/帧校验
4. 既有测试补齐：config 归一化（新 id 补齐尾部）、layouts 渲染 smoke、locales 键集自动守护
5. 真机验收：构建 → profile 重启 → 当前会话显示真实分支与变更；切会话、隐藏指标、非 git 目录各验一遍

## 明确不做（YAGNI）

- 不做 ahead/behind 与 stash 展示（tracking 信息一律剥离）
- 不做 git 可执行路径配置（用 PATH 里的 git）
- 不做多仓库聚合 / 子模块递归
- 不做 SSE 以外的拉取兼容端点
- 不做 LAN 鉴权强化（沿用 web 表面整体姿态）
