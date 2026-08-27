import React from 'react'
import type { ClientServices } from './services.ts'
import {
  CollapsedToggles,
  Divider,
  ExpandedVisibleToggles,
  GridColumnsRow,
  OpacityRow,
  REFRESH_CHOICES,
  SelectRow,
  ToggleRow,
} from './fields.tsx'

export interface SettingsPageProps {
  services: ClientServices
}

/**
 * 内置「设置」对话框中的 mini-dashboard 页面：
 * 与面板浮层写同一命名空间，字段完全一致，仅排版更宽松。
 */
export function SettingsPage({ services }: SettingsPageProps): React.ReactElement {
  const cfg = services.getConfig()
  const writable = services.configWritable
  return (
    <div
      className="dsh-mdb-settings"
      style={{ display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 420 }}
    >
      <ToggleRow
        label={services.t('master')}
        checked={cfg.enabled}
        writable={writable}
        onChange={(v) => services.setConfig('enabled', v)}
      />
      <SelectRow
        label={services.t('layout')}
        value={cfg.layout}
        disabled={!writable}
        onChange={(v) => services.setConfig('layout', v)}
        options={[
          { value: 'compact', label: services.t('compact') },
          { value: 'grid', label: services.t('grid') },
          { value: 'detail', label: services.t('detail') },
        ]}
      />
      <SelectRow
        label={services.t('refresh')}
        value={String(cfg.refreshMs)}
        disabled={!writable}
        onChange={(v) => services.setConfig('refreshMs', Number(v))}
        options={REFRESH_CHOICES.map((ms) => ({ value: String(ms), label: `${ms / 1000}s` }))}
      />
      <SelectRow
        label={services.t('speedScope')}
        value={cfg.speedScope}
        disabled={!writable}
        onChange={(v) => services.setConfig('speedScope', v)}
        options={[
          { value: 'all', label: services.t('allSessions') },
          { value: 'current', label: services.t('currentSession') },
        ]}
      />
      <ToggleRow
        label={services.t('includeSubSessions')}
        checked={cfg.includeSubSessions}
        writable={writable}
        onChange={(v) => services.setConfig('includeSubSessions', v)}
      />
      <ToggleRow
        label={services.t('cacheSplit')}
        checked={cfg.cacheSplit}
        writable={writable}
        onChange={(v) => services.setConfig('cacheSplit', v)}
      />
      <GridColumnsRow cfg={cfg} services={services} />
      <OpacityRow cfg={cfg} services={services} />
      <ExpandedVisibleToggles cfg={cfg} services={services} />
      <Divider />
      <CollapsedToggles cfg={cfg} services={services} />
      {!writable ? (
        <div style={{ opacity: 0.7, fontSize: 11 }}>{services.t('configUnavailable')}</div>
      ) : null}
      <div style={{ opacity: 0.6, fontSize: 11 }}>{services.t('configHint')}</div>
    </div>
  )
}
