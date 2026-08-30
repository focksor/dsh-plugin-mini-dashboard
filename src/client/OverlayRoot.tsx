import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { CONFIG_DEFAULTS } from '../config.ts'
import type { MiniDashboardConfig } from '../config.ts'
import {
  CHARS_PER_TOKEN,
  SpeedWindow,
  StreamPaceMeter,
  buildView,
  cumulativeTotals,
  hasDailyUsage,
  needsDailyUsageBackfill,
  streamChars,
  subagentDescendantActivity,
  sumTodayUsage,
  visibleRows,
  type DashView,
  type RowLike,
} from '../core/stats.ts'
import { TrendBuffer, viewSample } from '../core/trend.ts'
import { clampFloatSize, clampPosToViewport } from '../core/position.ts'
import type { ClientServices } from './services.ts'
import { IDLE_GIT } from './gitStatus.ts'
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

/** 冷会话 dailyUsage 覆盖补齐的重拉节奏与上限：5s × 30 次 ≈ 回填完成的最长等待窗。 */
const BACKFILL_NUDGE_INTERVAL_MS = 5_000
const BACKFILL_NUDGE_MAX = 30

interface FreePos {
  x: number
  y: number
}

interface FreeSize {
  w: number
  h: number | null
}

/** 共享数据钩子：刷新节拍（含速度采样）→ 视图、配置与趋势缓冲。 */
export function useDashboardView(services: ClientServices): {
  view: DashView
  cfgSafe: ReturnType<ClientServices['getConfig']>
  trends: TrendBuffer
} {
  const sessions = services.sessions
  // 语言切换即时重渲染：宿主 locale 快照修订号作为 uSES 值。悬浮窗文案
  // 不能依赖刷新节拍——长间隔（30s）或面板停用（节拍 effect 提前返回）时
  // 语言切换也要立即生效，而不是等下一拍才换文案。
  useSyncExternalStore(
    useCallback((cb: () => void) => services.subscribeLocale(cb), [services]),
    () => services.getLocaleRevision(),
  )
  const cfgSafe = useSyncExternalStore(
    useCallback((cb: () => void) => services.subscribeConfig(cb), [services]),
    () => services.getConfig(),
    () => CONFIG_DEFAULTS,
  )
  // 会话列表是推送数据源：宿主每收到一条消息帧就 notify 订阅者。设计契约要求
  // 「React 以 refreshMs 为节拍重渲染；间隔只影响渲染节流与速度采样平滑度」，
  // 因此列表订阅绝不进 React 状态 —— 否则悬浮窗速度会随消息帧高频抖动。
  // 这里只在渲染期直读最新快照，重渲染一律由下方节拍 interval 驱动。
  const list = sessions === undefined ? EMPTY_LIST : sessions.list.getSnapshot()
  // 活跃口径对齐 web UI 侧边栏（sessionVisible + runningSubagentCount）：
  // 归档行在侧边栏不可见即不计（workspace registry 的 archivedSessionIds，
  // 与 sessions.list 同一渲染期直读契约，不进 React 状态、不订阅）；父会话
  // 自身空闲但子代理后代在跑的，与侧边栏状态灯一样计为活跃。
  const allRows = Object.values(list.byId)
  const archivedIds = new Set(services.workspaces?.list.getSnapshot().archivedSessionIds ?? [])
  const descendantRunning = subagentDescendantActivity(allRows)
  // git 指标流：uSES 订阅推送快照（不依赖刷新节拍）；目标（当前会话/启用态/
  // 间隔）变化经 setTarget 重建 EventSource。三项 git 指标全隐藏时不建流。
  // 位置注：必须在 `list` 声明之后 —— effect deps 求值 `list.current`，
  // brief 原文插在 cfgSafe uSES 之后会触发 TDZ（jsdom 冒烟已裁决）。
  const gitVisible = cfgSafe.gitBranchVisible || cfgSafe.gitChangesVisible || cfgSafe.gitStatusVisible
  useSyncExternalStore(
    useCallback((cb: () => void) => services.git.subscribe(cb), [services]),
    () => services.git.getSnapshot(),
    () => IDLE_GIT,
  )
  useEffect(() => {
    services.git.setTarget(list.current, cfgSafe.enabled && gitVisible, cfgSafe.refreshMs)
    return () => {
      // 卸载兜底：依赖变更路径上 setTarget 本就会重建流，这里多一次幂等关闭无害
      services.git.setTarget(undefined, false, cfgSafe.refreshMs)
    }
  }, [services, list.current, cfgSafe.enabled, gitVisible, cfgSafe.refreshMs])
  const [, setTick] = useState(0)
  const speedRef = useRef<SpeedWindow | null>(null)
  /** 流式估算窗口：provider usage 在请求结束才到达，思考/生成期间用客户端可见的
   *  partial 字符增长（DSH 固定密度 4 char ≈ 1 token）补足实时输出速度。 */
  const streamSpeedRef = useRef<SpeedWindow | null>(null)
  const streamMeterRef = useRef<StreamPaceMeter | null>(null)
  if (streamMeterRef.current === null) streamMeterRef.current = new StreamPaceMeter()
  // 趋势序列缓冲：仅内存；跨 bundle 按结构使用
  const bufRef = useRef<TrendBuffer | null>(null)
  if (bufRef.current === null) bufRef.current = new TrendBuffer()
  const lastPushAtRef = useRef(Number.NEGATIVE_INFINITY)
  const latestViewRef = useRef<DashView | null>(null)
  const lastWindowMs = useRef<number>(-1)
  const wantWindowMs = (): number => (cfgSafe.speedIncludeReasoning ? 10_000 : 30_000)
  const includeReasoningRef = useRef(cfgSafe.speedIncludeReasoning)
  includeReasoningRef.current = cfgSafe.speedIncludeReasoning
  if (speedRef.current === null || lastWindowMs.current !== wantWindowMs()) {
    speedRef.current = new SpeedWindow(wantWindowMs())
    // 窗口尺寸随「包含思考」开关变化 = 字符口径变化：重建窗口并重立字符基线
    streamSpeedRef.current = new SpeedWindow(wantWindowMs())
    streamMeterRef.current.reset()
    lastWindowMs.current = wantWindowMs()
  }
  const scopeKeyRef = useRef('')
  const liveSidRef = useRef<string | undefined>(undefined)

  /** 节拍闸门：只有 interval 到点的渲染才允许采样。配置变更等节拍外
   *  渲染照常进行（吸收新样式），但不往速度窗口注入样本。 */
  const beatDueRef = useRef(true)

  useEffect(() => {
    if (!cfgSafe.enabled) return () => {}
    return services.interval(() => {
      beatDueRef.current = true
      setTick((x) => x + 1)
    }, cfgSafe.refreshMs)
  }, [services, cfgSafe.enabled, cfgSafe.refreshMs])

  // 冷会话 dailyUsage 覆盖补齐：宿主回填（注册投影后沿 cold-read 阶梯写回缓存）
  // 是异步的，本页首拉列表时未回填的冷会话行仍缺 dailyUsage —— 今日口径对这些行
  // 计 0。这里以有限节奏触发 sessions.refresh() 全量重拉，把逐步写回的行收进
  // 快照；所有行就位（或达上限 / 服务无 refresh 方法）即自清，退化为无操作。
  // 无投影 seam（整集合无 projectionValues）时同样不触发：那是 legacy 口径的世界。
  useEffect(() => {
    if (!cfgSafe.enabled) return undefined
    const sessions = services.sessions
    const refresh = sessions?.refresh
    if (sessions === undefined || typeof refresh !== 'function') return undefined
    let nudges = 0
    let disposer: (() => void) | null = null
    const tick = (): void => {
      if (disposer === null) return
      const rows = Object.values(sessions.list.getSnapshot().byId)
      if (!needsDailyUsageBackfill(rows) || nudges >= BACKFILL_NUDGE_MAX) {
        disposer()
        disposer = null
        return
      }
      nudges++
      try {
        refresh.call(sessions)
      } catch {
        // 单次重拉失败不致命：下一拍再试，直到上限
      }
    }
    disposer = services.interval(tick, BACKFILL_NUDGE_INTERVAL_MS)
    return () => {
      disposer?.()
      disposer = null
    }
  }, [services, cfgSafe.enabled])

  // 速度采样在渲染体内同步完成（先推样本、后组视图）：若放进提交后的
  // effect，本拍增量要到下一拍才可见，速度显示永远滞后一个刷新周期。
  // 契约：每个刷新 tick 恰好推一次；挂载首拍先立基线。
  if (cfgSafe.enabled && sessions !== undefined && beatDueRef.current) {
    beatDueRef.current = false
    const speed = speedRef.current
    if (speed !== null) {
      const scopeKey = `${cfgSafe.speedScope}:${list.current ?? ''}`
      if (scopeKeyRef.current !== scopeKey) {
        speed.reset()
        scopeKeyRef.current = scopeKey
      }
      const all = allRows
      let scoped = visibleRows(all, archivedIds)
      if (cfgSafe.speedScope === 'current' && list.current !== undefined) {
        scoped = visibleRows(all.filter((row) => row.id === list.current), archivedIds)
      }
      const cum = cumulativeTotals(scoped)
      speed.push(Date.now(), cum.inTotal, cum.outTotal)
      // 流式窗口与主窗口同节拍补采样：驱动空闲衰减与估算刷新（无增量时速率归零）
      const streamSpeed = streamSpeedRef.current
      const meter = streamMeterRef.current
      if (streamSpeed !== null && meter !== null) {
        const partial = services.getLivePartial?.(list.current) ?? null
        streamSpeed.push(Date.now(), 0, meter.observe(streamChars(partial, includeReasoningRef.current)))
      }
    }

    // 趋势采样：跟随渲染节拍、严格按 refreshMs 节流；视图未就绪的首拍跳过且不推进节流基线
    const tNow = Date.now()
    const pendingView = latestViewRef.current
    if (
      cfgSafe.enabled &&
      sessions !== undefined &&
      pendingView !== null &&
      tNow - lastPushAtRef.current >= cfgSafe.refreshMs
    ) {
      lastPushAtRef.current = tNow
      bufRef.current?.push(tNow, viewSample(pendingView))
    }
  }

  // 实时流订阅：chunk 到达即采样（只写 refs 不触发渲染；重渲染由刷新节拍驱动）
  useEffect(() => {
    if (!cfgSafe.enabled) return undefined
    const subscribeLive = services.subscribeLive
    if (typeof subscribeLive !== 'function') return undefined
    const sid = list.current
    if (liveSidRef.current !== sid) {
      liveSidRef.current = sid
      streamMeterRef.current?.reset()
      streamSpeedRef.current?.reset()
    }
    const sample = (): void => {
      const streamSpeed = streamSpeedRef.current
      const meter = streamMeterRef.current
      if (streamSpeed === null || meter === null) return
      const partial = services.getLivePartial?.(sid) ?? null
      streamSpeed.push(Date.now(), 0, meter.observe(streamChars(partial, includeReasoningRef.current)))
    }
    sample()
    return subscribeLive.call(services, sid, sample)
  }, [services, cfgSafe.enabled, list.current])

  // 输出速度取双通道较大者：思考/生成中来自流式估算，步进爆发来自 provider 口径差分
  const rates = speedRef.current.rates()
  const estOutPerSec = (streamSpeedRef.current?.rates().outPerSec ?? 0) / CHARS_PER_TOKEN
  const nowMs = Date.now()
  // 今日用量优先走 dailyUsage 槽位口径（真正的当日用量，含/不含子代理可配）；
  // 宿主半区未注册投影（整集合无该键）时回退 legacy：今日活跃行 × 全生命周期桶。
  const todayUsage = hasDailyUsage(allRows)
    ? sumTodayUsage(allRows, nowMs, cfgSafe.usageIncludeSubagents)
    : undefined
  const gitSnap = services.git.getSnapshot()
  const view: DashView = {
    ...buildView(
      visibleRows(allRows, archivedIds),
      { inPerSec: rates.inPerSec, outPerSec: Math.max(rates.outPerSec, estOutPerSec) },
      nowMs,
      descendantRunning,
      todayUsage,
    ),
    // 仅有 live 快照才渲染；断连即回 —（宿主重连后首拍回放，闪烁一个重连周期）。
    gitBranch: gitSnap.status === 'live' && gitSnap.repo ? gitSnap.branch : null,
    gitChanges: gitSnap.status === 'live' && gitSnap.repo
      ? { files: gitSnap.files, additions: gitSnap.additions, deletions: gitSnap.deletions }
      : null,
  }
  latestViewRef.current = view
  return { view, cfgSafe, trends: bufRef.current! }
}

