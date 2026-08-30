import React from 'react'
import { CONFIG_DEFAULTS, NS, normalizeConfig } from '../config.ts'
import type { MiniDashboardConfig } from '../config.ts'
import type { ClientServices, ConfigScopeFace } from './services.ts'
import type { StreamPartialFace } from '../core/stats.ts'
import { GitStatusStore } from './gitStatus.ts'
import { DICT } from './locales.ts'
import { OverlayRoot } from './OverlayRoot.tsx'
import { SettingsPage } from './SettingsPage.tsx'

export const name = 'dsh-plugin-mini-dashboard'
/** cordis timer 是硬依赖（刷新节拍 ctx.interval）。 */
export const inject = ['timer']

interface CtxLike {
  get(key: string): unknown
  effect(fn: () => (() => void) | void): unknown
  interval(fn: () => void, ms: number): () => void
  /** cordis timer 单次延时（返回 disposer）。 */
  timeout(fn: () => void, ms: number): () => void
}

type ScopeBinder = { bind(spec: { namespace: string }): ConfigScopeFace }
/**
 * 宿主 LocaleRuntime（@deepseek-ai/dsh-client-locale）的最小使用面。
 * getSnapshot/subscribe 是 React useSyncExternalStore 契约：快照带 revision、
 * 两次变更间引用稳定；语言切换与词表注册都会推进 revision。
 * 服务可能缺失（无宿主 locale 组合 / 测试环境），一律按可选处理。
 */
type LocaleFace = {
  register(ns: string, dict: Record<string, Record<string, string>>): () => void
  bind(ns: string): (key: string) => string
  getSnapshot?(): { revision: number }
  subscribe?(fn: () => void): () => void
}

function resolveServices(ctx: CtxLike): ClientServices {
  const sessions = ctx.get('sessions') as ClientServices['sessions'] | undefined

  // git 指标流：不依赖任何 ctx 服务（URL 自建、帧校验 fail-soft），
  // 缺宿主端点时快照停在 unavailable，三格显示 —。
  const git = new GitStatusStore()

  // 归档集合读取面：ctx.get('workspaces').list（WorkspaceRuntime 投影）。
  // 只读不订阅：与 sessions.list 同一节拍契约（渲染期直读最新快照）。
  const workspaces = (() => {
    const raw = ctx.get('workspaces') as ClientServices['workspaces'] | undefined
    if (raw !== undefined && typeof raw.list?.getSnapshot === 'function') return raw
    return undefined
  })()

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

  // 文案面：有宿主 locale 服务则注册词表并 bind（t 每次调用按当前快照解析，
  // 语言切换后无需重建绑定）；缺失时回退 zh 直查，保证独立运行（测试/降级）可用。
  const zhDict = DICT.zh as Record<string, string>
  let t: (key: string) => string = (key: string) => zhDict[key] ?? key
  // 语言切换即时重渲染面：uSES 订阅 + 修订号读取；无服务时为 noop/常量。
  let subscribeLocale: (cb: () => void) => () => void = () => () => {}
  let getLocaleRevision: () => number = () => 0
  const locale = ctx.get('locale') as LocaleFace | undefined
  if (locale && typeof locale.register === 'function' && typeof locale.bind === 'function') {
    ctx.effect(() => locale.register(NS, DICT))
    t = locale.bind(NS)
    if (typeof locale.getSnapshot === 'function' && typeof locale.subscribe === 'function') {
      const subscribe = locale.subscribe.bind(locale) as (fn: () => void) => () => void
      const getSnapshot = locale.getSnapshot.bind(locale) as () => { revision: number }
      subscribeLocale = subscribe
      getLocaleRevision = () => getSnapshot().revision
    }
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
  /** 合并快照与它的来源：cached 被权威值替换（或存在待合并覆盖）时必须重建，
   * 否则配置晚到的页面会永远冻结在首帧默认值 —— 多开的第二个窗口
   * 因此收不到持久坐标，看起来「悬浮窗不显示」。 */
  let mergedSnapshot: MiniDashboardConfig | null = null
  let mergedFrom: MiniDashboardConfig | null = null

  const buildMerged = (): MiniDashboardConfig => {
    if (!overrideDirty && mergedSnapshot !== null && mergedFrom === cached) return mergedSnapshot
    mergedFrom = cached
    overrideDirty = false
    mergedSnapshot = normalizeConfig({ ...cached, ...Object.fromEntries(localOverrides) })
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
    git,
    workspaces,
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
    subscribeLocale,
    getLocaleRevision,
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

  // 内置「设置」对话框的 mini-dashboard 页面（与浮层共享同一命名空间）。
  // label 必须是函数：注册期求值的字符串会把导航标签冻结在启动语言
  // （宿主只在槽位重渲染时重新求值）；locale meta 声明本槽位文案的
  // 命名空间，宿主据此在语言切换时重渲染导航座位（与 dsh-plugin Hub 同款）。
  slots.inject('settings.section', () => {
    slots.register(
      { name: 'settings.section', id: 'mini-dashboard', order: 60, label: () => services.t('navLabel'), locale: NS },
      () => React.createElement(SettingsPage, { services }),
    )
  })
}
