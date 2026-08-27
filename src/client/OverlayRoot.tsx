import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CONFIG_DEFAULTS } from '../config.ts'
import {
  SpeedWindow,
  buildView,
  cumulativeTotals,
  visibleRows,
  type DashView,
  type RowLike,
} from '../core/stats.ts'
import type { ClientServices, SessionsFace } from './services.ts'
import { CompactLayout, DetailLayout, GridLayout, RailLayout } from './layouts.tsx'
import { GearPopover } from './GearPopover.tsx'

const EMPTY_LIST: { ids: readonly string[]; byId: Record<string, RowLike>; current: string | undefined } = {
  ids: [],
  byId: {},
  current: undefined,
}

/** 共享数据钩子：快照订阅 + 刷新节拍 + 速度采样 → 视图与配置。 */
export function useDashboardView(services: ClientServices): {
  view: DashView
  cfgSafe: ReturnType<ClientServices['getConfig']>
  sessions: SessionsFace | undefined
} {
  const sessions = services.sessions
  const cfgSafe = useSyncExternalStore(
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
  const speedRef = useRef<SpeedWindow | null>(null)
  if (speedRef.current === null) speedRef.current = new SpeedWindow(10_000)
  const scopeKeyRef = useRef('')

  useEffect(() => {
    if (!cfgSafe.enabled) return () => {}
    return services.interval(() => setTick((x) => x + 1), cfgSafe.refreshMs)
  }, [services, cfgSafe.enabled, cfgSafe.refreshMs])

  useEffect(() => {
    const speed = speedRef.current
    if (speed === null || !cfgSafe.enabled || sessions === undefined) return
    const scopeKey = `${cfgSafe.speedScope}:${listSnapshot.current ?? ''}`
    if (scopeKeyRef.current !== scopeKey) {
      speed.reset()
      scopeKeyRef.current = scopeKey
    }
    const all = Object.values(listSnapshot.byId)
    let scoped = visibleRows(all, cfgSafe)
    if (cfgSafe.speedScope === 'current' && listSnapshot.current !== undefined) {
      scoped = visibleRows(all.filter((row) => row.id === listSnapshot.current), cfgSafe)
    }
    const cum = cumulativeTotals(scoped)
    speed.push(Date.now(), cum.inTotal, cum.outTotal)
  })

  const view = buildView(visibleRows(Object.values(listSnapshot.byId), cfgSafe), speedRef.current.rates(), Date.now())
  return { view, cfgSafe, sessions }
}

function layoutBody(view: DashView, cfg: ReturnType<ClientServices['getConfig']>, services: ClientServices): React.ReactElement {
  if (cfg.layout === 'compact') return <CompactLayout view={view} cfg={cfg} t={services.t} />
  if (cfg.layout === 'detail') return <DetailLayout view={view} cfg={cfg} t={services.t} />
  return <GridLayout view={view} cfg={cfg} t={services.t} />
}

/**
 * shell.overlay 常驻占位：屏幕右缘竖排启动 Tab + 可拖动悬浮仪表盘。
 * enabled=false 时悬浮窗隐藏，Tab 置灰仍可点击一键恢复。
 */
export function OverlayRoot({ services }: { services: ClientServices }): React.ReactElement {
  const { view, cfgSafe } = useDashboardView(services)
  const [open, setOpen] = useState(true)

  const openFloat = (): void => {
    if (!cfgSafe.enabled) {
      services.setConfig('enabled', true)
      setOpen(true)
      return
    }
    setOpen((v) => !v)
  }

  return (
    <>
      <button
        type="button"
        className="dsh-mdb-tab"
        data-disabled={cfgSafe.enabled ? undefined : 'true'}
        title={cfgSafe.enabled ? 'dashboard' : services.t('disabledHint')}
        onClick={(e) => {
          e.stopPropagation()
          openFloat()
        }}
        style={{
          position: 'fixed',
          right: 0,
          top: '40%',
          zIndex: 49,
          writingMode: 'vertical-rl',
          border: '1px solid color-mix(in srgb, CanvasText 18%, transparent)',
          borderRight: 'none',
          borderRadius: '8px 0 0 8px',
          background: 'Canvas',
          color: 'CanvasText',
          opacity: cfgSafe.enabled ? 0.75 : 0.4,
          cursor: 'pointer',
          fontSize: 11,
          padding: '10px 3px',
          letterSpacing: 1,
        }}
      >
        dashboard
      </button>
      {cfgSafe.enabled && open ? <FloatWindow services={services} view={view} cfgSafe={cfgSafe} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

interface FreePos {
  x: number
  y: number
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(Math.max(n, lo), hi)
}

/** 自由拖动悬浮仪表盘；配置浮层打开期间本窗透明度不低于 0.9 保证可读。 */
export function FloatWindow({
  services,
  view,
  cfgSafe,
  onClose,
}: {
  services: ClientServices
  view: DashView
  cfgSafe: ReturnType<ClientServices['getConfig']>
  onClose: () => void
}): React.ReactElement {
  const [pos, setPos] = useState<FreePos | null>(
    cfgSafe.posX >= 0 && cfgSafe.posY >= 0 ? { x: cfgSafe.posX, y: cfgSafe.posY } : null,
  )
  const [gearOpen, setGearOpen] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{ px: number; py: number; ox: number; oy: number; moved: boolean } | null>(null)
  const posRef = useRef<FreePos | null>(pos)

  const startDrag = (e: React.MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    const rect = ref.current?.getBoundingClientRect()
    const base = pos ?? { x: rect?.left ?? window.innerWidth - 260, y: rect?.top ?? 140 }
    dragRef.current = { px: e.clientX, py: e.clientY, ox: base.x, oy: base.y, moved: false }
    posRef.current = base
    setPos(base)

    const onMove = (ev: MouseEvent): void => {
      const d = dragRef.current
      if (d === null) return
      d.moved = true
      const next = {
        x: clamp(d.ox + ev.clientX - d.px, 4, Math.max(window.innerWidth - 90, 90)),
        y: clamp(d.oy + ev.clientY - d.py, 4, Math.max(window.innerHeight - 60, 60)),
      }
      posRef.current = next
      setPos(next)
    }
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      const final = dragRef.current
      dragRef.current = null
      const latest = posRef.current
      if (final !== null && final.moved && latest !== null) {
        services.setConfig('posX', Math.round(latest.x))
        services.setConfig('posY', Math.round(latest.y))
      }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const rawOpacity = clamp(cfgSafe.floatOpacity / 100, 0.6, 1)
  const effectiveOpacity = gearOpen ? Math.max(rawOpacity, 0.9) : rawOpacity

  return (
    <div
      ref={ref}
      className="dsh-mdb-float"
      style={{
        position: 'fixed',
        zIndex: 50,
        width: 240,
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        padding: 8,
        borderRadius: 10,
        border: '1px solid color-mix(in srgb, CanvasText 22%, transparent)',
        background: 'Canvas',
        color: 'CanvasText',
        boxShadow: '0 10px 32px rgba(0,0,0,0.35)',
        fontSize: 12,
        opacity: effectiveOpacity,
        ...(pos === null ? { right: 24, bottom: 140 } : { left: pos.x, top: pos.y }),
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="dsh-mdb-drag"
        onMouseDown={startDrag}
        style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'move', userSelect: 'none' }}
      >
        <span style={{ flex: 1, opacity: 0.65, fontSize: 10, letterSpacing: 0.5 }}>dashboard</span>
        <button
          type="button"
          aria-label="settings"
          onClick={(e) => {
            e.stopPropagation()
            setGearOpen((v) => !v)
          }}
          style={{ border: 'none', background: 'transparent', color: 'inherit', opacity: 0.6, cursor: 'pointer', padding: 2, fontSize: 11, lineHeight: 1 }}
        >
          ⚙
        </button>
        <button
          type="button"
          aria-label="close"
          onClick={(e) => {
            e.stopPropagation()
            onClose()
          }}
          style={{ border: 'none', background: 'transparent', color: 'inherit', opacity: 0.6, cursor: 'pointer', padding: 2, fontSize: 11, lineHeight: 1 }}
        >
          ×
        </button>
      </div>
      {layoutBody(view, cfgSafe, services)}
      {gearOpen ? (
        <div style={{ position: 'relative' }}>
          <GearPopover services={services} onClose={() => setGearOpen(false)} />
        </div>
      ) : null}
    </div>
  )
}
