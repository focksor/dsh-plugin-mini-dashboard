import React from 'react'
import { CONFIG_DEFAULTS, NS } from '../config.ts'
import type { MiniDashboardConfig } from '../config.ts'
import type { ClientServices, ConfigScopeFace } from './services.ts'
import { FooterEntry } from './FooterEntry.tsx'
import { OverlayRoot } from './OverlayRoot.tsx'
import { SettingsPage } from './SettingsPage.tsx'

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
    configHint: '面板浮层与 设置 → 仪表盘 共享同一份配置',
    configUnavailable: '配置服务不可用，当前为只读默认值',
    master: '启用面板',
    navLabel: '仪表盘',
    collapsedMaster: '折叠时显示（rail）',
    opacity: '悬浮窗透明度',
    disabledHint: '面板已停用：勾选「启用面板」恢复',
    writeFailed: '写入失败',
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
    configHint: 'Float panel and Settings → Dashboard share one config',
    configUnavailable: 'Settings unavailable; read-only defaults in effect',
    master: 'Enable panel',
    navLabel: 'Dashboard',
    collapsedMaster: 'Show on collapsed rail',
    opacity: 'Float opacity',
    disabledHint: 'Panel disabled: tick Enable to restore',
    writeFailed: 'Write failed',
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

  const writeErrorBox: { current: string | null } = { current: null }
  const writeErrorListeners = new Set<() => void>()
  const notifyAll = () => {
    for (const l of configListeners) l()
    for (const l of writeErrorListeners) l()
  }
  const setConfig = (field: string, value: unknown): void => {
    if (scope === undefined) return
    Promise.resolve(scope.set(field, value))
      .then(() => {
        // 成功后清除历史失败痕迹（引用不变也要触发浮层刷新）
        if (writeErrorBox.current !== null) {
          writeErrorBox.current = null
          for (const l of writeErrorListeners) l()
        }
      })
      .catch((err: unknown) => {
        writeErrorBox.current = err instanceof Error ? err.message : String(err)
        for (const l of writeErrorListeners) l()
      })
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
      (props: unknown) =>
        React.createElement(FooterEntry, {
          wide: (props as { wide?: boolean } | null)?.wide === true,
          services,
        }),
    )
  })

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
