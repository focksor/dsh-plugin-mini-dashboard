import React from 'react'
import { METRIC_BASE_ORDER, TREND_METRIC_IDS, encodeTrendToken, parseTrendToken, trendMap, type MetricId, type MiniDashboardConfig, type TrendRange } from '../config.ts'
import type { ClientServices } from './services.ts'

export const REFRESH_CHOICES: MiniDashboardConfig['refreshMs'][] = [1000, 2000, 5000, 10000, 30000]

/** 趋势范围选项：off=关闭；2026-08-27 收缩为速度专属三档。 */
export const TREND_OPTIONS: Array<{ value: string; key: string }> = [
  { value: 'off', key: 'trendOff' },
  { value: '1m', key: 'trend1m' },
  { value: '3m', key: 'trend3m' },
  { value: '5m', key: 'trend5m' },
]

/** 趋势选择 → 整组 token 数组（原位替换保序；off 移除；新指标追加尾部）。 */
function nextTrendTokens(cfg: MiniDashboardConfig, id: MetricId, next: string): string[] {
  const tokens = Array.isArray(cfg.metricTrends) ? cfg.metricTrends.filter((tok) => parseTrendToken(tok) !== null) : []
  const out: string[] = []
  let replaced = false
  for (const tok of tokens) {
    const parsed = parseTrendToken(tok)!
    if (parsed.id === id) {
      if (next !== 'off') out.push(encodeTrendToken(id, next as TrendRange))
      replaced = true
    } else {
      out.push(tok)
    }
  }
  if (!replaced && next !== 'off') out.push(encodeTrendToken(id, next as TrendRange))
  return out
}

const rowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  fontSize: 11,
}
const OPTION_STYLE: React.CSSProperties = { background: 'Canvas', color: 'CanvasText' }

const selectStyle: React.CSSProperties = {
  background: 'Canvas',
  color: 'CanvasText',
  border: '1px solid color-mix(in srgb, currentColor 25%, transparent)',
  borderRadius: 4,
  fontSize: 11,
  padding: '1px 4px',
}

export function SectionCaption({ text, trailing }: { text: string; trailing?: string }): React.ReactElement {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, opacity: 0.55 }}>
      <span>{text}</span>
      <span style={{ flex: 1, borderTop: '1px solid color-mix(in srgb, currentColor 12%, transparent)' }} />
      {trailing !== undefined ? <span>{trailing}</span> : null}
    </div>
  )
}

export function Divider(): React.ReactElement {
  return (
    <div style={{ borderTop: '1px solid color-mix(in srgb, currentColor 12%, transparent)', margin: '2px 0' }} />
  )
}

export interface FieldProps {
  cfg: MiniDashboardConfig
  services: ClientServices
}

export function SelectRow(props: {
  label: string
  value: string
  disabled?: boolean
  onChange: (value: string) => void
  options: Array<{ value: string; label: string }>
}): React.ReactElement {
  return (
    <label style={rowStyle}>
      <span>{props.label}</span>
      <select
        value={props.value}
        disabled={props.disabled === true}
        onChange={(e) => props.onChange(e.target.value)}
        style={selectStyle}
      >
        {props.options.map((opt) => (
          <option key={opt.value} value={opt.value} style={OPTION_STYLE}>
            {opt.label}
          </option>
        ))}
      </select>
    </label>
  )
}

export function ToggleRow(props: {
  label: string
  checked: boolean
  writable?: boolean
  onChange: (value: boolean) => void
}): React.ReactElement {
  return (
    <label style={rowStyle}>
      <span>{props.label}</span>
      <input
        type="checkbox"
        checked={props.checked}
        disabled={!props.writable}
        onChange={(e) => props.onChange(e.target.checked)}
      />
    </label>
  )
}

/** 文本输入行：速度单位等自由文本字段。受控，逐键写回（与滑杆同走本地覆盖 + 防抖持久化通道）。 */
export function TextRow(props: {
  label: string
  value: string
  disabled?: boolean
  onChange: (value: string) => void
}): React.ReactElement {
  return (
    <label style={rowStyle}>
      <span style={{ whiteSpace: 'nowrap' }}>{props.label}</span>
      <input
        type="text"
        value={props.value ?? ''}
        disabled={props.disabled === true}
        onChange={(e) => props.onChange(e.target.value)}
        style={{ ...selectStyle, flex: 1, minWidth: 60 }}
      />
    </label>
  )
}

