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

test('注册进 sidebar.footer.action 且 id/order 正确', () => {
  const ctx = makeCtx()
  mod.apply(ctx)
  const reg = findReg(ctx, 'sidebar.footer.action')
  assert.ok(reg, '存在 footer 注册')
  assert.equal(reg.id, 'mini-dashboard')
  assert.equal(reg.order, 10)
})


test('bind 到 mini-dashboard 命名空间并合并用户值', () => {
  const ctx = makeCtx()
  mod.apply(ctx)
  assert.deepEqual(ctx._boundSpecs, [{ namespace: 'mini-dashboard' }])
  const comp = findReg(ctx, 'sidebar.footer.action').component
  const el = comp({ wide: true })
  const cfg = el.props.services.getConfig()
  assert.equal(cfg.layout, 'detail')
  assert.equal(cfg.refreshMs, CONFIG_DEFAULTS.refreshMs)
})

test('缺 settingsScope 时退回默认值且不可写', () => {
  const ctx = makeCtx({ hasSettingsScope: false })
  mod.apply(ctx)
  const el = findReg(ctx, 'sidebar.footer.action').component({ wide: true })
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
  assert.equal(ctx._registered.filter((r) => r.name === 'sidebar.footer.action').length, 1)
  assert.equal(findReg(ctx, 'sidebar.footer.action').component({ wide: true }).props.services.sessions, undefined)
})

test('注入页脚换行样式（含 flex-wrap 规则）', () => {
  const ctx = makeCtx()
  mod.apply(ctx)
  assert.ok(ctx._insertedCss.some((css) => css.includes('.footerActions{flex-wrap:wrap')), String(ctx._insertedCss))
})

test('缺 slots 服务时不注册', () => {
  const ctx = makeCtx({ hasSlots: false })
  assert.doesNotThrow(() => mod.apply(ctx))
})
