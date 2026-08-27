import React from 'react'
import { CONFIG_DEFAULTS, NS, normalizeConfig } from '../config.ts'
import type { MiniDashboardConfig } from '../config.ts'
import type { ClientServices, ConfigScopeFace } from './services.ts'
import type { StreamPartialFace } from '../core/stats.ts'
import { OverlayRoot } from './OverlayRoot.tsx'
import { SettingsPage } from './SettingsPage.tsx'

export const name = 'dsh-mini-dashboard'
/** cordis timer 是硬依赖（刷新节拍 ctx.interval）。 */
export const inject = ['timer']

interface CtxLike {
  get(key: string): unknown
  effect(fn: () => (() => void) | void): unknown
  interval(fn: () => void, ms: number): () => void
  /** cordis timer 单次延时（返回 disposer）。 */
  timeout(fn: () => void, ms: number): () => void
}

const DICT = {
  zh: {
    active: '活跃',
    todaySessions: '今日会话',
    speedIn: '输入速度',
    speedOut: '输出速度',
    todayIn: '输入',
    todayOut: '输出',
    cacheRead: '缓存读',
    cacheWrite: '缓存写',
    gridColumns: '每行显示数',
    snapToEdge: '吸附屏幕边缘',
    snapThreshold: '吸附阈值(px)',
    secBase: '基础',
    secBehavior: '布局与节奏',
    secLook: '外观',
    secShow: '显示项',
    layout: '布局',
    refresh: '刷新间隔',
    speedScope: '速度统计',
    allSessions: '所有会话',
    currentSession: '当前会话',
    cacheSplit: '缓存读写分开',
    show: '显示',
    compact: '单行',
    grid: '卡片',
    detail: '列表',
    configHint: '面板浮层与 设置 → 仪表盘 共享同一份配置',
    configUnavailable: '配置服务不可用，当前为只读默认值',
    master: '启用面板',
    navLabel: 'mini dashboard',
    bgTransparency: '背景透明度',
    fgTransparency: '前景内容透明度',
    speedIncludeThinking: '输出速度包含思考过程',
    disabledHint: '面板已停用：勾选「启用面板」恢复',
    writeFailed: '写入失败',
    trendOff: '关闭',
    trend1m: '1分',
    trend5m: '5分',
    trend30m: '30分',
    trend1h: '1时',
    trend5h: '5时',
    trend1d: '1天',
  },
  en: {
    active: 'Active',
    todaySessions: 'Today',
    speedIn: 'In/s',
    speedOut: 'Out/s',
    todayIn: 'In',
    todayOut: 'Out',
    cacheRead: 'Cache read',
    cacheWrite: 'Cache write',
    cache: 'Cache',
    layout: 'Layout',
    refresh: 'Refresh',
    speedScope: 'Speed scope',
    allSessions: 'All sessions',
    currentSession: 'Current session',
    cacheSplit: 'Split cache read/write',
    show: 'Show',
    compact: 'Compact',
    grid: 'Grid',
    detail: 'List',
    configHint: 'Float panel and Settings → Dashboard share one config',
    configUnavailable: 'Settings unavailable; read-only defaults in effect',
    master: 'Enable panel',
    navLabel: 'mini dashboard',
    bgTransparency: 'Bg transparency',
    fgTransparency: 'Fg content transparency',
    speedIncludeThinking: 'Output speed includes reasoning',
    disabledHint: 'Panel disabled: tick Enable to restore',
    writeFailed: 'Write failed',
    trendOff: 'Off',
    trend1m: '1m',
    trend5m: '5m',
    trend30m: '30m',
    trend1h: '1h',
    trend5h: '5h',
    trend1d: '1d',
  },
} as const

type ScopeBinder = { bind(spec: { namespace: string }): ConfigScopeFace }
type LocaleFace = {
  register(ns: string, dict: Record<string, Record<string, string>>): () => void
  bind(ns: string): (key: string) => string
}

