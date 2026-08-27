import type { MiniDashboardConfig } from '../config.ts'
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

const FLAG_PAIRS: Array<[string, keyof MiniDashboardConfig, keyof MiniDashboardConfig]> = [
  ['active', 'activeVisible', 'collapsedActiveVisible'],
  ['todaySessions', 'todaySessionsVisible', 'collapsedTodaySessionsVisible'],
  ['speedIn', 'speedInVisible', 'collapsedSpeedInVisible'],
  ['speedOut', 'speedOutVisible', 'collapsedSpeedOutVisible'],
  ['todayIn', 'todayInVisible', 'collapsedTodayInVisible'],
  ['todayOut', 'todayOutVisible', 'collapsedTodayOutVisible'],
]

function cellValues(view: DashView, key: string): Array<{ labelKey: string; value: string }> {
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

/** 按显隐开关（展开态或折叠态前缀）产出指标格。 */
export function metricCells(view: DashView, cfg: MiniDashboardConfig, t: LayoutProps['t'], collapsed: boolean): MetricCell[] {
  const cells: MetricCell[] = []
  const pushOne = (key: string, flagOn: boolean) => {
    if (!flagOn) return
    if (key === 'cache') {
      if (cfg.cacheSplit) {
        for (const item of cellValues(view, 'cache')) {
          cells.push({ key: item.labelKey, value: item.value, label: t(item.labelKey) })
        }
      } else {
        cells.push({
          key: 'cache',
          value: formatTokens(view.todayCacheRead + view.todayCacheWrite),
          label: t('cache'),
        })
      }
      return
    }
    for (const item of cellValues(view, key)) {
      cells.push({ key, value: item.value, label: t(item.labelKey) })
    }
  }
  for (const [key, expandedFlag, collapsedFlag] of FLAG_PAIRS) {
    pushOne(key, Boolean(cfg[collapsed ? collapsedFlag : expandedFlag]))
  }
  pushOne('cache', Boolean(cfg[collapsed ? 'collapsedCacheVisible' : 'todayCacheVisible']))
  return cells
}

/** 紧凑单行：所有启用的指标内联一行，超出省略。 */
export function CompactLayout({ view, cfg, t }: LayoutProps): React.ReactElement {
  const parts = metricCells(view, cfg, t, false).map((cell) => `${cell.label} ${cell.value}`)
  return (
    <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
      {parts.join(' · ')}
    </div>
  )
}

/** 网格卡片：2 列迷你卡片，数值大字 + 标签小字，按显隐自动重排。 */
export function GridLayout({ view, cfg, t }: LayoutProps): React.ReactElement {
  const cells = metricCells(view, cfg, t, false)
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
  const cells = metricCells(view, cfg, t, false)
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

/** 折叠 rail 单列狭长视图：竖排微缩指标，无标题无齿轮。 */
export function RailLayout({ view, cfg, t }: LayoutProps): React.ReactElement {
  const cells = metricCells(view, cfg, t, true)
  if (cells.length === 0) return <></>
  return (
    <div
      className="dsh-mdb-rail"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 4,
        minWidth: 36,
        maxWidth: 52,
        padding: '2px 0',
        fontSize: 9,
        color: 'inherit',
      }}
    >
      {cells.map((cell) => (
        <div key={cell.key} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', lineHeight: 1.2, maxWidth: '100%' }}>
          <span style={{ ...valueStyle, fontSize: 10 }}>{cell.value}</span>
          <span style={{ ...labelStyle, fontSize: 8, opacity: 0.45, overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 48 }}>
            {cell.label}
          </span>
        </div>
      ))}
    </div>
  )
}
