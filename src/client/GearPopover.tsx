import React, { useEffect, useState } from 'react'
import type { ClientServices } from './services.ts'
import {
  Divider,
  GridColumnsRow,
  REFRESH_CHOICES,
  SectionCaption,
  SelectRow,
  SliderRow,
  SortableVisibleList,
  ToggleRow,
} from './fields.tsx'

export interface GearPopoverProps {
  services: ClientServices
  onClose: () => void
}

/** 悬浮窗侧边的配置面板：写在悬浮窗左侧展开，不遮挡本体调整效果。 */
export function GearPopover({ services, onClose }: GearPopoverProps): React.ReactElement {
  const cfg = services.getConfig()
  const writable = services.configWritable
  const [writeErr, setWriteErr] = useState<string | null>(services.writeErrorBox.current)
  useEffect(
    () => services.subscribeWriteErrors(() => setWriteErr(services.writeErrorBox.current)),
    [services],
  )

  return (
    <>
      <div
        style={{ position: 'fixed', inset: 0, zIndex: 51 }}
        onClick={onClose}
        data-testid="dsh-mdb-backdrop"
      />
      <div
        className="dsh-mdb-popover"
        style={{
          position: 'absolute',
          right: 'calc(100% + 14px)',
          top: -6,
          zIndex: 60,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          width: 'fit-content',
          minWidth: 290,
          maxWidth: 'min(64vw, 460px)',
          maxHeight: `min(70vh, 520px)`,
          overflowY: 'auto',
          padding: 10,
          borderRadius: 10,
          border: '1px solid color-mix(in srgb, CanvasText 18%, transparent)',
          background: 'color-mix(in srgb, CanvasText 5%, Canvas)',
          color: 'CanvasText',
          boxShadow: '0 10px 28px rgba(0,0,0,0.3)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <SectionCaption text={services.t('secBase')} />
        <ToggleRow
          label={services.t('master')}
          checked={cfg.enabled}
          writable={writable}
          onChange={(v) => services.setConfig('enabled', v)}
        />
        <SectionCaption text={services.t('secBehavior')} />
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
        <GridColumnsRow cfg={cfg} services={services} />
        <SliderRow
          label={services.t('fgTransparency')}
          value={cfg.fgTransparency}
          min={0}
          max={100}
          writable={writable}
          onChange={(v) => services.setConfig('fgTransparency', v)}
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
        <SliderRow
          label={services.t('bgTransparency')}
          value={cfg.bgTransparency}
          min={0}
          max={100}
          writable={writable}
          onChange={(v) => services.setConfig('bgTransparency', v)}
        />
        <Divider />
        <SectionCaption text={services.t('secShow')} trailing={services.t('trendLabel')} />
        <SortableVisibleList cfg={cfg} services={services} />
        {!writable ? (
          <div style={{ opacity: 0.7 }}>{services.t('configUnavailable')}</div>
        ) : null}
        {writeErr !== null ? (
          <div style={{ color: '#e5484d', fontSize: 10 }}>
            {services.t('writeFailed')}: {writeErr}
          </div>
        ) : null}
      </div>
    </>
  )
}
