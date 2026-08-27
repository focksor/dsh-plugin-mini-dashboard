import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CONFIG_DEFAULTS } from '../src/config.ts'
// 导入无包装 bundle（react 由本地 node_modules 解析）
const mod = await import('../.testout/client-lib.mjs')

function makeCtx(opts = {}) {
  const { hasSlots = true, hasSettingsScope = true, hasLocale = true, hasSessions = true } = opts
  const registered = []
  const boundSpecs = []
  const dictNamespaces = []
  const intervals = []
  const insertedCss = []

  const scope = {
    getSnapshot: () => ({ status: 'ready', value: { layout: 'detail' } }),
    subscribe: (_fn) => () => {},
    set: async (field, value) => scope.sets.push([field, value]),
    sets: [],
  }
  const slotsSvc = {
    inject: (name, cb) => cb(),
    register: (opts2, component) => registered.push({ ...opts2, component }),
  }
  const sessionsSvc = {
    list: { getSnapshot: () => ({ ids: [], byId: {}, current: undefined }), subscribe: () => () => {} },
  }
  const ctx = {
    effects: [],
    get(key) {
      if (key === 'styles') return { insert: (css) => insertedCss.push(css) }
      if (key === 'slots') return hasSlots ? slotsSvc : undefined
      if (key === 'sessions') return hasSessions ? sessionsSvc : undefined
      if (key === 'settingsScope') {
        return hasSettingsScope ? { bind: (spec) => { boundSpecs.push(spec); return scope } } : undefined
      }
      if (key === 'locale') {
        return hasLocale
          ? {
              register: (ns) => { dictNamespaces.push(ns); return () => {} },
              bind: () => (k) => `zh:${k}`,
            }
          : undefined
      }
      return undefined
    },
    effect(fn) {
      const d = fn()
      ctx.effects.push(d ?? (() => {}))
      return d
    },
    interval(fn, ms) {
      intervals.push(ms)
      return () => {}
    },
    _scope: scope,
    _registered: registered,
    _boundSpecs: boundSpecs,
    _dictNamespaces: dictNamespaces,
    _intervals: intervals,
    _insertedCss: insertedCss,
  }
  return ctx
}

function findReg(ctx, name) {
  return ctx._registered.find((r) => r.name === name)
}

test('注册 shell.overlay 全局覆盖层', () => {
  const ctx = makeCtx()
  mod.apply(ctx)
  assert.ok(findReg(ctx, 'shell.overlay'), 'overlay 已注册')
})


test('bind 到 mini-dashboard 命名空间并合并用户值', () => {
  const ctx = makeCtx()
  mod.apply(ctx)
  assert.deepEqual(ctx._boundSpecs, [{ namespace: 'mini-dashboard' }])
  const comp = findReg(ctx, 'shell.overlay').component
  const el = comp({ wide: true })
  const cfg = el.props.services.getConfig()
  assert.equal(cfg.layout, 'detail')
  assert.equal(cfg.refreshMs, CONFIG_DEFAULTS.refreshMs)
})

test('缺 settingsScope 时退回默认值且不可写', () => {
  const ctx = makeCtx({ hasSettingsScope: false })
  mod.apply(ctx)
  const el = findReg(ctx, 'shell.overlay').component({ wide: true })
  const services = el.props.services
  assert.equal(services.configWritable, false)
  assert.deepEqual(services.getConfig(), CONFIG_DEFAULTS)
  services.setConfig('layout', 'compact') // 静默忽略不抛
})

test('缺 locale 时用内置中文兜底；有 locale 时走 bind', () => {
  const a = makeCtx({ hasLocale: false })
  mod.apply(a)
  assert.equal(a._registered[0].component({ wide: true }).props.services.t('active'), '活跃')

  const b = makeCtx({ hasLocale: true })
  mod.apply(b)
  assert.deepEqual(b._dictNamespaces, ['mini-dashboard'])
  assert.equal(b._registered[0].component({ wide: true }).props.services.t('active'), 'zh:active')
})

test('缺 sessions 服务时面板仍注册（sessions 为 undefined）', () => {
  const ctx = makeCtx({ hasSessions: false })
  mod.apply(ctx)
  assert.ok(findReg(ctx, 'shell.overlay'))
  assert.equal(findReg(ctx, 'shell.overlay').component().props.services.sessions, undefined)
})

test('缺 slots 服务时不注册', () => {
  const ctx = makeCtx({ hasSlots: false })
  assert.doesNotThrow(() => mod.apply(ctx))
})

// ===== 实时流读取面（binding.session 的最小投影）=====

function makeSessionWithPartial(partial, hooks = {}) {
  const listeners = new Set()
  let snap = { chat: { legacy: { partial } } }
  return {
    sessionFace: {
      getSnapshot: () => snap,
      subscribe: (fn) => {
        listeners.add(fn)
        hooks.subscribed?.()
        return () => {
          listeners.delete(fn)
          hooks.unsubscribed?.()
        }
      },
    },
    notify(nextPartial) {
      snap = { chat: { legacy: { partial: nextPartial } } }
      for (const l of [...listeners]) l()
    },
    listeners,
  }
}

test('resolveServices 暴露实时流读取面：读 chat.legacy.partial 并可订阅', () => {
  const live = makeSessionWithPartial({ turn: 1, step: 1, blocks: [{ kind: 'text', text: 'hi' }] })
  const ctx = makeCtx()
  const origGet = ctx.get
  ctx.get = (key) => {
    if (key === 'sessions') {
      return {
        list: { getSnapshot: () => ({ ids: [], byId: {}, current: 's1' }), subscribe: () => () => {} },
        binding: (id) => (id === 's1' ? { sessionId: id, session: live.sessionFace } : undefined),
      }
    }
    return origGet(key)
  }
  mod.apply(ctx)
  const services = findReg(ctx, 'shell.overlay').component().props.services

  assert.equal(typeof services.getLivePartial, 'function')
  assert.deepEqual(services.getLivePartial('s1'), { turn: 1, step: 1, blocks: [{ kind: 'text', text: 'hi' }] })

  let notified = 0
  const dispose = services.subscribeLive('s1', () => notified++)
  assert.equal(live.listeners.size, 1)
  live.notify({ turn: 1, step: 1, blocks: [{ kind: 'reasoning', text: '思考中…' }] })
  assert.equal(notified, 1)
  // 未绑定会话安全退化
  assert.equal(services.getLivePartial(undefined), null)
  assert.equal(services.getLivePartial('missing'), null)
  dispose()
  assert.equal(live.listeners.size, 0)
})

test('无 binding 能力时实时流面安全退化', () => {
  const ctx = makeCtx() // sessionsSvc 无 binding
  mod.apply(ctx)
  const services = findReg(ctx, 'shell.overlay').component().props.services
  assert.equal(services.getLivePartial('s1'), null)
  assert.equal(typeof services.subscribeLive('s1', () => {}), 'function')
  assert.doesNotThrow(() => services.getLivePartial(undefined))
})

