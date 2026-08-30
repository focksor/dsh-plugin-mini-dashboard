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
  | 'gitBranch'
  | 'gitChanges'
  | 'gitStatus'

export const METRIC_BASE_ORDER: MetricId[] = [
  'active',
  'todaySessions',
  'speedIn',
  'speedOut',
  'todayIn',
  'todayOut',
  'cacheRead',
  'cacheWrite',
  'gitBranch',
  'gitChanges',
  'gitStatus',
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
  'gitBranch',
  'gitChanges',
  'gitStatus',
])

/** 趋势线时间范围档位（2026-08-27 收缩：仅速度类可用）。 */
export type TrendRange = '1m' | '3m' | '5m'

/** 各档位对应毫秒宽。 */
export const TREND_RANGE_MS: Record<TrendRange, number> = {
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
}

/** 允许配置趋势线的指标白名单（仅速度两类）。 */
export const TREND_METRIC_IDS: readonly MetricId[] = ['speedIn', 'speedOut']

/** 各指标趋势线默认值：速度类开 5 分钟，其余关闭（用户选定）。 */
export const TREND_DEFAULTS: readonly ['speedIn:5m', 'speedOut:5m'] = ['speedIn:5m', 'speedOut:5m']

/** 仪表盘完整配置（扁平字段；settings 写路径 set(field, value) 只接受顶层标量/整体数组）。 */
export interface MiniDashboardConfig {
  enabled: boolean
  layout: 'compact' | 'grid' | 'detail'
  refreshMs: 1000 | 2000 | 5000 | 10000 | 30000
  speedScope: 'all' | 'current'
  /** 速度单位后缀（speedIn/speedOut 共用）；空串回退 num/s */
  speedUnit: string
  activeVisible: boolean
  todaySessionsVisible: boolean
  speedInVisible: boolean
  speedOutVisible: boolean
  todayInVisible: boolean
  todayOutVisible: boolean
  todayCacheReadVisible: boolean
  todayCacheWriteVisible: boolean
  /** 当前会话 git 分支可见性 */
  gitBranchVisible: boolean
  /** 当前会话工作区变更可见性 */
  gitChangesVisible: boolean
  /** 分支+变更组合条目可见性 */
  gitStatusVisible: boolean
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
  /** 今日用量是否计入子代理会话（dailyUsage 槽位口径下生效；legacy 回退始终不含） */
  usageIncludeSubagents: boolean
  /** 悬浮窗宽度；高度 -1 表示随内容自适应 */
  floatWidth: number
  floatHeight: number
  /** 悬浮窗位置；-1 表示自动放置（右下） */
  posX: number
  posY: number
  /** 指标显示顺序（整组覆盖写） */
  metricOrder: MetricId[]
  /** 各指标趋势线 `"id:range"` 编码数组；未列出的指标为关闭 */
  metricTrends: string[]
}

export const CONFIG_DEFAULTS: MiniDashboardConfig = {
  enabled: true,
  layout: 'grid',
  refreshMs: 2000,
  speedScope: 'current',
  speedUnit: 't',
  activeVisible: true,
  todaySessionsVisible: true,
  speedInVisible: true,
  speedOutVisible: true,
  todayInVisible: true,
  todayOutVisible: true,
  todayCacheReadVisible: true,
  todayCacheWriteVisible: true,
  gitBranchVisible: true,
  gitChangesVisible: true,
  gitStatusVisible: true,
  gridColumns: 2,
  snapToEdge: true,
  snapThreshold: 24,
  bgTransparency: 15,
  fgTransparency: 0,
  speedIncludeReasoning: true,
  usageIncludeSubagents: true,
  floatWidth: 240,
  floatHeight: -1,
  posX: -1,
  posY: -1,
  metricOrder: [...METRIC_BASE_ORDER],
  metricTrends: [...TREND_DEFAULTS],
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
  const cleanTrends: string[] = []
  const seenTrend = new Set<string>()
  const rawTrends = Array.isArray(cfg.metricTrends) ? cfg.metricTrends : []
  for (const tok of rawTrends) {
    const parsed = parseTrendToken(tok)
    if (parsed === null || seenTrend.has(parsed.id)) continue
    seenTrend.add(parsed.id)
    cleanTrends.push(encodeTrendToken(parsed.id, parsed.range))
  }
  return { ...cfg, metricOrder: seen, metricTrends: cleanTrends }
}

/** 解析单个 `"id:range"` 趋势编码；非法输入一律返回 null。 */
export function parseTrendToken(token: unknown): { id: MetricId; range: TrendRange } | null {
  if (typeof token !== 'string') return null
  const cut = token.indexOf(':')
  if (cut <= 0 || token.indexOf(':', cut + 1) !== -1) return null
  const id = token.slice(0, cut)
  const range = token.slice(cut + 1)
  if (!(TREND_METRIC_IDS as readonly string[]).includes(id)) return null
  if (!Object.hasOwn(TREND_RANGE_MS, range)) return null
  return { id: id as MetricId, range: range as TrendRange }
}

export function encodeTrendToken(id: MetricId, range: TrendRange): string {
  return `${id}:${range}`
}

/** 整份配置的 指标→范围 映射；对缺失/脏数据防御式清洗（首个生效）。 */
export function trendMap(cfg: MiniDashboardConfig): ReadonlyMap<MetricId, TrendRange> {
  const out = new Map<MetricId, TrendRange>()
  const tokens = Array.isArray(cfg.metricTrends) ? cfg.metricTrends : []
  for (const tok of tokens) {
    const parsed = parseTrendToken(tok)
    if (parsed !== null && !out.has(parsed.id)) out.set(parsed.id, parsed.range)
  }
  return out
}

export const Config = z.object({
  enabled: z.boolean().default(true),
  layout: z.union(['compact', 'grid', 'detail']).default('grid'),
  refreshMs: z.union([1000, 2000, 5000, 10000, 30000]).default(2000),
  speedScope: z.union(['all', 'current']).default('current'),
  speedUnit: z.string().default('t'),
  activeVisible: z.boolean().default(true),
  todaySessionsVisible: z.boolean().default(true),
  speedInVisible: z.boolean().default(true),
  speedOutVisible: z.boolean().default(true),
  todayInVisible: z.boolean().default(true),
  todayOutVisible: z.boolean().default(true),
  todayCacheReadVisible: z.boolean().default(true),
  todayCacheWriteVisible: z.boolean().default(true),
  gitBranchVisible: z.boolean().default(true),
  gitChangesVisible: z.boolean().default(true),
  gitStatusVisible: z.boolean().default(true),
  gridColumns: z.union([1, 2, 3, 4]).default(2),
  snapToEdge: z.boolean().default(true),
  snapThreshold: z.number().default(24),
  bgTransparency: z.number().default(15),
  fgTransparency: z.number().default(0),
  speedIncludeReasoning: z.boolean().default(true),
  usageIncludeSubagents: z.boolean().default(true),
  floatWidth: z.number().default(240),
  floatHeight: z.number().default(-1),
  posX: z.number().default(-1),
  posY: z.number().default(-1),
  metricOrder: z.array(z.string()).default([...METRIC_BASE_ORDER]),
  metricTrends: z.array(z.string()).default([...TREND_DEFAULTS]),
})
