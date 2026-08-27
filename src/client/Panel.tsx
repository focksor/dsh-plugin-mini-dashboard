import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CONFIG_DEFAULTS } from '../config.ts'
import {
  SpeedWindow,
  buildView,
  cumulativeTotals,
  visibleRows,
  type RowLike,
} from '../core/stats.ts'
import type { ClientServices } from './services.ts'
import { CompactLayout, DetailLayout, GridLayout, RailLayout } from './layouts.tsx'
import { GearPopover } from './GearPopover.tsx'

const EMPTY_LIST: { ids: readonly string[]; byId: Record<string, RowLike>; current: string | undefined } = {
  ids: [],
  byId: {},
  current: undefined,
}

export interface PanelProps {
  wide: boolean
  services: ClientServices
}

const cellStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  minWidth: 0,
}

/**
 * 侧边栏底部仪表盘。rail（wide=false）、总开关关闭、或 sessions 缺失时不渲染。
 * 数据：sessions.list 快照推送驱动；速度窗口与重渲染节拍走 services.interval。
 */
export function Panel({ wide, services }: PanelProps): React.ReactElement | null {
  const sessions = services.sessions

  const cfg = useSyncExternalStore(
    useCallback((cb: () => void) => services.subscribeConfig(cb), [services]),
    () => services.getConfig(),
    () => CONFIG_DEFAULTS,
  )
  const listSnapshot = useSyncExternalStore(
    useCallback(
      (cb: () => void) => (sessions === undefined ? () => {} : sessions.list.subscribe(cb)),
      [sessions],
    ),
    () => (sessions === undefined ? EMPTY_LIST : sessions.list.getSnapshot()),
    () => EMPTY_LIST,
  )
  const [, setTick] = useState(0)
  const [gearOpen, setGearOpen] = useState(false)
  const speedRef = useRef<SpeedWindow | null>(null)
  if (speedRef.current === null) speedRef.current = new SpeedWindow(10_000)
  const scopeKeyRef = useRef('')

  // 刷新节拍：驱动速度采样与数字重算（数据本身由推送驱动）
  useEffect(() => {
    if (!cfg.enabled) return () => {}
    return services.interval(() => setTick((x) => x + 1), cfg.refreshMs)
  }, [services, cfg.enabled, cfg.refreshMs])

  // 每个 tick 推一次累计采样；speedScope/当前会话切换时重置窗口基线
  useEffect(() => {
    const speed = speedRef.current
    if (speed === null || !cfg.enabled || sessions === undefined) return
    const scopeKey = `${cfg.speedScope}:${listSnapshot.current ?? ''}`
    if (scopeKeyRef.current !== scopeKey) {
      speed.reset()
      scopeKeyRef.current = scopeKey
    }
    const all = Object.values(listSnapshot.byId)
    let scoped = visibleRows(all, cfg)
    if (cfg.speedScope === 'current' && listSnapshot.current !== undefined) {
      scoped = visibleRows(all.filter((row) => row.id === listSnapshot.current), cfg)
    }
    const cum = cumulativeTotals(scoped)
    speed.push(Date.now(), cum.inTotal, cum.outTotal)
  })

  const allRowsForView = Object.values(listSnapshot.byId)
  const visibleForView = visibleRows(allRowsForView, cfg)
  const ratesForView = speedRef.current.rates()
  const view = buildView(visibleForView, ratesForView, Date.now())

  if (!cfg.enabled || sessions === undefined) return null
  if (!wide) {
    // 折叠 rail：默认隐藏，开启 collapsedEnabled 后显示单列迷你视图
    if (!cfg.collapsedEnabled) return null
    return (
      <div
        className="dsh-mdb-rail-wrap"
        style={{
          display: 'flex',
          justifyContent: 'center',
          color: 'inherit',
          fontSize: 9,
          minWidth: 36,
          padding: '4px 2px',
        }}
      >
        <RailLayout view={view} cfg={cfg} t={services.t} />
      </div>
    )
  }

  const body =
    cfg.layout === 'compact' ? (
      <CompactLayout view={view} cfg={cfg} t={services.t} />
    ) : cfg.layout === 'detail' ? (
      <DetailLayout view={view} cfg={cfg} t={services.t} />
    ) : (
      <GridLayout view={view} cfg={cfg} t={services.t} />
    )

  return (
    <div
      className="dsh-mdb-root"
      style={{
        position: 'relative',
        width: '100%',
        minWidth: 0,
        flex: '1 1 auto',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        padding: '6px 10px',
        margin: '0 8px',
        borderTop: '1px solid color-mix(in srgb, currentColor 12%, transparent)',
        fontSize: 12,
        color: 'inherit',
      }}
    >
      <div style={{ ...cellStyle, justifyContent: 'space-between' }}>
        <span style={{ opacity: 0.5, fontSize: 10, letterSpacing: 0.5 }}>dashboard</span>
        <button
          type="button"
          className="dsh-mdb-gear"
          aria-label={services.t('layout')}
          onClick={(e) => {
            e.stopPropagation()
            setGearOpen((v) => !v)
          }}
          style={{
            border: 'none',
            background: 'transparent',
            color: 'inherit',
            opacity: 0.55,
            cursor: services.configWritable ? 'pointer' : 'default',
            fontSize: 11,
            lineHeight: 1,
            padding: 2,
          }}
        >
          ⚙
        </button>
      </div>
      {body}
      {gearOpen ? <GearPopover services={services} onClose={() => setGearOpen(false)} /> : null}
    </div>
  )
}
