import React, { useEffect, useState } from 'react'
import type { ClientServices } from './services.ts'
import {
  Divider,
  GridColumnsRow,
  REFRESH_CHOICES,
  SelectRow,
  SliderRow,
  SortableVisibleList,
  ToggleRow,
} from './fields.tsx'

export interface GearPopoverProps {
  services: ClientServices
  onClose: () => void
}

/** 面板内迷你配置浮层：与内置设置页写同一命名空间。不可写时只读提示。 */
export function GearPopover({ services, onClose }: GearPopoverProps): React.ReactElement {
  const cfg = services.getConfig()
  const writable = services.configWritable
  // 写失败不改变配置快照（React 会 bailout），需要独立通道驱动本组件重渲染
  const [writeErr, setWriteErr] = useState<string | null>(services.writeErrorBox.current)
  useEffect(
    () => services.subscribeWriteErrors(() => setWriteErr(services.writeErrorBox.current)),
    [services],
  )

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
          left: 0,
          right: 0,
          top: 30,
          zIndex: 60,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          width: 'auto',
          maxHeight: '100%',
          overflowY: 'auto',
          padding: 10,
          borderRadius: 8,
          border: '1px solid color-mix(in srgb, currentColor 20%, transparent)',
          /* 不透明系统底色，保证任何主题下可读 */
          background: 'Canvas',
          color: 'CanvasText',
          boxShadow: '0 6px 24px rgba(0,0,0,0.35)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <ToggleRow
          label={services.t('master')}
          checked={cfg.enabled}
          writable={writable}
          onChange={(v) => services.setConfig('enabled', v)}
        />
        <Divider />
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
          label={services.t('cacheSplit')}
          checked={cfg.cacheSplit}
          writable={writable}
          onChange={(v) => services.setConfig('cacheSplit', v)}
        />
        <Divider />
        <SortableVisibleList cfg={cfg} services={services} />
        <GridColumnsRow cfg={cfg} services={services} />
        <ToggleRow
          label={services.t('speedIncludeThinking')}
          checked={cfg.speedIncludeReasoning}
          writable={writable}
          onChange={(v) => services.setConfig('speedIncludeReasoning', v)}
        />
        <SliderRow
          label={services.t('bgTransparency')}
          value={cfg.bgTransparency}
          min={0}
          max={40}
          writable={writable}
          onChange={(v) => services.setConfig('bgTransparency', v)}
        />
        <SliderRow
          label={services.t('fgTransparency')}
          value={cfg.fgTransparency}
          min={0}
          max={40}
          writable={writable}
          onChange={(v) => services.setConfig('fgTransparency', v)}
        />
        <Divider />
                {!writable ? (
          <div style={{ opacity: 0.7 }}>{services.t('configUnavailable')}</div>
        ) : null}
        {writeErr !== null ? (
          <div style={{ color: '#e5484d', fontSize: 10 }}>
            {services.t('writeFailed')}: {writeErr}
          </div>
        ) : null}
        <div style={{ opacity: 0.6, fontSize: 10 }}>{services.t('configHint')}</div>
      </div>
    </>
  )
}