function layoutBody(view: DashView, cfg: MiniDashboardConfig, services: ClientServices, buf?: TrendBuffer, fillV?: boolean): React.ReactElement {
  const t = services.t
  if (cfg.layout === 'compact') return <CompactLayout view={view} cfg={cfg} t={t} fillV={fillV} />
  if (cfg.layout === 'detail') return <DetailLayout view={view} cfg={cfg} t={t} buf={buf} fillV={fillV} />
  return <GridLayout view={view} cfg={cfg} t={t} buf={buf} fillV={fillV} />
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
 * 悬浮窗顶层 z-index：宿主把 shell.overlay 渲染在 z-index:20 的层叠上下文里
 * （overlayLayer），内部任何 z-index 都压不过宿主下拉（100/101）、模态（1000）、
 * 对话框（1100）。因此 OverlayRoot 用 portal 把悬浮窗挂到 document.body，
 * 并以 int32 近顶值置于一切宿主层级之上（含第三方插件可能的高层）。
 */
const FLOAT_Z_INDEX = 2147483000

/**
 * shell.overlay 常驻占位：可拖动、可拉伸的悬浮仪表盘。
 * 标题栏为独立徽标（绝对定位悬于卡外），隐藏时不占据任何布局高度。
 * 渲染经由 portal 直挂 document.body —— 逃出宿主 overlayLayer 的层叠上下文，
 * 配合 FLOAT_Z_INDEX 实现「置于最顶层」；⚙ 弹层是悬浮窗内部相对层级，随之整体到顶。
 */
export function OverlayRoot({ services }: { services: ClientServices }): React.ReactElement | null {
  const { view, cfgSafe, trends } = useDashboardView(services)
  const open = useSyncExternalStore(
    useCallback((cb: () => void) => floatOpenStore.subscribe(cb), []),
    () => floatOpenStore.open,
    () => true,
  )

  if (!cfgSafe.enabled || !open) return null
  return createPortal(
    <FloatWindow services={services} view={view} cfgSafe={cfgSafe} trends={trends} onClose={() => floatOpenStore.set(false)} />,
    document.body,
  )
}

/** 悬浮窗本体：玻璃层 + 指标内容卡（独立盒子）+ 独立标题徽标 + 自绘三向拉伸。 */
export function FloatWindow({
  services,
  view,
  cfgSafe,
  trends,
  onClose,
}: {
  services: ClientServices
  view: DashView
  cfgSafe: ReturnType<ClientServices['getConfig']>
  trends: TrendBuffer
  onClose: () => void
}): React.ReactElement {
  const [pos, setPos] = useState<FreePos | null>(
    cfgSafe.posX >= 0 && cfgSafe.posY >= 0
      ? // 持久坐标是「所有 dsh web 窗口共享」的绝对像素；挂载时先在当前视口内
        // 夹取，否则小窗口恢复大窗口拖出的坐标会整窗落在视口外。
        clampPosToViewport(
          { x: cfgSafe.posX, y: cfgSafe.posY },
          {
            w: cfgSafe.floatWidth >= 200 ? cfgSafe.floatWidth : 240,
            h: cfgSafe.floatHeight >= 120 ? cfgSafe.floatHeight : null,
            fallbackH: 160,
          },
          { w: window.innerWidth, h: window.innerHeight },
        )
      : null,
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
  const dragRef = useRef<{ px: number; py: number; moved: boolean } | null>(null)
  /** 共享几何的本地标记：seeded=已吸收过持久坐标；touched=本窗口用户交互过，
   * 此后外部窗口写入的坐标不再影响本页（杜绝「别的窗口拖，这边跟着跳」）。 */
  const geometrySeededRef = useRef(false)
  const geometryTouchedRef = useRef(false)

  /** 拖动移动整窗；按钮目标不参与。纯点击（无位移）释放时回滚锚定，
   * 杜绝「点击突变」；有位移则正常跟随并持久化（含吸附）。 */
  const startDrag = (e: MouseEvent): void => {
    const tgt = e.target as HTMLElement | null
    if (tgt !== null && typeof tgt.closest === 'function' && tgt.closest('button') !== null) return
    e.preventDefault()
    e.stopPropagation()
    geometryTouchedRef.current = true

    // 手柄监听仅挂载时绑定一次：此处若读渲染闭包的 state，只会拿到首帧快照，
    // 第二次按下就会把窗口瞬移回旧锚点（「点击/拖拽突变到特定位置」的根因）。
    // 按压基准与纯点击回滚一律取实时 posRef。
    const anchored = posRef.current
    const rect = anchored === null ? ref.current?.getBoundingClientRect() : undefined
    const base = anchored ?? { x: rect?.left ?? window.innerWidth - 260, y: rect?.top ?? 140 }
    const restore = anchored
    dragRef.current = { px: e.clientX, py: e.clientY, moved: false }
    posRef.current = base
    setPos(base)

    const onMove = (ev: MouseEvent): void => {
      const d = dragRef.current
      if (d === null) return
      d.moved = true
      const next = {
        x: clamp(base.x + ev.clientX - d.px, 4, Math.max(window.innerWidth - 90, 90)),
        y: clamp(base.y + ev.clientY - d.py, 4, Math.max(window.innerHeight - 60, 60)),
      }
      posRef.current = next
      setPos(next)
    }
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      const d = dragRef.current
      dragRef.current = null
      if (d === null) return
      if (!d.moved) {
        // 纯点击：回滚按压前锚定，消除任何视觉突变
        if (restore !== null) {
          posRef.current = restore
          setPos(restore)
        } else {
          // 从未有过像素锚定（首次交互就是纯点击）：恢复右/下锚定等价物由
          // style.pos===null 天然成立，这里清空即可
          posRef.current = null
          setPos(null)
        }
        return
      }
      const cfgNow = services.getConfig()
      let latest = posRef.current
      if (latest !== null && cfgNow.snapToEdge) {
        const th = clamp(cfgNow.snapThreshold, 4, 120)
        const wPx = ref.current?.offsetWidth || sizeRef.current.w
        const hPx = ref.current?.offsetHeight || (sizeRef.current.h ?? 160)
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
  const startResize =
    (axis: 'x' | 'y' | 'xy') =>
    (e: React.MouseEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      geometryTouchedRef.current = true
      // 拉伸手柄同样是挂载期一次性绑定：起点尺寸必须取实时 sizeRef，
      // 否则第二次拉伸会从首帧宽高重新起算导致尺寸突变（与拖拽跳位同根因）。
      const start = {
        mx: e.clientX,
        my: e.clientY,
        w: sizeRef.current.w,
        h: sizeRef.current.h ?? 160,
      }
      let moved = false

      const onMove = (ev: MouseEvent): void => {
        moved = true
        const n: FreeSize = {
          w: axis === 'y' ? Math.round(start.w) : clamp(Math.round(start.w + ev.clientX - start.mx), 200, Math.max(window.innerWidth - 40, 240)),
          h:
            axis === 'x'
              ? (sizeRef.current.h ?? Math.round(start.h))
              : clamp(Math.round(start.h + ev.clientY - start.my), 120, Math.max(window.innerHeight - 40, 160)),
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

  // —— 共享持久几何的本地吸收与视口夹取（多窗口一致性）——
  // 配置晚到（快速启动页）：挂载时还是默认值，持久坐标随后才到达 → 在用户交互
  // 前吸收一次；所有夹取只改视觉状态，绝不静默写回全局配置。
  useEffect(() => {
    if (geometrySeededRef.current || geometryTouchedRef.current) return
    const { posX, posY, floatWidth, floatHeight } = cfgSafe
    if (!(posX >= 0 && posY >= 0)) return
    geometrySeededRef.current = true
    const vp = { w: window.innerWidth, h: window.innerHeight }
    const nextSize = clampFloatSize(
      { w: floatWidth >= 200 ? floatWidth : 240, h: floatHeight >= 120 ? floatHeight : null },
      vp,
    )
    setSizeBoth(nextSize)
    const nextPos = clampPosToViewport({ x: posX, y: posY }, { ...nextSize, fallbackH: 160 }, vp)
    posRef.current = nextPos
    setPos(nextPos)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfgSafe.posX, cfgSafe.posY, cfgSafe.floatWidth, cfgSafe.floatHeight])

  // 窗口尺寸变化：把已有像素锚定与尺寸重新收进新视口（右/下 CSS 锚定天然安全）。
  useEffect(() => {
    const onWinResize = (): void => {
      const vp = { w: window.innerWidth, h: window.innerHeight }
      const cur = sizeRef.current
      const next = clampFloatSize(cur, vp)
      if (next.w !== cur.w || next.h !== cur.h) setSizeBoth(next)
      const anchored = posRef.current
      if (anchored === null) return
      const nextPos = clampPosToViewport(
        anchored,
        { w: ref.current?.offsetWidth || next.w, h: ref.current?.offsetHeight || (next.h ?? 160) },
        vp,
      )
      if (nextPos.x !== anchored.x || nextPos.y !== anchored.y) {
        posRef.current = nextPos
        setPos(nextPos)
      }
    }
    window.addEventListener('resize', onWinResize)
    return () => window.removeEventListener('resize', onWinResize)
  }, [])

  // 手柄与标题徽标统一原生直绑（跨环境一致性；按钮目标已在 startDrag 内排除）
  useEffect(() => {
    const binds: Array<[HTMLDivElement | null, (ev: MouseEvent) => void]> = [
      [handleYRef.current, (ev) => startResize('y')(ev as unknown as React.MouseEvent)],
      [handleXRef.current, (ev) => startResize('x')(ev as unknown as React.MouseEvent)],
      [handleXYRef.current, (ev) => startResize('xy')(ev as unknown as React.MouseEvent)],
      [headRef.current, (ev) => startDrag(ev)],
    ]
    const disposers: Array<() => void> = []
    for (const [el, handler] of binds) {
      if (el === null) continue
      el.addEventListener('mousedown', handler)
      disposers.push(() => el.removeEventListener('mousedown', handler))
    }
    return () => {
      for (const d of disposers) d()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 双层透明度：纯映射，无任何状态期间的特殊抬升
  const bgT = clamp(cfgSafe.bgTransparency, 0, 100) / 100
  const fgT = clamp(cfgSafe.fgTransparency, 0, 100) / 100
  const glassFullyOff = bgT >= 0.999
  const blurPx = Math.round(18 * (1 - bgT))
  const tintPct = Math.round(6 * (1 - bgT))
  const contentOpacity = 1 - fgT
  const headShown = headVisible || gearOpen

  return (
    <div
      ref={ref}
      className="dsh-mdb-float"
      style={{
        position: 'fixed',
        zIndex: FLOAT_Z_INDEX,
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
          ...(glassFullyOff
            ? { background: 'transparent', backdropFilter: 'none', WebkitBackdropFilter: 'none' }
            : {
                background: `color-mix(in srgb, CanvasText ${tintPct}%, transparent)`,
                backdropFilter: `blur(${blurPx}px) saturate(150%)`,
                WebkitBackdropFilter: `blur(${blurPx}px) saturate(150%)`,
              }),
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
        {/* 高度比例填充契约：floatHeight 有确定值（size.h!==null）时指标显示器按
            行均分可用高度铺满整窗（与宽度的 minmax 列语义对齐）；auto(-1) 保持纯内容高。 */}
        <div style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>{layoutBody(view, cfgSafe, services, trends, size.h !== null)}</div>
      </div>
      {/* 独立标题徽标：拖动移动、⚙ 配置、× 关闭；hover 浮现不占高度 */}
      <div
        ref={headRef}
        className="dsh-mdb-head dsh-mdb-drag"
        style={{
          position: 'absolute',
          top: 8,
          left: '50%',
          transform: 'translateX(-50%)',
          width: '72%',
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
