import { useId } from 'react'
import type { MiniDashboardConfig, MetricId } from '../config.ts'
import { TREND_RANGE_MS, trendMap } from '../config.ts'
import { formatGitChanges, formatGitSummary, formatRate, formatTokens } from '../core/format.ts'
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

function cellValues(view: DashView, key: MetricId, unit: string): Array<{ labelKey: string; value: string }> {
  switch (key) {
    case 'active': return [{ labelKey: 'active', value: String(view.activeCount) }]
    case 'todaySessions': return [{ labelKey: 'todaySessions', value: String(view.todayCount) }]
    case 'speedIn': return [{ labelKey: 'speedIn', value: formatRate(view.speedIn, unit) }]
    case 'speedOut': return [{ labelKey: 'speedOut', value: formatRate(view.speedOut, unit) }]
    case 'todayIn': return [{ labelKey: 'todayIn', value: formatTokens(view.todayIn) }]
    case 'todayOut': return [{ labelKey: 'todayOut', value: formatTokens(view.todayOut) }]
    case 'cacheRead': return [{ labelKey: 'cacheRead', value: formatTokens(view.todayCacheRead) }]
    case 'cacheWrite': return [{ labelKey: 'cacheWrite', value: formatTokens(view.todayCacheWrite) }]
    case 'gitBranch': return [{ labelKey: 'gitBranch', value: view.gitBranch ?? '—' }]
    case 'gitChanges': return [{ labelKey: 'gitChanges', value: formatGitChanges(view.gitChanges) }]
    case 'gitStatus': return [{ labelKey: 'gitStatus', value: formatGitSummary(view.gitBranch, view.gitChanges) }]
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
  gitBranch: 'gitBranchVisible',
  gitChanges: 'gitChangesVisible',
  gitStatus: 'gitStatusVisible',
}

/** 按配置顺序与显隐开关产出指标格。 */
export function metricCells(view: DashView, cfg: MiniDashboardConfig, t: LayoutProps['t']): MetricCell[] {
  const cells: MetricCell[] = []
  for (const key of cfg.metricOrder ?? []) {
    if (!cfg[VIS_FLAG[key]]) continue
    for (const item of cellValues(view, key, cfg.speedUnit)) {
      cells.push({ key, value: item.value, label: t(item.labelKey) })
    }
  }
  return cells
}

/** 与 core/trend.ts 的 viewSample 固定顺序一致；非速度指标无趋势向量，
 * 返回 -1 由 series() 越界防护兜底为空序列（条带随之渲染 null）。 */
function INDEX_OF_TREND(id: MetricId): number {
  if (id === 'speedIn') return 0
  if (id === 'speedOut') return 1
  return -1
}

export const TREND_STRIP_PX = 16

/** Grid 同行情内的条带固定独立宽度（右对齐芯片形态）。 */
export const TREND_CHIP_W_PX = 56

/** 单指标趋势条带：独占一块固定高度区域，绝不与指标文字重叠；
 * 无配置或窗口内不足 2 点渲染 null（条带同时不占空间）。
 * Grid 卡片内经 style 覆盖为右侧通栏轨道形态：纵跨数值+标签两行、
 * 撑满内容高（零线锚定卡片内容底），宽度由网格轨道列固定 56px 约束。 */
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

/** 网格卡片：列数可配置，格子按 metricOrder 排列（用户三次修正：拉伸后卡内内容组垂直居中）。
 * 趋势条带（悬空修复，用户修正）：配置了趋势的卡片内容改为两列网格——左列文字
 * （上行数值、下行标签，minmax 28px 保底防截断），右列 56px 固定通栏轨道纵跨两行；
 * 曲线与文字分列结构上不重叠，零线（条带底边）锚定卡片内容底而非悬于卡高 50% 处。
 * 未配置趋势的卡片保持 flex 单列，不预留轨道。
 * 高度比例填充：显式行模板按 ceil(格数/列数) 行 1fr 均分富余高度；行下限取 min-content，
 * 过矮窗口回退为外层滚动。 */
export function GridLayout({ view, cfg, t, buf, fillV }: LayoutProps): React.ReactElement {
  const cells = metricCells(view, cfg, t)
  const trendKeys = trendMap(cfg)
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
      {cells.map((cell) => {
        const hasTrend = buf !== undefined && trendKeys.has(cell.key as MetricId)
        const cardStyle: React.CSSProperties = { overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: 1, padding: '4px 6px', borderRadius: 6, background: 'color-mix(in srgb, currentColor 6%, transparent)', minWidth: 0, ...(fillV ? { justifyContent: 'center' } : {}) }
        if (!hasTrend) {
          return (
            <div key={cell.key} style={cardStyle}>
              <span style={{ ...valueStyle, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{cell.value}</span>
              <span style={{ ...labelStyle, overflow: 'hidden', textOverflow: 'ellipsis' }}>{cell.label}</span>
            </div>
          )
        }
        return (
          <div key={cell.key} style={cardStyle}>
            <div style={{ display: 'grid', gridTemplateColumns: `minmax(28px, 1fr) ${TREND_CHIP_W_PX}px`, columnGap: 6, rowGap: 1, minWidth: 0 }}>
              <span style={{ ...valueStyle, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', gridColumn: 1, gridRow: 1 }}>{cell.value}</span>
              <span style={{ ...labelStyle, overflow: 'hidden', textOverflow: 'ellipsis', gridColumn: 1, gridRow: 2 }}>{cell.label}</span>
              <TrendSpark cfg={cfg} buf={buf} metricKey={cell.key as MetricId} area={true}
                style={{ gridColumn: 2, gridRow: '1 / 3', alignSelf: 'stretch', width: '100%', height: '100%', marginTop: 0, marginLeft: 0 }} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** 详细列表：每指标一行「标签 …… 数值」，其后追加仅描边的独立趋势条带。
 * 高度比例填充：每行块 grow 均分富余空间、shrink 0 保内容下限（过矮时整体溢出由外层滚动接管），
 * 行内「行线 + 条带」内容组在拉伸块内垂直居中（用户修正：不留白在底）。 */
export function DetailLayout({ view, cfg, t, buf, fillV }: LayoutProps): React.ReactElement {
  const cells = metricCells(view, cfg, t)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, ...(fillV ? { height: '100%', minHeight: 0 } : {}) }}>
      {cells.map((cell) => (
        <div key={cell.key} style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0, ...(fillV ? { flex: '1 0 auto', justifyContent: 'center' } : {}) }}>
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
