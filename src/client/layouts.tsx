import type { MiniDashboardConfig, MetricId } from '../config.ts'
import { formatRate, formatTokens } from '../core/format.ts'
import type { DashView } from '../core/stats.ts'

export interface LayoutProps {
  view: DashView
  cfg: MiniDashboardConfig
  t: (key: string) => string
}

const labelStyle: React.CSSProperties = {
  opacity: 0.55,
  fontSize: 10,
  whiteSpace: 'nowrap' as const,
}
const valueStyle: React.CSSProperties = {
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap' as const,
}
const rowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  minWidth: 0,
}

interface MetricCell {
  key: string
  value: string
  label: string
}

function cellValues(view: DashView, key: MetricId): Array<{ labelKey: string; value: string }> {
  switch (key) {
    case 'active': return [{ labelKey: 'active', value: String(view.activeCount) }]
    case 'todaySessions': return [{ labelKey: 'todaySessions', value: String(view.todayCount) }]
    case 'speedIn': return [{ labelKey: 'speedIn', value: formatRate(view.speedIn) }]
    case 'speedOut': return [{ labelKey: 'speedOut', value: formatRate(view.speedOut) }]
    case 'todayIn': return [{ labelKey: 'todayIn', value: formatTokens(view.todayIn) }]
    case 'todayOut': return [{ labelKey: 'todayOut', value: formatTokens(view.todayOut) }]
    case 'cache':
      return [
        { labelKey: 'cacheRead', value: formatTokens(view.todayCacheRead) },
        { labelKey: 'cacheWrite', value: formatTokens(view.todayCacheWrite) },
      ]
    default: return []
  }
}

const VIS_FLAG: Record<MetricId, keyof MiniDashboardConfig> = {
  active: 'activeVisible',
  todaySessions: 'todaySessionsVisible',
  speedIn: 'speedInVisible',
  speedOut: 'speedOutVisible',
  todayIn: 'todayInVisible',
  todayOut: 'todayOutVisible',
  cache: 'todayCacheVisible',
}

/** 按配置顺序与显隐开关产出指标格；cache 在 cacheSplit 时拆为两格。 */
export function metricCells(view: DashView, cfg: MiniDashboardConfig, t: LayoutProps['t']): MetricCell[] {
  const cells: MetricCell[] = []
  for (const key of cfg.metricOrder ?? []) {
    if (!cfg[VIS_FLAG[key]]) continue
    if (key === 'cache' && cfg.cacheSplit) {
      for (const item of cellValues(view, 'cache')) {
        cells.push({ key: item.labelKey, value: item.value, label: t(item.labelKey) })
      }
      continue
    }
    const labelKey = key === 'cache' && !cfg.cacheSplit ? 'cache' : key
    for (const item of cellValues(view, key)) {
      cells.push({ key, value: item.value, label: t(labelKey) })
      break
    }
  }
  return cells
}

/** 紧凑单行。 */
export function CompactLayout({ view, cfg, t }: LayoutProps): React.ReactElement {
  const parts = metricCells(view, cfg, t).map((c) => `${c.label} ${c.value}`)
  return (
    <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
      {parts.join(' · ')}
    </div>
  )
}

/** 网格卡片：列数可配置，格子按 metricOrder 排列。 */
export function GridLayout({ view, cfg, t }: LayoutProps): React.ReactElement {
  const cells = metricCells(view, cfg, t)
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cfg.gridColumns}, minmax(0, 1fr))`, gap: 4 }}>
      {cells.map((cell) => (
        <div
          key={cell.key}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 1,
            padding: '4px 6px',
            borderRadius: 6,
            background: 'color-mix(in srgb, currentColor 6%, transparent)',
            minWidth: 0,
          }}
        >
          <span style={valueStyle}>{cell.value}</span>
          <span style={{ ...labelStyle, overflow: 'hidden', textOverflow: 'ellipsis' }}>{cell.label}</span>
        </div>
      ))}
    </div>
  )
}

/** 详细列表：每指标一行「标签 …… 数值」。 */
export function DetailLayout({ view, cfg, t }: LayoutProps): React.ReactElement {
  const cells = metricCells(view, cfg, t)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      {cells.map((cell) => (
        <div key={cell.key} style={rowStyle}>
          <span style={labelStyle}>{cell.label}</span>
          <span style={{ flex: 1, borderBottom: '1px dotted color-mix(in srgb, currentColor 25%, transparent)' }} />
          <span style={valueStyle}>{cell.value}</span>
        </div>
      ))}
    </div>
  )
}