function resolveServices(ctx: CtxLike): ClientServices {
  const sessions = ctx.get('sessions') as ClientServices['sessions'] | undefined

  // 实时流读取面：经 sessions.binding(id).session（SessionFace，可观察快照）
  // 读 chat.legacy.partial。binding 对当前会话是宿主既定打开路径
  // （staging 即 open 信号），此处只读不触发 open。
  const bindingSessionOf = (id: string | undefined):
    { getSnapshot?: () => unknown; subscribe?: (fn: () => void) => () => void } | undefined => {
    if (id === undefined) return undefined
    try {
      const bind = (sessions as unknown as { binding?: (sid: string) => { session?: unknown } } | undefined)?.binding
      if (typeof bind !== 'function') return undefined
      const session = bind.call(sessions, id)?.session as
        | { getSnapshot?: () => unknown; subscribe?: (fn: () => void) => () => void }
        | undefined
      return typeof session?.getSnapshot === 'function' || typeof session?.subscribe === 'function'
        ? session
        : undefined
    } catch {
      return undefined
    }
  }

  const getLivePartial = (id: string | undefined): StreamPartialFace | null => {
    try {
      const snapshot = bindingSessionOf(id)?.getSnapshot?.() as
        | { chat?: { legacy?: { partial?: StreamPartialFace | null } } }
        | undefined
      return snapshot?.chat?.legacy?.partial ?? null
    } catch {
      return null
    }
  }

  const subscribeLive = (id: string | undefined, cb: () => void): (() => void) => {
    const session = bindingSessionOf(id)
    if (session === undefined || typeof session.subscribe !== 'function') return () => {}
    try {
      return session.subscribe(cb) ?? (() => {})
    } catch {
      return () => {}
    }
  }

  let scope: ConfigScopeFace | undefined
  const binder = ctx.get('settingsScope') as ScopeBinder | undefined
  if (binder && typeof binder.bind === 'function') {
    try {
      scope = binder.bind({ namespace: NS })
    } catch {
      scope = undefined
    }
  }

  let t: (key: string) => string = (key: string) => (DICT.zh as Record<string, string>)[key] ?? key
  const locale = ctx.get('locale') as LocaleFace | undefined
  if (locale && typeof locale.register === 'function' && typeof locale.bind === 'function') {
    ctx.effect(() => locale.register(NS, DICT))
    t = locale.bind(NS)
  }

  // 配置缓存：scope 值引用未变时返回同一对象（React 快照稳定性要求）
  let cached: MiniDashboardConfig = CONFIG_DEFAULTS
  let lastValue: Partial<MiniDashboardConfig> | undefined
  const configListeners = new Set<() => void>()
  const recompute = () => {
    if (scope === undefined) return
    const snap = scope.getSnapshot()
    const value = snap.status === 'ready' ? snap.value : undefined
    if (value === lastValue) return
    lastValue = value
    const mergedBase = value === undefined ? CONFIG_DEFAULTS : { ...CONFIG_DEFAULTS, ...value }
    cached = normalizeConfig(mergedBase)
    for (const listener of configListeners) listener()
  }
  if (scope !== undefined) ctx.effect(() => scope.subscribe(recompute))

  const getConfig = (): MiniDashboardConfig => {
    if (scope === undefined) return CONFIG_DEFAULTS
    recompute()
    return buildMerged()
  }

  const writeErrorBox: { current: string | null } = { current: null }
  const writeErrorListeners = new Set<() => void>()
  const pendingTimeoutDisposers: Array<() => void> = []
  // 本地优先覆盖：滑动滑杆等高频操作即时生效，持久化防抖落后台进行
  const localOverrides = new Map<string, unknown>()
  let overrideDirty = false
  let mergedSnapshot: MiniDashboardConfig | null = null

  const buildMerged = (): MiniDashboardConfig => {
    if (!overrideDirty && mergedSnapshot !== null) return mergedSnapshot
    mergedSnapshot = normalizeConfig({ ...cached, ...Object.fromEntries(localOverrides) })
    overrideDirty = false
    return mergedSnapshot
  }

  const writeErrorNotify = () => { for (const l of writeErrorListeners) l() }

  const setConfig = (field: string, value: unknown): void => {
    if (scope === undefined) return
    // 即时：本地覆盖立刻反映
    localOverrides.set(field, value)
    overrideDirty = true
    for (const l of configListeners) l()
    // 持久化：防抖合并
    let flushedThisTimer = false
    const dispose = ctx.timeout(() => {
      flushedThisTimer = true
      Promise.resolve(scope.set(field, value))
        .then(() => {
          if (writeErrorBox.current !== null) {
            writeErrorBox.current = null
            writeErrorNotify()
          }
          // 权威值已回来，可清除对应本地覆盖
          if (localOverrides.get(field) === value) {
            localOverrides.delete(field)
            overrideDirty = true
            for (const l of configListeners) l()
          }
        })
        .catch((err: unknown) => {
          writeErrorBox.current = err instanceof Error ? err.message : String(err)
          writeErrorNotify()
        })
    }, 250)
    pendingTimeoutDisposers.push(() => { if (!flushedThisTimer) dispose() })
  }

  return {
    sessions,
    writeErrorBox,
    subscribeWriteErrors: (cb) => {
      writeErrorListeners.add(cb)
      return () => writeErrorListeners.delete(cb)
    },
    getConfig,
    subscribeConfig: (cb) => {
      configListeners.add(cb)
      return () => configListeners.delete(cb)
    },
    setConfig,
    configWritable: scope !== undefined,
    t,
    interval: (fn, ms) => ctx.interval(fn, ms),
    getLivePartial,
    subscribeLive,
  }
}

export function apply(ctx: CtxLike): void {
  const slots = ctx.get('slots') as
    | {
        inject(name: string, cb: () => void): void
        register(opts: Record<string, unknown>, component: (props: unknown) => unknown): unknown
      }
    | undefined
  if (slots === undefined || typeof slots.inject !== 'function') return

  const services = resolveServices(ctx)

  // 全局覆盖层：右缘启动 Tab + 可拖动悬浮仪表盘
  slots.inject('shell.overlay', () => {
    slots.register(
      { name: 'shell.overlay', id: 'mini-dashboard' },
      () => React.createElement(OverlayRoot, { services }),
    )
  })

  // 内置「设置」对话框的 mini-dashboard 页面（与浮层共享同一命名空间）
  slots.inject('settings.section', () => {
    slots.register(
      { name: 'settings.section', id: 'mini-dashboard', order: 60, label: services.t('navLabel') },
      () => React.createElement(SettingsPage, { services }),
    )
  })
}
