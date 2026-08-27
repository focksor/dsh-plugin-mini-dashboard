import z from '@deepseek-ai/schemastery'

/** settings 命名空间：宿主注册与客户端 bind 共用的唯一标识。 */
export const NS = 'mini-dashboard'

/** 仪表盘完整配置（扁平字段；settings 写路径 set(field, value) 只接受顶层标量）。 */
export interface MiniDashboardConfig {
  enabled: boolean
  layout: 'compact' | 'grid' | 'detail'
  refreshMs: 1000 | 2000 | 5000 | 10000 | 30000
  speedScope: 'all' | 'current'
  includeSubSessions: boolean
  cacheSplit: boolean
  activeVisible: boolean
  todaySessionsVisible: boolean
  speedInVisible: boolean
  speedOutVisible: boolean
  todayInVisible: boolean
  todayOutVisible: boolean
  todayCacheVisible: boolean
  /** 折叠为 56px rail 时显示单列狭长迷你视图 */
  collapsedEnabled: boolean
  collapsedActiveVisible: boolean
  collapsedTodaySessionsVisible: boolean
  collapsedSpeedInVisible: boolean
  collapsedSpeedOutVisible: boolean
  collapsedTodayInVisible: boolean
  collapsedTodayOutVisible: boolean
  collapsedCacheVisible: boolean
  /** 网格布局每行列数 */
  gridColumns: 1 | 2 | 3 | 4
  /** 悬浮窗不透明度百分比（60–100） */
  floatOpacity: number
  /** 悬浮窗位置；-1 表示自动放置（右下） */
  posX: number
  posY: number
}

export const CONFIG_DEFAULTS: MiniDashboardConfig = {
  enabled: true,
  layout: 'grid',
  refreshMs: 2000,
  speedScope: 'current',
  includeSubSessions: false,
  cacheSplit: false,
  activeVisible: true,
  todaySessionsVisible: true,
  speedInVisible: true,
  speedOutVisible: true,
  todayInVisible: true,
  todayOutVisible: true,
  todayCacheVisible: true,
  collapsedEnabled: false,
  collapsedActiveVisible: true,
  collapsedTodaySessionsVisible: true,
  collapsedSpeedInVisible: false,
  collapsedSpeedOutVisible: false,
  collapsedTodayInVisible: false,
  collapsedTodayOutVisible: false,
  collapsedCacheVisible: false,
  gridColumns: 2,
  floatOpacity: 100,
  posX: -1,
  posY: -1,
}

export const Config = z.object({
  enabled: z.boolean().default(true),
  layout: z.union(['compact', 'grid', 'detail']).default('grid'),
  refreshMs: z.union([1000, 2000, 5000, 10000, 30000]).default(2000),
  speedScope: z.union(['all', 'current']).default('current'),
  includeSubSessions: z.boolean().default(false),
  cacheSplit: z.boolean().default(false),
  activeVisible: z.boolean().default(true),
  todaySessionsVisible: z.boolean().default(true),
  speedInVisible: z.boolean().default(true),
  speedOutVisible: z.boolean().default(true),
  todayInVisible: z.boolean().default(true),
  todayOutVisible: z.boolean().default(true),
  todayCacheVisible: z.boolean().default(true),
  collapsedEnabled: z.boolean().default(false),
  collapsedActiveVisible: z.boolean().default(true),
  collapsedTodaySessionsVisible: z.boolean().default(true),
  collapsedSpeedInVisible: z.boolean().default(false),
  collapsedSpeedOutVisible: z.boolean().default(false),
  collapsedTodayInVisible: z.boolean().default(false),
  collapsedTodayOutVisible: z.boolean().default(false),
  collapsedCacheVisible: z.boolean().default(false),
  gridColumns: z.union([1, 2, 3, 4]).default(2),
  floatOpacity: z.number().default(100),
  posX: z.number().default(-1),
  posY: z.number().default(-1),
})
