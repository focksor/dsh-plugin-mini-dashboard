import { useId } from 'react'
import type { MiniDashboardConfig, MetricId } from '../config.ts'
import { TREND_RANGE_MS, trendMap } from '../config.ts'
import { formatRate, formatTokens } from '../core/format.ts'
import type { DashView } from '../core/stats.ts'
import { sparkPaths, type TrendBuffer } from '../core/trend.ts'

export interface LayoutProps {
  view: DashView
  cfg: MiniDashboardConfig
  t: (key: string) => string
  /** 趋势序列缓冲；compact 布局不消费。跨 bundle 按结构使用，禁止 instanceof。 */
  buf?: TrendBuffer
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
    case 'cacheRead': return [{ labelKey: 'cacheRead', value: formatTokens(view.todayCacheRead) }]
    case 'cacheWrite': return [{ labelKey: 'cacheWrite', value: formatTokens(view.todayCacheWrite) }]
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
  cacheRead: 'todayCacheReadVisible',
  cacheWrite: 'todayCacheWriteVisible',
}

/** 按配置顺序与显隐开关产出指标格。 */
export function metricCells(view: DashView, cfg: MiniDashboardConfig, t: LayoutProps['t']): MetricCell[] {
  const cells: MetricCell[] = []
  for (const key of cfg.metricOrder ?? []) {
    if (!cfg[VIS_FLAG[key]]) continue
    for (const item of cellValues(view, key)) {
      cells.push({ key, value: item.value, label: t(item.labelKey) })
    }
  }
  return cells
}

/** 与 core/trend.ts 的 viewSample 固定顺序一致。 */
function INDEX_OF_TREND(id: MetricId): number {
  switch (id) {
    case 'active': return 0
    case 'todaySessions': return 1
    case 'speedIn': return 2
    case 'speedOut': return 3
    case 'todayIn': return 4
    case 'todayOut': return 5
    case 'cacheRead': return 6
    case 'cacheWrite': return 7
  }
}

export const TREND_STRIP_PX = 16

/** Grid 同行情内的条带固定独立宽度（右对齐芯片形态）。 */
export const TREND_CHIP_W_PX = 56

/** 单指标趋势条带：独占一块固定高度区域，绝不与指标文字重叠；
 * 无配置或窗口内不足 2 点渲染 null（条带同时不占空间）。
 * Grid 卡片内经 style 覆盖为与数值同行、固定宽度右对齐的芯片形态。 */
export function TrendSpark({ cfg, buf, metricKey, area, style }: {
  cfg: MiniDashboardConfig
  buf?: TrendBuffer
  metricKey: MetricId
  area: boolean
  /** 调用方可覆盖条带几何（Grid 同行情内为固定宽度芯片形态）。 */
  style?: React.CSSProperties
}): React.ReactElement | null {
  // useId 必须先于任何早退调用，保证钩子顺序稳定
  const gid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const range = trendMap(cfg).get(metricKey)
  if (range === undefined || buf === undefined) return null
  const now = Date.now()
  const rangeMs = TREND_RANGE_MS[range]
  const paths = sparkPaths(buf.series(INDEX_OF_TREND(metricKey), rangeMs, now), rangeMs, now)
  if (paths.line === '') return null
  return (
    <div
      aria-hidden
      className="dsh-mdb-trend"
      style={{
        position: 'relative',
        height: TREND_STRIP_PX,
        width: '100%',
        marginTop: 2,
        overflow: 'hidden',
        pointerEvents: 'none',
        ...(style ?? {}),
      }}
    >
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
      >
        {area ? (
          <>
            <defs>
              <linearGradient id={`dsh-mdb-tg-${gid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="color-mix(in srgb, currentColor 14%, transparent)" />
                <stop offset="1" stopColor="transparent" />
              </linearGradient>
            </defs>
            <path d={paths.area} fill={`url(#dsh-mdb-tg-${gid})`} stroke="none" />
          </>
        ) : null}
        <path
          d={paths.line}
          fill="none"
          stroke="color-mix(in srgb, currentColor 45%, transparent)"
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  )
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

/** 网格卡片：列数可配置，格子按 metricOrder 排列；第一行为横向 flex「数值 + 右对齐定宽趋势条带」，标签保持第二行（用户二次修正：条带不再独占一行）。 */
export function GridLayout({ view, cfg, t, buf }: LayoutProps): React.ReactElement {
  const cells = metricCells(view, cfg, t)
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cfg.gridColumns}, minmax(0, 1fr))`, gap: 4 }}>
      {cells.map((cell) => (
        <div key={cell.key} style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: 1, padding: '4px 6px', borderRadius: 6, background: 'color-mix(in srgb, currentColor 6%, transparent)', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, minWidth: 0 }}>
            <span style={valueStyle}>{cell.value}</span>
            <TrendSpark cfg={cfg} buf={buf} metricKey={cell.key as MetricId} area={true}
              style={{ width: TREND_CHIP_W_PX, marginTop: 0, marginLeft: 'auto', flexShrink: 0 }} />
          </div>
          <span style={{ ...labelStyle, overflow: 'hidden', textOverflow: 'ellipsis' }}>{cell.label}</span>
        </div>
      ))}
    </div>
  )
}

/** 详细列表：每指标一行「标签 …… 数值」，其后追加仅描边的独立趋势条带。 */
export function DetailLayout({ view, cfg, t, buf }: LayoutProps): React.ReactElement {
  const cells = metricCells(view, cfg, t)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      {cells.map((cell) => (
        <div key={cell.key} style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
          <div style={rowStyle}>
            <span style={labelStyle}>{cell.label}</span>
            <span style={{ flex: 1, borderBottom: '1px dotted color-mix(in srgb, currentColor 25%, transparent)' }} />
            <span style={valueStyle}>{cell.value}</span>
          </div>
          <TrendSpark cfg={cfg} buf={buf} metricKey={cell.key as MetricId} area={false} />
        </div>
      ))}
    </div>
  )
}
