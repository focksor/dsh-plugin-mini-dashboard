import React from 'react'
import { METRIC_BASE_ORDER, type MetricId, type MiniDashboardConfig } from '../config.ts'
import type { ClientServices } from './services.ts'

export const REFRESH_CHOICES: MiniDashboardConfig['refreshMs'][] = [1000, 2000, 5000, 10000, 30000]

export const rowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  fontSize: 11,
}
const OPTION_STYLE: React.CSSProperties = { background: 'Canvas', color: 'CanvasText' }

export const selectStyle: React.CSSProperties = {
  background: 'Canvas',
  color: 'CanvasText',
  border: '1px solid color-mix(in srgb, currentColor 25%, transparent)',
  borderRadius: 4,
  fontSize: 11,
  padding: '1px 4px',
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

export interface FieldProps {
  cfg: MiniDashboardConfig
  services: ClientServices
}

const VIS_KEYS: Array<[keyof MiniDashboardConfig, MetricId]> = [
  ['activeVisible', 'active'],
  ['todaySessionsVisible', 'todaySessions'],
  ['speedInVisible', 'speedIn'],
  ['speedOutVisible', 'speedOut'],
  ['todayInVisible', 'todayIn'],
  ['todayOutVisible', 'todayOut'],
  ['todayCacheReadVisible', 'cacheRead'],
  ['todayCacheWriteVisible', 'cacheWrite'],
]
const LABEL_BY_ID: Record<string, string> = {
  active: 'active',
  todaySessions: 'todaySessions',
  speedIn: 'speedIn',
  speedOut: 'speedOut',
  todayIn: 'todayIn',
  todayOut: 'todayOut',
  cache: 'cache',
}

/**
 * 可显示项列表：每行前有「≡」三横拖拽手柄，可上下拖动调整顺序；
 * 顺序整组写回 metricOrder，勾选即时写回对应可见字段。
 */
export function SortableVisibleList({ cfg, services }: FieldProps): React.ReactElement {
  const rawOrder = cfg.metricOrder?.length ? cfg.metricOrder : METRIC_BASE_ORDER
  const KNOWN = new Set<string>(METRIC_BASE_ORDER as readonly string[])
  const order = rawOrder
    .filter((id) => KNOWN.has(id))
    .filter((id, i, arr) => arr.indexOf(id) === i)
  const [dragId, setDragId] = React.useState<MetricId | null>(null)
  const [overId, setOverId] = React.useState<MetricId | null>(null)

  const commitReorder = (from: MetricId, to: MetricId): void => {
    if (from === to) return
    const next = [...order]
    const fromIdx = next.indexOf(from)
    const toIdx = next.indexOf(to)
    if (fromIdx < 0 || toIdx < 0) return
    next.splice(fromIdx, 1)
    next.splice(toIdx, 0, from)
    services.setConfig('metricOrder', next)
  }

  const rowSt = (id: string): React.CSSProperties => ({
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    fontSize: 11,
    padding: '1px 2px',
    borderRadius: 4,
    opacity: dragId === id ? 0.35 : 1,
    background: overId === id && dragId !== null && dragId !== id ? 'color-mix(in srgb, currentColor 10%, transparent)' : 'transparent',
  })
  const gripSt: React.CSSProperties = {
    cursor: services.configWritable ? 'grab' : 'default',
    opacity: 0.5,
    fontSize: 12,
    lineHeight: 1,
    letterSpacing: -1,
    userSelect: 'none',
  }

  return (
    <>
      {order.map((id) => {
        const flagKey = VIS_KEYS.find(([k, labelKey]) => labelKey === id)?.[0] ?? 'activeVisible'
        return (
          <div
            key={id}
            draggable={services.configWritable}
            onDragStart={(e) => {
              setDragId(id)
              e.dataTransfer.effectAllowed = 'move'
              try { e.dataTransfer.setData('text/plain', id) } catch {}
            }}
            onDragOver={(e) => {
              e.preventDefault()
              e.dataTransfer.dropEffect = 'move'
              setOverId(id)
            }}
            onDrop={(e) => {
              e.preventDefault()
              commitReorder(dragId ?? id, id)
              setDragId(null); setOverId(null)
            }}
            onDragEnd={() => { setDragId(null); setOverId(null) }}
            style={rowSt(id)}
          >
            <span style={gripSt} title="drag">≡</span>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={Boolean(cfg[flagKey])}
                disabled={!services.configWritable}
                onChange={(e2) => services.setConfig(flagKey as string, e2.target.checked)}
              />
              <span>{services.t(LABEL_BY_ID[id])}</span>
            </label>
          </div>
        )
      })}
    </>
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

/** 数值滑杆行（含当前值文本）。 */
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
      <span>{props.label}</span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step ?? 5}
        value={props.value}
        disabled={!props.writable}
        onChange={(e) => props.onChange(Number(e.target.value))}
        style={{ flex: 1 }}
      />
      <span style={{ fontVariantNumeric: 'tabular-nums', width: 34, textAlign: 'right' }}>
        {props.value}
        {props.suffix ?? ''}
      </span>
    </label>
  )
}

export function Divider(): React.ReactElement {
  return (
    <div style={{ borderTop: '1px solid color-mix(in srgb, currentColor 12%, transparent)', margin: '2px 0' }} />
  )
}
