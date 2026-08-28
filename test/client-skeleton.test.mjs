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
  // locale stub：带 uSES 面（getSnapshot/subscribe + 修订号），模拟宿主 LocaleRuntime
  let localeRevision = 0
  const localeListeners = new Set()
  const localeSvc = {
    register: (ns) => { dictNamespaces.push(ns); return () => {} },
    bind: () => (k) => `zh:${k}`,
    getSnapshot: () => ({ revision: localeRevision }),
    subscribe: (fn) => { localeListeners.add(fn); return () => localeListeners.delete(fn) },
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
      if (key === 'locale') return hasLocale ? localeSvc : undefined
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
    _locale: {
      bump() { localeRevision++; for (const l of [...localeListeners]) l() },
      listenerCount: () => localeListeners.size,
    },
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
  // 指标名：活跃会话（与「今日会话」并列的可读全称）
  assert.equal(a._registered[0].component({ wide: true }).props.services.t('active'), '活跃会话')

  const b = makeCtx({ hasLocale: true })
  mod.apply(b)
  assert.deepEqual(b._dictNamespaces, ['mini-dashboard'])
  assert.equal(b._registered[0].component({ wide: true }).props.services.t('active'), 'zh:active')
})

test('resolveServices 读取 workspaces 归档集合面；缺失时安全为 undefined', () => {
  // 有 workspaces 服务：透传 list 快照读取面
  const withWs = makeCtx()
  const origGet = withWs.get
  withWs.get = (key) => {
    if (key === 'workspaces') {
      return { list: { getSnapshot: () => ({ archivedSessionIds: ['s-arch'] }), subscribe: () => () => {} } }
    }
    return origGet(key)
  }
  mod.apply(withWs)
  let services = findReg(withWs, 'shell.overlay').component().props.services
  assert.deepEqual(services.workspaces?.list.getSnapshot().archivedSessionIds, ['s-arch'])

  // 无 workspaces 服务：undefined，不抛
  const bare = makeCtx()
  mod.apply(bare)
  assert.equal(findReg(bare, 'shell.overlay').component().props.services.workspaces, undefined)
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

// ===== 配置到达时机：先读后到不得长期卡死在默认值 =====

function makeMutableScope() {
  let snap = { status: 'loading' }
  const listeners = new Set()
  return {
    getSnapshot: () => snap,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    set: async () => {},
    /** 权威值到达：切换为 ready 并通知订阅者。 */
    becomeReady(value) {
      snap = { status: 'ready', value }
      for (const l of [...listeners]) l()
    },
  }
}

test('回归：配置晚到后 getConfig 必须反映权威值（旧实现冻结首帧默认值）', () => {
  const ctx = makeCtx()
  const mutable = makeMutableScope()
  const origGet = ctx.get
  ctx.get = (key) => (key === 'settingsScope'
    ? { bind: (spec) => { ctx._boundSpecs.push(spec); return mutable } }
    : origGet(key))
  mod.apply(ctx)
  const services = findReg(ctx, 'shell.overlay').component({ wide: true }).props.services

  // 挂载时尚未就绪：走默认值
  assert.equal(services.configWritable, true)
  assert.deepEqual(services.getConfig(), CONFIG_DEFAULTS)

  // 用户在其他窗口拖动后的持久坐标此刻才通过 settings 广播到达本页
  mutable.becomeReady({ posX: 311, posY: 344, floatWidth: 200, floatHeight: 192 })
  const cfg = services.getConfig()
  assert.equal(cfg.posX, 311, `posX=${cfg.posX}`)
  assert.equal(cfg.floatWidth, 200)

  // 快照引用稳定性（useSyncExternalStore 依赖）：两次调用间未变更应返回同一对象
  assert.strictEqual(services.getConfig(), cfg)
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

// ===== i18n：语言切换即时重渲染与设置导航标签动态化 =====

test('回归：设置导航 label 必须是函数（注册期求值的字符串会冻结启动语言）', () => {
  const ctx = makeCtx()
  mod.apply(ctx)
  const reg = findReg(ctx, 'settings.section')
  assert.equal(typeof reg.label, 'function', `label 类型 ${typeof reg.label}`)
  assert.equal(reg.label(), 'zh:navLabel')
  assert.equal(reg.locale, 'mini-dashboard', '槽位 meta 必须声明 locale 命名空间（宿主据此在切换时重渲染导航座位）')
})

test('回归：subscribeLocale/getLocaleRevision 接线宿主 locale 快照', () => {
  const ctx = makeCtx()
  mod.apply(ctx)
  const services = findReg(ctx, 'shell.overlay').component().props.services

  assert.equal(services.getLocaleRevision(), 0)
  let notified = 0
  const dispose = services.subscribeLocale(() => notified++)
  assert.equal(ctx._locale.listenerCount(), 1, '订阅透传到宿主 locale 服务')
  ctx._locale.bump()
  assert.equal(notified, 1)
  assert.equal(services.getLocaleRevision(), 1, '修订号跟随宿主快照')
  dispose()
  assert.equal(ctx._locale.listenerCount(), 0)
})

test('缺 locale 服务时订阅面安全退化（noop + 常量修订号）', () => {
  const ctx = makeCtx({ hasLocale: false })
  mod.apply(ctx)
  const services = findReg(ctx, 'shell.overlay').component().props.services
  assert.doesNotThrow(() => services.subscribeLocale(() => {}))
  assert.equal(services.getLocaleRevision(), 0)
})

