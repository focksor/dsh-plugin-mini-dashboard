import z from '@deepseek-ai/schemastery'

/** settings 命名空间：宿主注册与客户端 bind 共用的唯一标识。 */
export const NS = 'mini-dashboard'

/** 指标稳定 ID 与默认排列。 */
export type MetricId =
  | 'active'
  | 'todaySessions'
  | 'speedIn'
  | 'speedOut'
  | 'todayIn'
  | 'todayOut'
  | 'cacheRead'
  | 'cacheWrite'

export const METRIC_BASE_ORDER: MetricId[] = [
  'active',
  'todaySessions',
  'speedIn',
  'speedOut',
  'todayIn',
  'todayOut',
  'cacheRead',
  'cacheWrite',
]

const METRIC_UNION = z.union([
  'active',
  'todaySessions',
  'speedIn',
  'speedOut',
  'todayIn',
  'todayOut',
  'cacheRead',
  'cacheWrite',
])

/** 仪表盘完整配置（扁平字段；settings 写路径 set(field, value) 只接受顶层标量/整体数组）。 */
export interface MiniDashboardConfig {
  enabled: boolean
  layout: 'compact' | 'grid' | 'detail'
  refreshMs: 1000 | 2000 | 5000 | 10000 | 30000
  speedScope: 'all' | 'current'
  activeVisible: boolean
  todaySessionsVisible: boolean
  speedInVisible: boolean
  speedOutVisible: boolean
  todayInVisible: boolean
  todayOutVisible: boolean
  todayCacheReadVisible: boolean
  todayCacheWriteVisible: boolean
  /** 网格布局每行列数 */
  gridColumns: 1 | 2 | 3 | 4
  /** 拖拽释放后吸附到屏幕边缘 */
  snapToEdge: boolean
  /** 吸附判定阈值（px） */
  snapThreshold: number
  /** 背景层透明度（模糊/染色弱化程度，%），滑杆 0–40 */
  bgTransparency: number
  /** 前景内容透明度（指标与文字，%） */
  fgTransparency: number
  /** 输出速度统计是否包含模型思考过程产出（true=默认实时窗口；false=加长窗口平滑归并思考段） */
  speedIncludeReasoning: boolean
  /** 悬浮窗宽度；高度 -1 表示随内容自适应 */
  floatWidth: number
  floatHeight: number
  /** 悬浮窗位置；-1 表示自动放置（右下） */
  posX: number
  posY: number
  /** 指标显示顺序（整组覆盖写） */
  metricOrder: MetricId[]
}

export const CONFIG_DEFAULTS: MiniDashboardConfig = {
  enabled: true,
  layout: 'grid',
  refreshMs: 2000,
  speedScope: 'current',
  activeVisible: true,
  todaySessionsVisible: true,
  speedInVisible: true,
  speedOutVisible: true,
  todayInVisible: true,
  todayOutVisible: true,
  todayCacheReadVisible: true,
  todayCacheWriteVisible: true,
  gridColumns: 2,
  snapToEdge: true,
  snapThreshold: 24,
  bgTransparency: 15,
  fgTransparency: 0,
  speedIncludeReasoning: true,
  floatWidth: 240,
  floatHeight: -1,
  posX: -1,
  posY: -1,
  metricOrder: [...METRIC_BASE_ORDER],
}

/** 兼容历史遗留值：过滤未知指标、去重、补齐缺失项，保持完整有序。 */
export function normalizeConfig(cfg: MiniDashboardConfig): MiniDashboardConfig {
  const raw = Array.isArray(cfg.metricOrder) ? cfg.metricOrder : []
  const known = new Set<string>(METRIC_BASE_ORDER as readonly string[])
  const seen: MetricId[] = []
  for (const id of raw) {
    if (!known.has(id)) continue
    if (seen.includes(id as MetricId)) continue
    seen.push(id as MetricId)
  }
  for (const id of METRIC_BASE_ORDER) {
    if (!seen.includes(id)) seen.push(id)
  }
  return { ...cfg, metricOrder: seen }
}

export const Config = z.object({
  enabled: z.boolean().default(true),
  layout: z.union(['compact', 'grid', 'detail']).default('grid'),
  refreshMs: z.union([1000, 2000, 5000, 10000, 30000]).default(2000),
  speedScope: z.union(['all', 'current']).default('current'),
  activeVisible: z.boolean().default(true),
  todaySessionsVisible: z.boolean().default(true),
  speedInVisible: z.boolean().default(true),
  speedOutVisible: z.boolean().default(true),
  todayInVisible: z.boolean().default(true),
  todayOutVisible: z.boolean().default(true),
  todayCacheReadVisible: z.boolean().default(true),
  todayCacheWriteVisible: z.boolean().default(true),
  gridColumns: z.union([1, 2, 3, 4]).default(2),
  snapToEdge: z.boolean().default(true),
  snapThreshold: z.number().default(24),
  bgTransparency: z.number().default(15),
  fgTransparency: z.number().default(0),
  speedIncludeReasoning: z.boolean().default(true),
  floatWidth: z.number().default(240),
  floatHeight: z.number().default(-1),
  posX: z.number().default(-1),
  posY: z.number().default(-1),
  metricOrder: z.array(z.string()).default([...METRIC_BASE_ORDER]),
})
