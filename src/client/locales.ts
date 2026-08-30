/**
 * mini-dashboard 客户端词表：注册进宿主 locale 服务（@deepseek-ai/dsh-client-locale
 * 的 LocaleRuntime）的 `mini-dashboard` 命名空间。
 *
 * 约定与宿主一致：
 * - **zh 是 key 集的唯一真源**，en 必须与 zh 键集完全一致（test/locales.test.mjs 守护）；
 *   缺 key 时宿主查找链（ns → common → en → 原样 key）会兜到 en 再兜到 key 原文，
 *   英文界面就会显示 `gridColumns` 这类原始键名。
 * - 值支持宿主 `{param}` 插值（本词表暂未用到，留作契约说明）。
 * - 动态键：指标 ID（`active`/`speedIn`…，layouts 按 metricOrder 逐个 `t(id)`）
 *   与布局/范围选项标签都直接复用本词表键名，改键名必须连动配置与测试。
 */

/** zh 词典：key 集真源。新增文案先加 zh，再同步 en。 */
export const zh = {
  // 指标标签（metricOrder 动态引用，键名 = MetricId）
  active: '活跃会话',
  todaySessions: '今日会话',
  speedIn: '输入速度',
  speedOut: '输出速度',
  todayIn: '输入',
  todayOut: '输出',
  cacheRead: '缓存读',
  cacheWrite: '缓存写',
  gitBranch: '分支',
  gitChanges: '变更',
  gitStatus: 'git 状态',
  // ⚙ 配置表单（GearPopover 弹层与设置页共享）
  gridColumns: '每行显示数',
  snapToEdge: '吸附屏幕边缘',
  snapThreshold: '吸附阈值(px)',
  secBase: '基础',
  secBehavior: '布局与节奏',
  secLook: '外观',
  secShow: '显示项',
  layout: '布局',
  refresh: '刷新间隔',
  speedScope: '速度统计',
  allSessions: '所有会话',
  currentSession: '当前会话',
  cacheSplit: '缓存读写分开',
  show: '显示',
  compact: '单行',
  grid: '卡片',
  detail: '列表',
  configHint: '面板浮层与 设置 → 仪表盘 共享同一份配置',
  configUnavailable: '配置服务不可用，当前为只读默认值',
  master: '启用面板',
  navLabel: 'mini dashboard',
  bgTransparency: '背景透明度',
  fgTransparency: '前景内容透明度',
  speedIncludeThinking: '输出速度包含思考过程',
  speedUnit: '速度单位',
  usageIncludeSubagents: '今日用量计入子代理',
  disabledHint: '面板已停用：勾选「启用面板」恢复',
  writeFailed: '写入失败',
  // 趋势线范围档位（fields.tsx 的 TREND_OPTIONS 以 key: 'trendOff'/'trend1m'… 经 t(opt.key) 引用）
  trendOff: '关闭',
  trend1m: '1分',
  trend3m: '3分',
  trend5m: '5分',
  trendLabel: '趋势线',
}

/** en 词典：与 zh 键集完全一致（缺 key 会在英文界面露出原始键名）。 */
export const en = {
  // Metric labels (referenced dynamically via metricOrder; key = MetricId)
  active: 'Active sessions',
  todaySessions: 'Today',
  speedIn: 'In/s',
  speedOut: 'Out/s',
  todayIn: 'In',
  todayOut: 'Out',
  cacheRead: 'Cache read',
  cacheWrite: 'Cache write',
  gitBranch: 'Branch',
  gitChanges: 'Changes',
  gitStatus: 'Git status',
  // ⚙ Config form (shared by the ⚙ popover and the settings page)
  gridColumns: 'Columns per row',
  snapToEdge: 'Snap to screen edge',
  snapThreshold: 'Snap threshold (px)',
  secBase: 'General',
  secBehavior: 'Layout & cadence',
  secLook: 'Appearance',
  secShow: 'Visible metrics',
  layout: 'Layout',
  refresh: 'Refresh interval',
  speedScope: 'Speed scope',
  allSessions: 'All sessions',
  currentSession: 'Current session',
  cacheSplit: 'Split cache read/write',
  show: 'Show',
  compact: 'Compact',
  grid: 'Grid',
  detail: 'List',
  configHint: 'Float panel and Settings → Dashboard share one config',
  configUnavailable: 'Settings unavailable; read-only defaults in effect',
  master: 'Enable panel',
  navLabel: 'mini dashboard',
  bgTransparency: 'Bg transparency',
  fgTransparency: 'Fg content transparency',
  speedIncludeThinking: 'Output speed includes reasoning',
  speedUnit: 'Speed unit',
  usageIncludeSubagents: 'Today usage includes subagents',
  disabledHint: 'Panel disabled: tick Enable to restore',
  writeFailed: 'Write failed',
  // Trendline range options (fields.tsx TREND_OPTIONS reference them via t(opt.key))
  trendOff: 'Off',
  trend1m: '1m',
  trend3m: '3m',
  trend5m: '5m',
  trendLabel: 'Trendline',
}

/** 宿主 locale.register 接受的 ns×locale 词表形状。 */
export const DICT = { zh, en }
