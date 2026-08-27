import React from 'react'
import { METRIC_BASE_ORDER, type MiniDashboardConfig } from '../config.ts'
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

/** 展开态七项显隐。 */
export function ExpandedVisibleToggles({ cfg, services }: FieldProps): React.ReactElement {
  const KEYS: Array<[keyof MiniDashboardConfig, string]> = [
    ['activeVisible', 'active'],
    ['todaySessionsVisible', 'todaySessions'],
    ['speedInVisible', 'speedIn'],
    ['speedOutVisible', 'speedOut'],
    ['todayInVisible', 'todayIn'],
    ['todayOutVisible', 'todayOut'],
    ['todayCacheVisible', 'cache'],
  ]
  return (
    <>
      {KEYS.map(([key, labelKey]) => (
        <ToggleRow
          key={key}
          label={`${services.t('show')} · ${services.t(labelKey)}`}
          checked={Boolean(cfg[key])}
          writable={services.configWritable}
          onChange={(v) => services.setConfig(key, v)}
        />
      ))}
    </>
  )
}
