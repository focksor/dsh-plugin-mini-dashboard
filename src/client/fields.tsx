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

const VIS_KEYS: Array<[keyof MiniDashboardConfig, string]> = [
  ['activeVisible', 'active'],
  ['todaySessionsVisible', 'todaySessions'],
  ['speedInVisible', 'speedIn'],
  ['speedOutVisible', 'speedOut'],
  ['todayInVisible', 'todayIn'],
  ['todayOutVisible', 'todayOut'],
  ['todayCacheVisible', 'cache'],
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
  const order = rawOrder.filter((id, i, arr) => arr.indexOf(id) === i)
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

/** 悬浮窗透明度：语义=透明程度%，0 不透明、40 最透（滑杆下限保证指标可读）。 */
export function TransparencyRow({ cfg, services }: FieldProps): React.ReactElement {
  return (
    <label style={rowStyle}>
      <span>{services.t('transparency')}</span>
      <input
        type="range"
        min={0}
        max={40}
        step={5}
        value={cfg.floatTransparency}
        disabled={!services.configWritable}
        onChange={(e) => services.setConfig('floatTransparency', Number(e.target.value))}
        style={{ flex: 1 }}
      />
      <span style={{ fontVariantNumeric: 'tabular-nums', width: 32, textAlign: 'right' }}>{cfg.floatTransparency}%</span>
    </label>
  )
}

/** 指标排列：上下移动整组覆盖写回。 */
export function MetricOrderRows({ cfg, services }: FieldProps): React.ReactElement {
  const order = (cfg.metricOrder?.length ? cfg.metricOrder : METRIC_BASE_ORDER).filter(
    (id, i, arr) => arr.indexOf(id) === i,
  )
  const LABELS: Record<string, string> = {
    active: services.t('active'),
    todaySessions: services.t('todaySessions'),
    speedIn: services.t('speedIn'),
    speedOut: services.t('speedOut'),
    todayIn: services.t('todayIn'),
    todayOut: services.t('todayOut'),
    cache: services.t('cache'),
  }
  const move = (index: number, delta: -1 | 1): void => {
    const next = [...order]
    const target = index + delta
    if (target < 0 || target >= next.length) return
    ;[next[index], next[target]] = [next[target], next[index]]
    services.setConfig('metricOrder', next)
  }
  const rowSt: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    fontSize: 11,
    gap: 8,
  }
  return (
    <>
      {order.map((id, index) => (
        <div key={id} style={rowSt}>
          <span style={{ opacity: 0.8 }}>{LABELS[id] ?? id}</span>
          <span style={{ display: 'flex', gap: 2 }}>
            <button
              type="button"
              aria-label={`up-${id}`}
              disabled={index === 0 || !services.configWritable}
              onClick={(e) => { e.stopPropagation(); move(index, -1) }}
              style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 10 }}
            >▲</button>
            <button
              type="button"
              aria-label={`down-${id}`}
              disabled={index === order.length - 1 || !services.configWritable}
              onClick={(e) => { e.stopPropagation(); move(index, 1) }}
              style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', fontSize: 10 }}
            >▼</button>
          </span>
        </div>
      ))}
    </>
  )
}

export function Divider(): React.ReactElement {
  return (
    <div style={{ borderTop: '1px solid color-mix(in srgb, currentColor 12%, transparent)', margin: '2px 0' }} />
  )
}
