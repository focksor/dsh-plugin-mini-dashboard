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
import { CompactLayout, DetailLayout, GridLayout } from './layouts.tsx'
import { GearPopover } from './GearPopover.tsx'

const EMPTY_LIST: { ids: readonly string[]; byId: Record<string, RowLike>; current: string | undefined } = {
  ids: [],
  byId: {},
  current: undefined,
}

/** 跨组件（设置页 ↔ 悬浮窗）共享的浮层开关。 */
const floatOpenStore = {
  open: true,
  listeners: new Set<() => void>(),
  set(v: boolean): void {
    this.open = v
    for (const l of this.listeners) l()
  },
  subscribe(cb: () => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  },
}

/** 设置页「显示悬浮窗」按钮调用。 */
export function showFloatWindow(): void {
  floatOpenStore.set(true)
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(Math.max(n, lo), hi)
}

interface FreePos {
  x: number
  y: number
}

interface FreeSize {
  w: number
  h: number | null
}

/** 共享数据钩子：快照订阅 + 刷新节拍 + 速度采样 → 视图与配置。 */
export function useDashboardView(services: ClientServices): {
  view: DashView
  cfgSafe: ReturnType<ClientServices['getConfig']>
} {
  void services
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
  const lastWindowMs = useRef<number>(-1)
  if (speedRef.current === null) {
    speedRef.current = new SpeedWindow(cfgSafe.speedIncludeReasoning ? 10_000 : 30_000)
    lastWindowMs.current = cfgSafe.speedIncludeReasoning ? 10_000 : 30_000
  } else if (lastWindowMs.current !== (cfgSafe.speedIncludeReasoning ? 10_000 : 30_000)) {
    // 开关切配置后重置窗口统计，立即切换口径
    speedRef.current = new SpeedWindow(cfgSafe.speedIncludeReasoning ? 10_000 : 30_000)
    lastWindowMs.current = cfgSafe.speedIncludeReasoning ? 10_000 : 30_000
  }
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
    let scoped = visibleRows(all)
    if (cfgSafe.speedScope === 'current' && listSnapshot.current !== undefined) {
      scoped = visibleRows(all.filter((row) => row.id === listSnapshot.current))
    }
    const cum = cumulativeTotals(scoped)
    speed.push(Date.now(), cum.inTotal, cum.outTotal)
  })

  const view = buildView(visibleRows(Object.values(listSnapshot.byId)), speedRef.current.rates(), Date.now())
  return { view, cfgSafe }
}

function layoutBody(view: DashView, cfg: ReturnType<ClientServices['getConfig']>, services: ClientServices): React.ReactElement {
  if (cfg.layout === 'compact') return <CompactLayout view={view} cfg={cfg} t={services.t} />
  if (cfg.layout === 'detail') return <DetailLayout view={view} cfg={cfg} t={services.t} />
  return <GridLayout view={view} cfg={cfg} t={services.t} />
}

/**
 * shell.overlay 常驻占位：可拖动/拉伸的悬浮仪表盘。
 * enabled=false 或用户点 × 关闭时不渲染；打开状态由 floatOpenStore 共享（设置页按钮可拉起）。
 */
export function OverlayRoot({ services }: { services: ClientServices }): React.ReactElement | null {
  const { view, cfgSafe } = useDashboardView(services)
  const open = useSyncExternalStore(
    useCallback((cb: () => void) => floatOpenStore.subscribe(cb), []),
    () => floatOpenStore.open,
    () => true,
  )

  if (!cfgSafe.enabled || !open) return null
  return <FloatWindow services={services} view={view} cfgSafe={cfgSafe} onClose={() => floatOpenStore.set(false)} />
}

