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
  const wantWindowMs = (): number => (cfgSafe.speedIncludeReasoning ? 10_000 : 30_000)
  if (speedRef.current === null || lastWindowMs.current !== wantWindowMs()) {
    speedRef.current = new SpeedWindow(wantWindowMs())
    lastWindowMs.current = wantWindowMs()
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

/**
 * shell.overlay 常驻占位：可拖动、可拉伸的悬浮仪表盘。
 * 标题栏为独立徽标（绝对定位悬于卡外），隐藏时不占据任何布局高度。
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

/** 悬浮窗本体：玻璃层 + 指标内容卡（独立盒子）+ 独立标题徽标 + 自绘三向拉伸。 */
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
  const initW = cfgSafe.floatWidth >= 200 ? cfgSafe.floatWidth : 240
  const initH = cfgSafe.floatHeight >= 120 ? cfgSafe.floatHeight : null
  const [size, setSize] = useState<FreeSize>({ w: initW, h: initH })
  const sizeRef = useRef<FreeSize>(size)
  const setSizeBoth = (n: FreeSize): void => {
    sizeRef.current = n
    setSize(n)
  }
  const posRef = useRef<FreePos | null>(pos)
  const [gearOpen, setGearOpen] = useState(false)
  const [headVisible, setHeadVisible] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)
  const headRef = useRef<HTMLDivElement | null>(null)
  const handleYRef = useRef<HTMLDivElement | null>(null)
  const handleXRef = useRef<HTMLDivElement | null>(null)
  const handleXYRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<{ px: number; py: number; ox: number; oy: number; moved: boolean } | null>(null)

  /** 拖动移动整窗；释放时按配置吸附边缘并持久化坐标。 */
  const startDrag = (e: MouseEvent): void => {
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
      if (dragRef.current === null) return
      const moved = dragRef.current.moved
      dragRef.current = null
      if (!moved) return
      const cfgNow = services.getConfig()
      let latest = posRef.current
      if (latest !== null && cfgNow.snapToEdge) {
        const th = clamp(cfgNow.snapThreshold, 4, 120)
        const wPx = ref.current?.offsetWidth ?? 240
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

  /** 拉伸：axis x=右缘调宽，y=下缘调高，xy=右下角双向。起点=按下时刻的状态尺寸。 */
  const makeResizeHandler =
    (axis: 'x' | 'y' | 'xy') =>
    (e: Event): void => {
      e.preventDefault()
      e.stopPropagation()
      const mse = e as unknown as MouseEvent
      const start = {
        mx: mse.clientX,
        my: mse.clientY,
        w: sizeRef.current.w,
        h: sizeRef.current.h ?? Math.max(initH === null ? 160 : initH, 160),
      }
      let moved = false

      const onMove = (ev: MouseEvent): void => {
        moved = true
        const n: FreeSize = {
          w: axis === 'y' ? Math.round(start.w) : clamp(Math.round(start.w + ev.clientX - start.mx), 200, Math.max(window.innerWidth - 40, 240)),
          h:
            axis === 'x'
              ? sizeRef.current.h
              : clamp(Math.round(start.h + ev.clientY - start.my), 120, Math.max(window.innerHeight - 40, 160)),
        }
        setSizeBoth(n)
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

  // 三向手柄原生直接绑定（绕过合成事件分派的任何环境差异）
  useEffect(() => {
    const binds: Array<[HTMLDivElement | null, 'x' | 'y' | 'xy']> = [
      [handleYRef.current, 'y'],
      [handleXRef.current, 'x'],
      [handleXYRef.current, 'xy'],
    ]
    const disposers: Array<() => void> = []
    for (const [el, axis] of binds) {
      if (el === null) continue
      const handler = makeResizeHandler(axis)
      el.addEventListener('mousedown', handler)
      disposers.push(() => el.removeEventListener('mousedown', handler))
    }
    // 标题徽标同样原生绑定，保证拖动路径一致
    const headEl = headRef.current
    if (headEl !== null) {
      headEl.addEventListener('mousedown', startDrag)
      disposers.push(() => headEl.removeEventListener('mousedown', startDrag))
    }
    return () => {
      for (const d of disposers) d()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 双层透明度：背景层控制模糊/染色强度，前景层控制指标内容；配置期抬升保证可读
  const bgT = clamp(cfgSafe.bgTransparency, 0, 100) / 100
  const fgT = clamp(cfgSafe.fgTransparency, 0, 100) / 100
  const glassVisible = gearOpen ? Math.max(1 - bgT, 0.9) : 1 - bgT
  const contentOpacity = gearOpen ? Math.max(1 - fgT, 0.9) : 1 - fgT
  const blurPx = Math.round(2 + 16 * glassVisible)
  const tintPct = Math.round(6 * glassVisible)
  const headShown = headVisible || gearOpen

  return (
    <div
      ref={ref}
      className="dsh-mdb-float"
      style={{
        position: 'fixed',
        zIndex: 50,
        width: size.w,
        height: size.h !== null ? size.h : undefined,
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        padding: 8,
        borderRadius: 10,
        border: '1px solid color-mix(in srgb, CanvasText 18%, transparent)',
        color: 'CanvasText',
        boxShadow: '0 10px 32px rgba(0,0,0,0.28)',
        fontSize: 12,
        minWidth: 200,
        minHeight: 120,
        ...(pos === null ? { right: 24, bottom: 140 } : { left: pos.x, top: pos.y }),
      }}
      onClick={(e) => e.stopPropagation()}
      onMouseEnter={() => setHeadVisible(true)}
      onMouseLeave={() => setHeadVisible(gearOpen)}
    >
      {/* 玻璃背景层：与下层应用同步 */}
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
      {/* 指标内容卡（独立盒子） */}
      <div
        className="dsh-mdb-content"
        style={{
          position: 'relative',
          zIndex: 1,
          display: 'flex',
          flexDirection: 'column',
          flex: 1,
          minHeight: 0,
          height: '100%',
          opacity: contentOpacity,
        }}
      >
        <div style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>{layoutBody(view, cfgSafe, services)}</div>
      </div>
      {/* 独立标题徽标：拖动移动、⚙ 配置、× 关闭；hover 浮现不占高度 */}
      <div
        ref={headRef}
        className="dsh-mdb-head dsh-mdb-drag"
        style={{
          position: 'absolute',
          top: -12,
          left: 10,
          right: 40,
          zIndex: 30,
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          cursor: 'move',
          userSelect: 'none',
          padding: '3px 8px',
          borderRadius: 999,
          border: '1px solid color-mix(in srgb, CanvasText 20%, transparent)',
          background: 'color-mix(in srgb, Canvas 85%, CanvasText)',
          opacity: headShown ? 1 : 0,
          pointerEvents: headShown ? 'auto' : 'none',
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
      {gearOpen ? <GearPopover services={services} onClose={() => setGearOpen(false)} /> : null}
      {/* 三向拉伸热区（视觉纹样仅 hover 时显示） */}
      <div
        aria-label="resize-y"
        ref={handleYRef}
        style={{ ...handleBase(headShown), left: 16, right: 16, bottom: 0, height: 8, cursor: 'ns-resize' }}
      />
      <div
        aria-label="resize-x"
        ref={handleXRef}
        style={{ ...handleBase(headShown), top: 14, bottom: 14, right: 0, width: 8, cursor: 'ew-resize' }}
      />
      <div
        aria-label="resize-xy"
        ref={handleXYRef}
        style={{
          ...handleBase(headShown),
          right: 0,
          bottom: 0,
          width: 18,
          height: 18,
          cursor: 'nwse-resize',
          backgroundImage:
            'linear-gradient(135deg, transparent 0 55%, color-mix(in srgb, CanvasText 35%, transparent) 55% 65%, transparent 65% 75%, color-mix(in srgb, CanvasText 35%, transparent) 75% 85%, transparent 85%)',
        }}
      />
    </div>
  )
}

/** 手柄通用样式：透明占位 + hover 时轻微可见。 */
function handleBase(active: boolean): React.CSSProperties {
  return {
    position: 'absolute',
    zIndex: 7,
    opacity: active ? 0.9 : 0,
    transition: 'opacity .15s ease',
  }
}
