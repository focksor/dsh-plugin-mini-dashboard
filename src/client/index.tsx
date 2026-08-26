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
    configHint: '完整配置见 设置 → mini-dashboard',
    configUnavailable: '配置服务不可用，当前为只读默认值',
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
    configHint: 'Full options in Settings → mini-dashboard',
    configUnavailable: 'Settings unavailable; read-only defaults in effect',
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

  let t: (key: string) => string = (key) => DICT.zh[key] ?? key
  const locale = ctx.get('locale') as LocaleFace | undefined
  if (locale && typeof locale.register === 'function' && typeof locale.bind === 'function') {
    ctx.effect(() => locale.register(NS, DICT))
    t = locale.bind(NS)
  }

  const getConfig = (): MiniDashboardConfig => {
    if (scope === undefined) return CONFIG_DEFAULTS
    const snap = scope.getSnapshot()
    if (snap.status !== 'ready' || !snap.value) return CONFIG_DEFAULTS
    return { ...CONFIG_DEFAULTS, ...snap.value }
  }

  const setConfig = (field: string, value: unknown): void => {
    if (scope === undefined) return
    Promise.resolve(scope.set(field, value)).catch(() => {})
  }

  return {
    sessions,
    getConfig,
    setConfig,
    configWritable: scope !== undefined,
    t,
    interval: (fn, ms) => ctx.interval(fn, ms),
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

  slots.inject('sidebar.footer.action', () => {
    slots.register(
      { name: 'sidebar.footer.action', id: 'mini-dashboard', order: 10 },
      (props: { wide?: boolean } | undefined) =>
        React.createElement(Panel, {
          wide: props?.wide === true,
          services,
        }),
    )
  })
}
