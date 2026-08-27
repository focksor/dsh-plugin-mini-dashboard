import React from 'react'
import { CONFIG_DEFAULTS, NS } from '../config.ts'
import type { MiniDashboardConfig } from '../config.ts'
import type { ClientServices, ConfigScopeFace } from './services.ts'
import { Panel } from './Panel.tsx'

export const name = 'dsh-mini-dashboard'
/** cordis timer 是硬依赖（刷新节拍 ctx.interval）。 */
export const inject = ['timer']

interface CtxLike {
  get(key: string): unknown
  effect(fn: () => (() => void) | void): unknown
  interval(fn: () => void, ms: number): () => void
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
    cache: '缓存',
    layout: '布局',
    refresh: '刷新间隔',
    speedScope: '速度统计',
    allSessions: '所有会话',
    currentSession: '当前会话',
    includeSubSessions: '包含子会话',
    cacheSplit: '缓存读写分开',
    show: '显示',
    compact: '单行',
    grid: '卡片',
    detail: '列表',
    configHint: '所有配置都在面板右上角 ⚙ 浮层中',
    configUnavailable: '配置服务不可用，当前为只读默认值',
    master: '启用面板',
    navLabel: '仪表盘',
    collapsedMaster: '折叠时显示（rail）',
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
    includeSubSessions: 'Include subagents',
    cacheSplit: 'Split cache read/write',
    show: 'Show',
    compact: 'Compact',
    grid: 'Grid',
    detail: 'List',
    configHint: 'All options live in the panel gear popover',
    configUnavailable: 'Settings unavailable; read-only defaults in effect',
    master: 'Enable panel',
    navLabel: 'Dashboard',
    collapsedMaster: 'Show on collapsed rail',
  },
} as const

type ScopeBinder = { bind(spec: { namespace: string }): ConfigScopeFace }
type LocaleFace = {
  register(ns: string, dict: Record<string, Record<string, string>>): () => void
  bind(ns: string): (key: string) => string
}

function resolveServices(ctx: CtxLike): ClientServices {
  const sessions = ctx.get('sessions') as ClientServices['sessions'] | undefined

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
    cached = value === undefined ? CONFIG_DEFAULTS : { ...CONFIG_DEFAULTS, ...value }
    for (const listener of configListeners) listener()
  }
  if (scope !== undefined) ctx.effect(() => scope.subscribe(recompute))

  const getConfig = (): MiniDashboardConfig => (scope === undefined ? cached : (recompute(), cached))

  const setConfig = (field: string, value: unknown): void => {
    if (scope === undefined) return
    Promise.resolve(scope.set(field, value)).catch(() => {})
  }

  return {
    sessions,
    getConfig,
    subscribeConfig: (cb) => {
      configListeners.add(cb)
      return () => configListeners.delete(cb)
    },
    setConfig,
    configWritable: scope !== undefined,
    t,
    interval: (fn, ms) => ctx.interval(fn, ms),
  }
}

/**
 * 页脚动作行（.footerActions）默认不换行的 flex；
 * 注入一条仅影响布局换行的规则，让仪表盘独占一行，其他入口按钮自动落到另一行。
 * 选择器依赖侧边栏壳的稳定类名；styles 服务缺失或插入失败时静默退化为挤行显示。
 */
const FOOTER_WRAP_CSS = '.footerActions{flex-wrap:wrap !important;}'

const STYLES_FACES = ['styles', 'style'] as const

function insertFooterWrapCss(ctx: CtxLike): void {
  for (const key of STYLES_FACES) {
    const face = ctx.get(key) as { insert?: (css: string) => (() => void) | void } | undefined
    if (face && typeof face.insert === 'function') {
      ctx.effect(() => face.insert!(FOOTER_WRAP_CSS))
      return
    }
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
  insertFooterWrapCss(ctx)

  slots.inject('sidebar.footer.action', () => {
    slots.register(
      { name: 'sidebar.footer.action', id: 'mini-dashboard', order: 10 },
      (props: unknown) =>
        React.createElement(Panel, {
          wide: (props as { wide?: boolean } | null)?.wide === true,
          services,
        }),
    )
  })
}
