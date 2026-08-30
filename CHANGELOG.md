# 更新日志

本项目所有显著变更都将记录在本文件中。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本 2.0.0](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.3.0] - 2026-08-30

### 新增

- 三个 git 指标：「分支」（当前会话工作目录所在分支，detached HEAD 显示 `HEAD`）、「变更」（相对 HEAD 的变更文件数与 +/− 行数，含未跟踪文件；未跟踪文件计入文件数但不计行数）、「git 状态」（前两者组合显示，如 `main · 3 · +42 -7`，干净时只显示分支名，不可用时显示 —）。
- 宿主半区经 `webServer.register` 挂载 `/mini-dashboard/events` SSE 端点推送 git 状态：只接受会话 id（cwd 一律由宿主解析，未知 id 返回 404）、按 cwd 复用轮询器（引用计数，最后一个订阅者离开即销毁）、结果变化才推帧；git / 端点不可用时显示 —。
- 新指标默认可见，可在 ⚙ 显示项中单独关闭或拖拽排序；三项全部隐藏（或面板停用）时关闭连接、零请求，趋势线仍为速度指标专属。

## [0.2.1] - 2026-08-30

### 修复

- 今日 token 总量未完整覆盖当日全部会话：投影缓存只保存插件注册后写下的行，插件安装 / 宿主重启前转冷的会话在 session.list 的零 I/O 供数路径上没有 dailyUsage，今日口径对它们静默计 0（实测某环境真值 15.3M 输入只显示 1.97M，覆盖率约 13%）。修复分两半：
  - 宿主半区：注册投影单元后按保留窗（72h）筛选持久化会话，沿宿主既定 cold-read 阶梯（`sessionProjectionCache.coldSnapshot`：缓存行 + 持久化尾读 + restore + fail-soft 写回）把冷会话的 dailyUsage 折算到日志末端并写回缓存；逐会话失败不中断，缺缓存服务的组合静默跳过。
  - 客户端半区：面板检测「投影 seam 在但仍有行缺 dailyUsage」时，以 5s × 30 次为限触发 `sessions.refresh()` 全量重拉，把逐步写回的缓存行收进快照；全部就位、无投影 seam 或无 refresh 方法时零开销自清。

## [0.2.0] - 2026-08-28

### 变更

- 速度指标单位改为可配置：`num/s` → `num+unit/s`；新配置 `speedUnit` 默认 `t`，置空回退 `num/s`（单位文本原样保留，含空格）；⚙ 弹层与设置页新增「速度单位」输入行。

## [0.1.1] - 2026-08-28

### 变更

- 发布 workflow 适配 npm Trusted Publishing（OIDC）：发布改由 npm CLI ≥ 11.5.1 自动完成 OIDC 认证，无需 `NPM_TOKEN`；Node 22 → 24，release 构建禁用包管理器缓存；新增 npm 版本与 `repository.url` 前置校验；公开包 provenance 自动生成。

## [0.1.0] - 2026-08-28

首个发布版本：DSH web 侧边栏「设置」行上方的会话 / token 迷你仪表盘。

### 新增

- **迷你仪表盘**：渲染在侧边栏「设置」行上方，提供单行 / 卡片网格 / 列表三种布局。
- **指标体系**：
  - 活跃会话、今日会话——口径与侧边栏状态灯一致，空白、归档、子代理来源的行不计；
  - 输入 / 输出 token——当日真实总量，provider 用量按 30 分钟槽位折算再按本地自然日求和；
  - 缓存读 / 缓存写——当日缓存用量，两个可独立开关的指标；
  - 输入 / 输出速度——对 provider 实报累计 token 的滚动窗口差分，空闲归零；流式输出期间按 ≈ 4 字符 1 token 实时估算，两路取较大值。
- **速度趋势线**：卡片布局为卡片右缘渐变面积曲线，列表布局为行下方细描边曲线；按指标选择 关闭 / 1分 / 3分 / 5分，历史存内存约 6 分钟，刷新间隔决定细节上限。
- **悬浮窗**：经由 shell.overlay 右缘 Tab 呼出，portal 至 body、始终位于宿主对话框与下拉之上；标题栏拖动，下缘 / 右缘 / 角部三向拉伸，高度随内容或比例填充；首次出现于右下角，位置与尺寸跨重启记忆（多窗口共享并以最后操作为准）；边缘吸附（阈值可调）；侧边栏收窄时自动隐藏。
- **外观配置**：前景 / 背景双层透明度滑杆（0–100%，反向即时预览），深浅色自动跟随。
- **配置双入口**：DSH 设置对话框的「mini dashboard」区块与面板 ⚙ 弹层共享同一份配置（ConfigForm），所有修改即时生效，持久化到 `~/.dsh/settings.yaml`（命名空间 `mini-dashboard`）。
- **显示项管理**：各指标独立显隐、拖动排序，卡片布局每行显示数（1–4）可调。
- **总开关**：关闭时入口置灰 chip 并保留恢复提示，配置仍可访问。
- **每日用量投影**（dailyUsage）与客户端中英双语，跟随 DSH 语言设置即时切换。
- **CI**：GitHub Actions 验证 workflow（install → typecheck → build → test）与发布 workflow（tag 触发 npm publish + GitHub Release）。

### 变更

- 趋势线收敛为速度双指标专属：档位固定为 off / 1m / 3m / 5m，TrendBuffer 收敛为速度双通道单层缓冲，移除 24h 聚合层。
- 卡片布局趋势条带改为右缘通栏轨道，零线锚定卡片内容底；趋势芯片先于数值收缩让位。
- 悬浮窗与设置页共享 ConfigForm，字段结构以设置页为准。
- 总开关关闭不再杀死面板入口，改为置灰 + 恢复提示。
- README 双语化（README.md / README.zh.md）。

### 修复

- token 三桶仅对今日行求和，避免跨日重复累计。
- 趋势采样首拍零样本不再入库；配置写失败显性提示。
- 含零窗口趋势曲线零值锚定条带底边，消除零点悬浮；持平序列贴底。
- 高度拉伸后指标内容组在容器内垂直居中。
- 齿轮弹层锚定不裁剪，齿轮点击不再劫持拖动，拉伸手柄置顶。

[Unreleased]: https://github.com/focksor/dsh-plugin-mini-dashboard/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/focksor/dsh-plugin-mini-dashboard/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/focksor/dsh-plugin-mini-dashboard/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/focksor/dsh-plugin-mini-dashboard/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/focksor/dsh-plugin-mini-dashboard/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/focksor/dsh-plugin-mini-dashboard/releases/tag/v0.1.0
