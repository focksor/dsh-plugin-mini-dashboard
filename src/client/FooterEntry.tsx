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
import type { ClientServices } from './services.ts'
import { CompactLayout, DetailLayout, GridLayout, RailLayout } from './layouts.tsx'
import { GearPopover } from './GearPopover.tsx'

const EMPTY_LIST: { ids: readonly string[]; byId: Record<string, RowLike>; current: string | undefined } = {
  ids: [],
  byId: {},
  current: undefined,
}

export interface FooterEntryProps {
  wide: boolean
  services: ClientServices
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(Math.max(n, lo), hi)
}

/** 快照订阅 + 刷新节拍 + 速度采样 → 视图数据（悬浮窗与 rail 共用）。 */
function useDashboardView(services: ClientServices): { view: DashView; cfgSafe: ReturnType<ClientServices['getConfig']> } {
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

  const allRows = Object.values(listSnapshot.byId)
  const view = buildView(visibleRows(allRows, cfgSafe), speedRef.current.rates(), Date.now())
  return { view, cfgSafe }
}

function layoutBody(view: DashView, cfg: ReturnType<ClientServices['getConfig']>, services: ClientServices): React.ReactElement {
  if (cfg.layout === 'compact') return <CompactLayout view={view} cfg={cfg} t={services.t} />
  if (cfg.layout === 'detail') return <DetailLayout view={view} cfg={cfg} t={services.t} />
  return <GridLayout view={view} cfg={cfg} t={services.t} />
}

/**
 * sidebar.footer.action 占位：
 * - 展开态：一个「dashboard」开关 chip，点击开/关自由拖动的悬浮仪表盘；
 * - 折叠态（rail）：保持单列迷你视图（collapsedEnabled 控制）。
 */
export function FooterEntry({ wide, services }: FooterEntryProps): React.ReactElement | null {
  const sessions = services.sessions
  const cfg = useDashboardView(services).cfgSafe

  if (sessions === undefined) return null
  // 停用时仍渲染 chip（置灰），避免关闭入口后无法恢复的死锁；rail 分支维持隐藏语义。
  if (!wide && !cfg.enabled) return null
  return wide ? <DockedChip enabled={cfg.enabled} services={services} /> : <RailBranch services={services} />
}

function RailBranch({ services }: { services: ClientServices }): React.ReactElement | null {
  const { view, cfgSafe } = useDashboardView(services)
  if (!cfgSafe.collapsedEnabled) return null
  return (
    <div className="dsh-mdb-rail-wrap" style={{ display: 'flex', justifyContent: 'center', color: 'inherit', fontSize: 9, minWidth: 36, padding: '4px 2px' }}>
      <RailLayout view={view} cfg={cfgSafe} t={services.t} />
    </div>
  )
}

/** 展开态：chip 开关 + 可拖动悬浮面板。 */
function DockedChip({ services, enabled }: { services: ClientServices; enabled: boolean }): React.ReactElement {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className="dsh-mdb-chip"
        data-disabled={enabled ? undefined : 'true'}
        onClick={(e) => {
          e.stopPropagation()
          setOpen((v) => !v)
        }}
        style={{
          border: 'none',
          background: 'transparent',
          color: 'inherit',
          opacity: enabled ? 0.7 : 0.35,
          cursor: 'pointer',
          fontSize: 11,
          padding: '2px 6px',
          borderRadius: 6,
        }}
      >
        dashboard
      </button>
      {open ? <FloatWindow services={services} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

interface FreePos {
  x: number
  y: number
}

/** 自由拖动悬浮仪表盘：标题栏按下拖动，松开时把位置写回配置持久化。 */
function FloatWindow({ services, onClose }: { services: ClientServices; onClose: () => void }): React.ReactElement {
  const { view, cfgSafe } = useDashboardView(services)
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

  const floatStyle: React.CSSProperties =
    pos === null
      ? { right: 24, bottom: 140 }
      : { left: pos.x, top: pos.y }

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
        ...floatStyle,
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
      {cfgSafe.enabled ? (
        layoutBody(view, cfgSafe, services)
      ) : (
        <div style={{ opacity: 0.6, fontSize: 10, padding: '2px 0' }}>{services.t('disabledHint')}</div>
      )}
      {gearOpen ? (
        <div style={{ position: 'relative' }}>
          <GearPopover services={services} onClose={() => setGearOpen(false)} />
        </div>
      ) : null}
    </div>
  )
}
