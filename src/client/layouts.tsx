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

/** 紧凑单行：所有启用的指标内联一行，超出省略。 */
export function CompactLayout({ view, cfg, t }: LayoutProps): React.ReactElement {
  const parts: string[] = []
  if (cfg.activeVisible) parts.push(`${t('active')} ${view.activeCount}`)
  if (cfg.todaySessionsVisible) parts.push(`${t('todaySessions')} ${view.todayCount}`)
  if (cfg.speedInVisible) parts.push(`↑${formatRate(view.speedIn)}`)
  if (cfg.speedOutVisible) parts.push(`↓${formatRate(view.speedOut)}`)
  if (cfg.todayInVisible) parts.push(`↑${formatTokens(view.todayIn)}`)
  if (cfg.todayOutVisible) parts.push(`↓${formatTokens(view.todayOut)}`)
  const cache = cfg.cacheSplit
    ? `${formatTokens(view.todayCacheRead)}+${formatTokens(view.todayCacheWrite)}`
    : formatTokens(view.todayCacheRead + view.todayCacheWrite)
  if (cfg.todayCacheVisible) parts.push(`⛁${cache}`)
  return (
    <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
      {parts.join(' · ')}
    </div>
  )
}

/** 网格卡片：2 列迷你卡片，数值大字 + 标签小字，按显隐自动重排。 */
export function GridLayout({ view, cfg, t }: LayoutProps): React.ReactElement {
  const cells: Array<{ label: string; value: string }> = []
  if (cfg.activeVisible) cells.push({ label: t('active'), value: String(view.activeCount) })
  if (cfg.todaySessionsVisible) cells.push({ label: t('todaySessions'), value: String(view.todayCount) })
  if (cfg.speedInVisible) cells.push({ label: t('speedIn'), value: formatRate(view.speedIn) })
  if (cfg.speedOutVisible) cells.push({ label: t('speedOut'), value: formatRate(view.speedOut) })
  if (cfg.todayInVisible) cells.push({ label: t('todayIn'), value: formatTokens(view.todayIn) })
  if (cfg.todayOutVisible) cells.push({ label: t('todayOut'), value: formatTokens(view.todayOut) })
  if (cfg.todayCacheVisible) {
    if (cfg.cacheSplit) {
      cells.push(
        { label: t('cacheRead'), value: formatTokens(view.todayCacheRead) },
        { label: t('cacheWrite'), value: formatTokens(view.todayCacheWrite) },
      )
    } else {
      cells.push({
        label: t('cache'),
        value: formatTokens(view.todayCacheRead + view.todayCacheWrite),
      })
    }
  }
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
      {cells.map((cell) => (
        <div
          key={cell.label}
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
  const rows: Array<{ label: string; value: string }> = []
  if (cfg.activeVisible) rows.push({ label: t('active'), value: String(view.activeCount) })
  if (cfg.todaySessionsVisible) rows.push({ label: t('todaySessions'), value: String(view.todayCount) })
  if (cfg.speedInVisible) rows.push({ label: t('speedIn'), value: formatRate(view.speedIn) })
  if (cfg.speedOutVisible) rows.push({ label: t('speedOut'), value: formatRate(view.speedOut) })
  if (cfg.todayInVisible) rows.push({ label: t('todayIn'), value: formatTokens(view.todayIn) })
  if (cfg.todayOutVisible) rows.push({ label: t('todayOut'), value: formatTokens(view.todayOut) })
  if (cfg.todayCacheVisible && !cfg.cacheSplit) {
    rows.push({
      label: t('cache'),
      value: formatTokens(view.todayCacheRead + view.todayCacheWrite),
    })
  }
  if (cfg.todayCacheVisible && cfg.cacheSplit) {
    rows.push(
      { label: t('cacheRead'), value: formatTokens(view.todayCacheRead) },
      { label: t('cacheWrite'), value: formatTokens(view.todayCacheWrite) },
    )
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      {rows.map((row) => (
        <div key={row.label} style={rowStyle}>
          <span style={labelStyle}>{row.label}</span>
          <span style={{ flex: 1, borderBottom: '1px dotted color-mix(in srgb, currentColor 25%, transparent)' }} />
          <span style={valueStyle}>{row.value}</span>
        </div>
      ))}
    </div>
  )
}