/** 自由拖动 + 右下角拉伸的悬浮仪表盘；位置与尺寸持久化到配置。 */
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
  const initialSize: FreeSize = {
    w: cfgSafe.floatWidth >= 200 ? cfgSafe.floatWidth : 240,
    h: cfgSafe.floatHeight >= 120 ? cfgSafe.floatHeight : null,
  }
  const sizeRef = useRef<FreeSize>(initialSize)
  const [size, setSize] = useState<FreeSize>(initialSize)
  const posRef = useRef<FreePos | null>(pos)
  const [gearOpen, setGearOpen] = useState(false)
  const [headVisible, setHeadVisible] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{ px: number; py: number; ox: number; oy: number; moved: boolean } | null>(null)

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
      if (final === null || !final.moved) return
      const cfgNow = services.getConfig()
      let latest = posRef.current
      if (latest !== null && cfgNow.snapToEdge) {
        // 吸附到窗口边缘（左右上下），阈值内贴齐
        const th = clamp(cfgNow.snapThreshold, 4, 120)
        const wPx = ref.current?.offsetWidth ?? sizeRef.current.w
        const hPx = ref.current?.offsetHeight ?? 160
        const maxX = window.innerWidth - wPx
        const maxY = window.innerHeight - hPx
        const snapped: FreePos = { x: latest.x, y: latest.y }
        if (latest.x < th) snapped.x = 8
        else if (maxX - latest.x < th) snapped.x = Math.max(maxX - 8, 8)
        if (latest.y < th) snapped.y = 8
        else if (maxY - latest.y < th) snapped.y = Math.max(maxY - 8, 8)
        posRef.current = snapped
        setPos(snapped)
        latest = snapped
      }
      if (latest !== null) {
        services.setConfig('posX', Math.round(latest.x))
        services.setConfig('posY', Math.round(latest.y))
      }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }


  // 双层透明度（% 语义=透明程度）：背景层控制模糊/染色强度，前景层控制指标内容
  const bgT = clamp(cfgSafe.bgTransparency, 0, 100) / 100
  const fgT = clamp(cfgSafe.fgTransparency, 0, 100) / 100
  const glassVisible = gearOpen ? Math.max(1 - bgT, 0.9) : 1 - bgT
  const contentOpacity = gearOpen ? Math.max(1 - fgT, 0.9) : 1 - fgT
  const blurPx = Math.round(4 + 16 * glassVisible)
  const tintPct = Math.round(6 * glassVisible)
  const resizeHandleStyleBase: React.CSSProperties = {
    position: 'absolute',
    zIndex: 7,
  }

  /** axis：x=右缘横调宽，y=下缘竖调高，xy=右下角同时；基于 mousedown 起点的绝对增量 */
  const startResize = (axis: 'x' | 'y' | 'xy') => (e: React.MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    const start = {
      mx: e.clientX,
      my: e.clientY,
      w: size.w,
      h: size.h ?? Math.max(Math.round(sizeRef.current.h ?? 160), 160),
    }
    let moved = false

    const onMove = (ev: MouseEvent): void => {
      moved = true
      const n: FreeSize = {
        w: axis === 'y' ? Math.round(start.w) : clamp(Math.round(start.w + ev.clientX - start.mx), 200, Math.max(window.innerWidth - 40, 240)),
        h: axis === 'x' ? (sizeRef.current.h ?? Math.round(start.h)) : clamp(Math.round(start.h + ev.clientY - start.my), 120, Math.max(window.innerHeight - 40, 160)),
      }
      sizeRef.current = n
      setSize(n)
    }
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      if (!moved) return
      services.setConfig('floatWidth', Math.round(sizeRef.current.w))
      if (sizeRef.current.h !== null && sizeRef.current.h >= 120) {
        services.setConfig('floatHeight', Math.round(sizeRef.current.h))
      }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  return (
    <div
      ref={ref}
      className="dsh-mdb-float"
      style={{
        position: 'fixed',
        zIndex: 50,
        width: size.w,
        height: size.h ?? undefined,
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        padding: 8,
        borderRadius: 10,
        border: '1px solid color-mix(in srgb, CanvasText 18%, transparent)',
        color: 'CanvasText',
        boxShadow: '0 10px 32px rgba(0,0,0,0.28)',
        fontSize: 12,
        ...(pos === null ? { right: 24, bottom: 140 } : { left: pos.x, top: pos.y }),
      }}
      onClick={(e) => e.stopPropagation()}
      onMouseEnter={() => setHeadVisible(true)}
      onMouseLeave={() => setHeadVisible(gearOpen)}
    >
      {/* 背景玻璃层：backdrop blur + 染色，强度随 bgTransparency */}
      <div
        aria-hidden
        className="dsh-mdb-glass"
        style={{
          position: 'absolute',
          inset: 0,
          borderRadius: 10,
          pointerEvents: 'none',
          zIndex: 0,
          background: `color-mix(in srgb, CanvasText ${tintPct}%, transparent)`,
          backdropFilter: `blur(${blurPx}px) saturate(150%)`,
          WebkitBackdropFilter: `blur(${blurPx}px) saturate(150%)`,
        }}
      />
      {/* 前景内容层 */}
      <div
        className="dsh-mdb-content"
        style={{
          position: 'relative',
          zIndex: 1,
          display: 'flex',
          flexDirection: 'column',
          flex: 1,
          minHeight: 0,
          gap: 4,
          opacity: contentOpacity,
        }}
      >
        <div
          className="dsh-mdb-head dsh-mdb-drag"
          onMouseDown={startDrag}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            cursor: 'move',
            userSelect: 'none',
                opacity: headVisible || gearOpen ? 1 : 0,
            transition: 'opacity .15s ease',
          }}
        >
          <span style={{ flex: 1, opacity: 0.65, fontSize: 10, letterSpacing: 0.5 }}>dashboard</span>
          <button
            type="button"
            aria-label="settings"
            onClick={(ev) => {
              ev.stopPropagation()
              setGearOpen((v) => !v)
            }}
            style={{ border: 'none', background: 'transparent', color: 'inherit', opacity: 0.6, cursor: 'pointer', padding: 2, fontSize: 11, lineHeight: 1 }}
          >
            ⚙
          </button>
          <button
            type="button"
            aria-label="close"
            onClick={(ev) => {
              ev.stopPropagation()
              onClose()
            }}
            style={{ border: 'none', background: 'transparent', color: 'inherit', opacity: 0.6, cursor: 'pointer', padding: 2, fontSize: 11, lineHeight: 1 }}
          >
            ×
          </button>
        </div>
        <div style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
          {layoutBody(view, cfgSafe, services)}
        </div>
      </div>
      {gearOpen ? <GearPopover services={services} onClose={() => setGearOpen(false)} /> : null}
      {/* 三向拉伸：下缘 / 右缘 / 右下角 */}
      <div
        aria-label="resize-y"
        onMouseDown={startResize('y')}
        style={{ ...resizeHandleStyleBase, left: 16, right: 16, bottom: 0, height: 8, cursor: 'ns-resize' }}
      />
      <div
        aria-label="resize-x"
        onMouseDown={startResize('x')}
        style={{ ...resizeHandleStyleBase, top: 14, bottom: 14, right: 0, width: 8, cursor: 'ew-resize' }}
      />
      <div
        aria-label="resize-xy"
        onMouseDown={startResize('xy')}
        style={{
          ...resizeHandleStyleBase,
          right: 0,
          bottom: 0,
          width: 18,
          height: 18,
          cursor: 'nwse-resize',
          borderTopLeftRadius: 8,
        }}
      />
    </div>
  )
}
