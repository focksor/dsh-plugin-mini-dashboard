import z from '@deepseek-ai/schemastery'

/** settings 命名空间：宿主注册与客户端 bind 共用的唯一标识。 */
export const NS = 'mini-dashboard'

/** 仪表盘完整配置（13 个扁平字段；settings 写路径 set(field, value) 只接受顶层标量）。 */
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
})
