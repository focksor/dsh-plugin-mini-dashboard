# dsh-mini-dashboard

侧边栏「设置」按钮行上方的会话 / token 迷你仪表盘 DSH 插件。

![layout](https://img.shields.io/badge/platform-web-blue) ![dsh](https://img.shields.io/badge/dsh-%3E%3D0.1.1--rc-green)

## 功能

- **当前活跃会话数** — `running` 会话行计数
- **今日总会话数** — `updatedAt` 在本地今天、排除空白会话的行数
- **当前输入/输出速度** — 10s 滚动窗口对 provider 实报 token 累计做差分（tok/s），空闲自然归零；可配置统计「所有会话」或「仅当前会话」。思考/生成期间 provider usage 未到达，输出速度由当前会话流式字符增量按 DSH 固定密度（4 字符 ≈ 1 token）实时估算补足，两路取较大值展示
- **今日输入 / 输出 / 缓存** — 今日行的 `tokenUsage` 投影四桶求和；缓存默认读+写合并，可切换分开显示
- **指标趋势线** — 悬浮窗指标旁的独立 16px 条带 sparkline（不与文字重叠）：Grid 卡片中条带与数值同行、固定宽度右对齐并带渐变面积，Detail 行纯描边、位于行内容下方，Compact 不绘制、条带底边与数值文字底边对齐，曲线按窗口 min/max 双侧 12% 铺满条带高度，持平贴底；条带底部恒显基准线作为参照，窄卡下芯片可收缩避让数值。历史为纯客户端内存序列：原始点保 35 分钟全分辨率 + 5 分钟桶聚合回看 24 小时；页面刷新后从零积累。分辨率下限 = 刷新间隔。

## 安装

```bash
dsh plugin --profile web add <本仓库路径>
# 或手动：cd ~/.dsh/profiles/web && pnpm add <本仓库路径>，
# 并把 "dsh-mini-dashboard" 追加进 package.json 的 dsh.profile.bundles
```

重启 `dsh web` 生效。

## 配置

两处入口写同一份持久化配置（settings 命名空间 `mini-dashboard`，落盘 `~/.dsh/settings.yaml`，热生效）：

1. DSH 内置「设置」对话框中的 mini-dashboard 区块；
2. 面板右上角 ⚙ 浮层（快捷开关）。

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关 |
| `layout` | `grid` | `compact` 单行 / `grid` 卡片 / `detail` 列表 |
| `refreshMs` | `2000` | 重渲染与速度采样节拍（1/2/5/10/30s） |
| `speedScope` | `current` | 速度统计范围：`all` 所有会话 / `current` 当前会话 |
| `includeSubSessions` | `false` | 是否计入子代理会话 |
| `cacheSplit` | `false` | 缓存读写分开显示 |
| `activeVisible` … `todayCacheVisible` | `true` | 七个指标的独立显隐 |
| `metricTrends` | `["speedIn:5m","speedOut:5m"]` | 各指标趋势线 `"id:range"` 编码数组（范围 1m/5m/30m/1h/5h/1d），未列出即关闭；在 ⚙ 浮层或设置页「显示项」每行的下拉里调整 |

侧边栏收起为 56px rail 时面板自动隐藏；全部指标关闭时仅剩标题与 ⚙ 行。

## 语义说明

「今日 token」= 今天仍有活动的会话**自创建以来**的全部累计 provider 用量（客户端只持有行级累计投影值，跨天长会话不按天切分）。子代理判定取持久标记 `origin === 'subagent'`；fork 分支不算子会话。

## 开发

```bash
pnpm install
pnpm build   # esbuild 双入口 + 产物标记校验
pnpm test    # node:test 纯函数 + jsdom 组件冒烟
npx tsc --noEmit
```

## 验收清单

- [ ] 装入 profile 并重启后，「设置」行上方出现仪表盘
- [ ] ⚙ 浮层改布局 → 即时切换；改刷新间隔生效
- [ ] 设置对话框中修改同一字段 → 面板同步变化
- [ ] 重启 dsh web 后配置保留（~/.dsh/settings.yaml）
- [ ] 收起侧边栏面板消失，展开恢复
- [ ] 默认速度两指标的数值右侧出现 5min 趋势条带（Grid 卡片内同行右对齐）；在浮层里改范围/选关闭即时生效并落盘保留；条带底部恒显基准线，窄卡下芯片可收缩避让数值
- [ ] Detail 布局行内可见描边 sparkline；Compact 无趋势节点