/** 数值滑杆行。 */
export function SliderRow(props: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  suffix?: string
  writable?: boolean
  onChange: (value: number) => void
}): React.ReactElement {
  return (
    <label style={rowStyle}>
      <span style={{ whiteSpace: 'nowrap', width: '9em', overflow: 'hidden', textOverflow: 'ellipsis' }} title={props.label}>{props.label}</span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step ?? 5}
        value={props.value}
        disabled={!props.writable}
        onChange={(e) => props.onChange(Number(e.target.value))}
        style={{ flex: 1, minWidth: 90 }}
      />
      <span style={{ fontVariantNumeric: 'tabular-nums', width: 42, textAlign: 'right', flexShrink: 0 }}>
        {props.value}
        {props.suffix ?? ''}
      </span>
    </label>
  )
}

/** 网格每行列数。 */
export function GridColumnsRow({ cfg, services }: FieldProps): React.ReactElement {
  return (
    <SelectRow
      label={services.t('gridColumns')}
      value={String(cfg.gridColumns)}
      disabled={!services.configWritable}
      onChange={(v) => services.setConfig('gridColumns', Number(v))}
      options={[1, 2, 3, 4].map((n) => ({ value: String(n), label: String(n) }))}
    />
  )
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

/**
 * 可显示项：勾选显隐 + 「≡」手柄拖拽排序。
 * 拖拽过程即时预览新顺序（draft first），松手才整组写回 metricOrder。
 */
export function SortableVisibleList({ cfg, services }: FieldProps): FieldProps['cfg'] extends never ? never : React.ReactElement {
  const KNOWN = new Set<string>(METRIC_BASE_ORDER as readonly string[])
  const committed = (cfg.metricOrder?.length ? cfg.metricOrder : [...METRIC_BASE_ORDER]).filter(
    (id) => KNOWN.has(id as string),
  ) as MetricId[]
  // 补齐缺失项并去重，保证八项齐全有序
  const order: MetricId[] = [...committed]
  for (const id of METRIC_BASE_ORDER) {
    if (!order.includes(id)) order.push(id)
  }

  const [dragId, setDragId] = React.useState<MetricId | null>(null)
  const [overId, setOverId] = React.useState<MetricId | null>(null)
  const [draft, setDraft] = React.useState<MetricId[] | null>(null)

  const shown = draft ?? order

  const previewReorder = (target: MetricId): void => {
    const from = dragId
    if (from === null || from === target || !shown.includes(from)) return
    const next = [...shown]
    const fromIdx = next.indexOf(from)
    next.splice(fromIdx, 1)
    next.splice(next.indexOf(target), 0, from)
    setDraft(next)
  }

  const finish = (): void => {
    if (dragId !== null && draft !== null && draft.join('|') !== order.join('|')) {
      services.setConfig('metricOrder', draft)
    }
    setDragId(null)
    setDraft(null)
    setOverId(null)
  }

  const wrapSt = (id: MetricId): React.CSSProperties => ({
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    fontSize: 11,
    padding: '1px 2px',
    borderRadius: 4,
    opacity: dragId === id ? 0.35 : 1,
    background:
      dragId !== null && overId === id && dragId !== id
        ? 'color-mix(in srgb, currentColor 10%, transparent)'
        : 'transparent',
    transition: 'background .12s ease',
  })
  const gripSt: React.CSSProperties = {
    cursor: services.configWritable ? 'grab' : 'default',
    opacity: 0.45,
    fontSize: 12,
    lineHeight: 1,
    letterSpacing: -1,
    userSelect: 'none',
  }

  return (
    <>
      {shown.map((id) => {
        const flagKey = VIS_FLAG[id]
        return (
          <div
            key={id}
            draggable={services.configWritable}
            onDragStart={(e) => {
              setDragId(id)
              setDraft([...shown])
              e.dataTransfer.effectAllowed = 'move'
              try { e.dataTransfer.setData('text/plain', id) } catch {}
            }}
            onDragOver={(e) => {
              e.preventDefault()
              e.dataTransfer.dropEffect = 'move'
              setOverId(id)
              previewReorder(id)
            }}
            onDrop={(e) => {
              e.preventDefault()
              finish()
            }}
            onDragEnd={finish}
            style={wrapSt(id)}
          >
            <span style={gripSt} title="drag">≡</span>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={Boolean(cfg[flagKey])}
                disabled={!services.configWritable}
                onChange={(e2) => services.setConfig(flagKey as string, e2.target.checked)}
              />
              <span>{services.t(id)}</span>
            </label>
            {(TREND_METRIC_IDS as readonly string[]).includes(id) ? (
              <select
                aria-label={`${id}-trend`}
                disabled={!services.configWritable}
                value={trendMap(cfg).get(id) ?? 'off'}
                onChange={(e2) => services.setConfig('metricTrends', nextTrendTokens(cfg, id, e2.target.value))}
                style={{ ...selectStyle, flexShrink: 0 }}
              >
                {TREND_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value} style={OPTION_STYLE}>
                    {services.t(opt.key)}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        )
      })}
    </>
  )
}
