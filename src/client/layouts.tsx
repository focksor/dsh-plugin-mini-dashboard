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
  /** 高度比例填充：floatHeight 有确定值时指标显示器按行/项均分可用高度（与宽度
   * minmax 列的铺满语义对齐）；缺省（floatHeight=-1 的 auto 内容模式）不产生任何样式差异。 */
  fillV?: boolean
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
export function TrendSpark({ cfg, buf, metricKey, area, baseline, style }: {
  cfg: MiniDashboardConfig
  buf?: TrendBuffer
  metricKey: MetricId
  area: boolean
  /** 调用方可覆盖条带几何（Grid 同行情内为固定宽度芯片形态）。 */
  style?: React.CSSProperties
  /** 用户五次修正：条带底部恒显 1px 零位基线（"底边=0"的常驻视觉锚）。 */
  baseline?: boolean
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
        // border-box：borderBottom 计入 16px 总高，svg 经 inset:0 自动让出边框内空间而不被挤压变形
        boxSizing: 'border-box',
        ...(style ?? {}),
        // borderBottom 必须排在 style 展开之后才能不被调用方覆盖（用户五次修正：零位基线恒显）
        ...(baseline ? { borderBottom: '1px solid color-mix(in srgb, currentColor 22%, transparent)' } : {}),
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
export function CompactLayout({ view, cfg, t, fillV }: LayoutProps): React.ReactElement {
  const parts = metricCells(view, cfg, t).map((c) => `${c.label} ${c.value}`)
  return (
    <div style={{
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      minWidth: 0,
      // 单行文本没有可等分的「行」：比例填充退化为在内容区垂直居中，避免文字孤悬顶部。
      ...(fillV ? { display: 'flex', alignItems: 'center', height: '100%' } : {}),
    }}>
      {parts.join(' · ')}
    </div>
  )
}

/** 网格卡片：列数可配置，格子按 metricOrder 排列；第一行为横向 flex「数值 + 右对齐定宽趋势条带」，标签保持第二行（用户二次修正：条带不再独占一行）。
 * 高度比例填充：显式行模板按 ceil(格数/列数) 行 1fr 均分富余高度；行下限取 min-content，
 * 过矮窗口回退为外层滚动（与宽度方向 minmax(0,1fr) 的差别是有滚动契约兜底）。 */
export function GridLayout({ view, cfg, t, buf, fillV }: LayoutProps): React.ReactElement {
  const cells = metricCells(view, cfg, t)
  return (
    <div style={{
      display: 'grid',
      gridTemplateColumns: `repeat(${cfg.gridColumns}, minmax(0, 1fr))`,
      gap: 4,
      ...(fillV ? {
        height: '100%',
        minHeight: 0,
        gridTemplateRows: `repeat(${Math.max(1, Math.ceil(cells.length / cfg.gridColumns))}, minmax(min-content, 1fr))`,
      } : {}),
    }}>
      {cells.map((cell) => (
        <div key={cell.key} style={{ overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: 1, padding: '4px 6px', borderRadius: 6, background: 'color-mix(in srgb, currentColor 6%, transparent)', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, minWidth: 0 }}>
            <span style={{ ...valueStyle, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{cell.value}</span>
            <TrendSpark cfg={cfg} buf={buf} metricKey={cell.key as MetricId} area={true} baseline={true}
              style={{ width: TREND_CHIP_W_PX, marginTop: 0, marginLeft: 'auto', flexShrink: 1, minWidth: 28 }} />
          </div>
          <span style={{ ...labelStyle, overflow: 'hidden', textOverflow: 'ellipsis' }}>{cell.label}</span>
        </div>
      ))}
    </div>
  )
}

/** 详细列表：每指标一行「标签 …… 数值」，其后追加仅描边的独立趋势条带。
 * 高度比例填充：每行块 grow 均分富余空间、shrink 0 保内容下限（过矮时整体溢出由外层滚动接管）。 */
export function DetailLayout({ view, cfg, t, buf, fillV }: LayoutProps): React.ReactElement {
  const cells = metricCells(view, cfg, t)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, ...(fillV ? { height: '100%', minHeight: 0 } : {}) }}>
      {cells.map((cell) => (
        <div key={cell.key} style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, ...(fillV ? { flex: '1 0 auto' } : {}) }}>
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
