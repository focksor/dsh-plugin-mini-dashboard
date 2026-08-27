import React, { useEffect, useState } from 'react'
import {
  Divider,
  GridColumnsRow,
  REFRESH_CHOICES,
  SelectRow,
  SliderRow,
  SortableVisibleList,
  ToggleRow,
} from './fields.tsx'

export interface SettingsPageProps {
  services: ClientServices_Short
}
type ClientServices_Short = import('./services.ts').ClientServices

/** 内置「设置」对话框中的 mini-dashboard 页面；与浮层写同一命名空间。 */
export function SettingsPage({ services }: SettingsPageProps): React.ReactElement {
  // 关键：订阅配置/写入事件驱动重渲染，否则页面挂载后永远停留在首帧快照（表现为“不可配置”）
  const [, bump] = useState(0)
  useEffect(() => services.subscribeConfig(() => bump((x) => x + 1)), [services])
  useEffect(() => services.subscribeWriteErrors(() => bump((x) => x + 1)), [services])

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
        label={services.t('speedIncludeThinking')}
        checked={cfg.speedIncludeReasoning}
        writable={writable}
        onChange={(v) => services.setConfig('speedIncludeReasoning', v)}
      />
      <ToggleRow
        label={services.t('snapToEdge')}
        checked={cfg.snapToEdge}
        writable={writable}
        onChange={(v) => services.setConfig('snapToEdge', v)}
      />
      <SliderRow
        label={services.t('snapThreshold')}
        value={cfg.snapThreshold}
        min={8}
        max={80}
        step={8}
        suffix="px"
        writable={writable && cfg.snapToEdge}
        onChange={(v) => services.setConfig('snapThreshold', v)}
      />
      <GridColumnsRow cfg={cfg} services={services} />
      <SliderRow
        label={services.t('bgTransparency')}
        value={cfg.bgTransparency}
        min={0}
        max={100}
        writable={writable}
        onChange={(v) => services.setConfig('bgTransparency', v)}
      />
      <SliderRow
        label={services.t('fgTransparency')}
        value={cfg.fgTransparency}
        min={0}
        max={100}
        writable={writable}
        onChange={(v) => services.setConfig('fgTransparency', v)}
      />
      <Divider />
      <SortableVisibleList cfg={cfg} services={services} />
      {!writable ? (
        <div style={{ opacity: 0.7, fontSize: 11 }}>{services.t('configUnavailable')}</div>
      ) : null}
      <div style={{ opacity: 0.6, fontSize: 11 }}>{services.t('configHint')}</div>
    </div>
  )
}
