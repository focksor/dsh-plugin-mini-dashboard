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
  TextRow,
  ToggleRow,
} from './fields.tsx'

/**
 * 悬浮窗 ⚙ 弹层与「设置」页共享的完整配置表单（字段结构以设置页为准）。
 * 自订阅配置与写失败事件：表单在任何宿主里都自我保鲜，
 * GearPopover 不再依赖父级 OverlayRoot 间接重渲染。
 * 页脚三项：只读提示 → 写失败摘要（两页统一显示）→ 共享配置提示。
 */
export function ConfigForm({ services }: { services: ClientServices }): React.ReactElement {
  // 订阅配置与写失败事件，保证表单实时反映（否则停留在首帧快照表现为“不可配置”）
  const [, bump] = useState(0)
  useEffect(() => services.subscribeConfig(() => bump((x) => x + 1)), [services])
  useEffect(() => services.subscribeWriteErrors(() => bump((x) => x + 1)), [services])
  // 语言切换即时重渲染：设置页由宿主对话框渲染、不在悬浮窗刷新节拍上，
  // ⚙ 弹层虽挂在节拍内，但两处共享本表单，统一订阅 locale 一步到位。
  useEffect(() => services.subscribeLocale(() => bump((x) => x + 1)), [services])

  const cfg = services.getConfig()
  const writable = services.configWritable
  const writeErr = services.writeErrorBox.current

  return (
    <>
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
      <TextRow
        label={services.t('speedUnit')}
        value={cfg.speedUnit ?? ''}
        disabled={!writable}
        onChange={(v) => services.setConfig('speedUnit', v)}
      />
      <ToggleRow
        label={services.t('usageIncludeSubagents')}
        checked={cfg.usageIncludeSubagents}
        writable={writable}
        onChange={(v) => services.setConfig('usageIncludeSubagents', v)}
      />
      <GridColumnsRow cfg={cfg} services={services} />
      <Divider />
      <SectionCaption text={services.t('secLook')} />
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
        label={services.t('fgTransparency')}
        value={cfg.fgTransparency}
        min={0}
        max={100}
        writable={writable}
        onChange={(v) => services.setConfig('fgTransparency', v)}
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
        <div style={{ opacity: 0.7, fontSize: 11 }}>{services.t('configUnavailable')}</div>
      ) : null}
      {writeErr !== null ? (
        <div style={{ color: '#e5484d', fontSize: 11 }}>
          {services.t('writeFailed')}: {writeErr}
        </div>
      ) : null}
      <div style={{ opacity: 0.6, fontSize: 11 }}>{services.t('configHint')}</div>
    </>
  )
}
