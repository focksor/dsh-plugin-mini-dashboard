import React from 'react'
import type { MiniDashboardConfig } from '../config.ts'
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

const VISIBLE_KEYS: Array<[keyof MiniDashboardConfig, string]> = [
  ['activeVisible', 'active'],
  ['todaySessionsVisible', 'todaySessions'],
  ['speedInVisible', 'speedIn'],
  ['speedOutVisible', 'speedOut'],
  ['todayInVisible', 'todayIn'],
  ['todayOutVisible', 'todayOut'],
  ['todayCacheVisible', 'cache'],
]
const COLLAPSED_VISIBLE_KEYS: Array<[keyof MiniDashboardConfig, string]> = [
  ['collapsedActiveVisible', 'active'],
  ['collapsedTodaySessionsVisible', 'todaySessions'],
  ['collapsedSpeedInVisible', 'speedIn'],
  ['collapsedSpeedOutVisible', 'speedOut'],
  ['collapsedTodayInVisible', 'todayIn'],
  ['collapsedTodayOutVisible', 'todayOut'],
  ['collapsedCacheVisible', 'cache'],
]

/** 每行显示数（网格布局）。 */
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

/** 悬浮窗透明度（%）；范围下限 60 保证可读性。 */
export function OpacityRow({ cfg, services }: FieldProps): React.ReactElement {
  return (
    <label style={rowStyle}>
      <span>{services.t('opacity')}</span>
      <input
        type="range"
        min={60}
        max={100}
        step={5}
        value={cfg.floatOpacity}
        disabled={!services.configWritable}
        onChange={(e) => services.setConfig('floatOpacity', Number(e.target.value))}
        style={{ width: 110 }}
      />
      <span style={{ fontVariantNumeric: 'tabular-nums', width: 32, textAlign: 'right' }}>{cfg.floatOpacity}%</span>
    </label>
  )
}

/** 展开态七项显隐。 */
export function ExpandedVisibleToggles({ cfg, services }: FieldProps): React.ReactElement {
  return (
    <>
      {VISIBLE_KEYS.map(([key, labelKey]) => (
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

/** 折叠态主开关与显隐组。 */
export function CollapsedToggles({ cfg, services }: FieldProps): React.ReactElement {
  return (
    <>
      <ToggleRow
        label={services.t('collapsedMaster')}
        checked={cfg.collapsedEnabled}
        writable={services.configWritable}
        onChange={(v) => services.setConfig('collapsedEnabled', v)}
      />
      {COLLAPSED_VISIBLE_KEYS.map(([key, labelKey]) => (
        <ToggleRow
          key={key}
          label={`　· ${services.t(labelKey)}`}
          checked={Boolean(cfg[key])}
          writable={services.configWritable}
          onChange={(v) => services.setConfig(key, v)}
        />
      ))}
    </>
  )
}

export function Divider(): React.ReactElement {
  return (
    <div style={{ borderTop: '1px solid color-mix(in srgb, currentColor 12%, transparent)', margin: '2px 0' }} />
  )
}
