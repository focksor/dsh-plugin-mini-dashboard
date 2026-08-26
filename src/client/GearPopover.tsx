import React from 'react'
import { CONFIG_DEFAULTS, type MiniDashboardConfig } from '../config.ts'
import type { ClientServices } from './services.ts'

export interface GearPopoverProps {
  services: ClientServices
  onClose: () => void
}

const REFRESH_CHOICES: MiniDashboardConfig['refreshMs'][] = [1000, 2000, 5000, 10000, 30000]

const rowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  fontSize: 11,
}
const selectStyle: React.CSSProperties = {
  background: 'transparent',
  color: 'inherit',
  border: '1px solid color-mix(in srgb, currentColor 25%, transparent)',
  borderRadius: 4,
  fontSize: 11,
  padding: '1px 4px',
}

/** 面板内迷你配置浮层：与内置设置页写同一命名空间。不可写时只读提示。 */
export function GearPopover({ services, onClose }: GearPopoverProps): React.ReactElement {
  const cfg = services.getConfig()
  const set = (field: string, value: unknown) => services.setConfig(field, value)
  const toggleKeys: Array<[keyof MiniDashboardConfig, string]> = [
    ['activeVisible', services.t('active')],
    ['todaySessionsVisible', services.t('todaySessions')],
    ['speedInVisible', services.t('speedIn')],
    ['speedOutVisible', services.t('speedOut')],
    ['todayInVisible', services.t('todayIn')],
    ['todayOutVisible', services.t('todayOut')],
    ['todayCacheVisible', services.t('cache')],
  ]

  return (
    <>
      <div
        style={{ position: 'fixed', inset: 0, zIndex: 10 }}
        onClick={onClose}
        data-testid="dsh-mdb-backdrop"
      />
      <div
        className="dsh-mdb-popover"
        style={{
          position: 'absolute',
          right: 0,
          bottom: 'calc(100% + 6px)',
          zIndex: 11,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          minWidth: 190,
          maxHeight: 320,
          overflowY: 'auto',
          padding: 10,
          borderRadius: 8,
          border: '1px solid color-mix(in srgb, currentColor 15%, transparent)',
          background: 'color-mix(in srgb, CanvasText -85%, Canvas)',
          boxShadow: '0 6px 20px rgba(0,0,0,0.25)',
          color: 'inherit',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <label style={rowStyle}>
          <span>{services.t('layout')}</span>
          <select
            value={cfg.layout}
            disabled={!services.configWritable}
            onChange={(e) => set('layout', e.target.value)}
            style={selectStyle}
          >
            <option value="compact">{services.t('compact')}</option>
            <option value="grid">{services.t('grid')}</option>
            <option value="detail">{services.t('detail')}</option>
          </select>
        </label>
        <label style={rowStyle}>
          <span>{services.t('refresh')}</span>
          <select
            value={String(cfg.refreshMs)}
            disabled={!services.configWritable}
            onChange={(e) => set('refreshMs', Number(e.target.value))}
            style={selectStyle}
          >
            {REFRESH_CHOICES.map((ms) => (
              <option key={ms} value={String(ms)}>
                {ms / 1000}s
              </option>
            ))}
          </select>
        </label>
        <label style={rowStyle}>
          <span>{services.t('speedScope')}</span>
          <select
            value={cfg.speedScope}
            disabled={!services.configWritable}
            onChange={(e) => set('speedScope', e.target.value)}
            style={selectStyle}
          >
            <option value="all">{services.t('allSessions')}</option>
            <option value="current">{services.t('currentSession')}</option>
          </select>
        </label>
        <Toggle label={services.t('includeSubSessions')} checked={cfg.includeSubSessions} writable={services.configWritable} onChange={(v) => set('includeSubSessions', v)} />
        <Toggle label={services.t('cacheSplit')} checked={cfg.cacheSplit} writable={services.configWritable} onChange={(v) => set('cacheSplit', v)} />
        <div style={{ borderTop: '1px solid color-mix(in srgb, currentColor 12%, transparent)', margin: '2px 0' }} />
        {toggleKeys.map(([key, label]) => (
          <Toggle key={key} label={label} checked={Boolean(cfg[key])} writable={services.configWritable} onChange={(v) => set(key, v)} />
        ))}
        {!services.configWritable ? (
          <div style={{ opacity: 0.55, fontSize: 10 }}>{services.t('configUnavailable')}</div>
        ) : null}
        <div style={{ opacity: 0.45, fontSize: 10 }}>
          {CONFIG_DEFAULTS === cfg ? '' : services.t('configHint')}
        </div>
      </div>
    </>
  )
}

function Toggle(props: {
  label: string
  checked: boolean
  writable: boolean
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
