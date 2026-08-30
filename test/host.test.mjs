import { test } from 'node:test'
import assert from 'node:assert/strict'

// 宿主入口依赖 @deepseek-ai/dsh-settings（external），冒烟只验证模块形状与常量。
// 真实 settings 注册在 Task 8 真机验收覆盖。

test('宿主入口具名导出 name/apply', async () => {
  const mod = await import('../lib/index.js')
  assert.equal(mod.name, 'dsh-plugin-mini-dashboard')
  assert.equal(typeof mod.apply, 'function')
})

test('apply 对缺失 services 的 ctx 安全返回', async () => {
  const mod = await import('../lib/index.js')
  // 不抛错即可（ctx.inject 缺失时 installSettingsSection 内部等待，不崩）
  assert.doesNotThrow(() => mod.apply({}))
})

test('apply 经 ctx.inject 在 sessionProjections 上注册 dailyUsage 单元', async () => {
  const mod = await import('../lib/index.js')
  const calls = []
  const registeredDefs = []
  // 忠实的最小 inject 契约：回调收到携带全部所需服务的 ctx。
  // settings（installSettingsSection 内部依赖）与 sessionProjections（本插件投影）同台提供。
  const callbackCtx = {
    settings: { register: () => ({ get: () => undefined, watch: () => () => {} }) },
    effect: () => () => {},
    sessionProjections: { register: (def) => registeredDefs.push(def) },
  }
  const ctx = {
    inject: (deps, callback) => {
      calls.push(deps)
      callback(callbackCtx)
    },
  }
  mod.apply(ctx)
  assert.ok(
    calls.some((deps) => deps.length === 1 && deps[0] === 'sessionProjections'),
    `inject 应声明 sessionProjections 依赖，实际：${JSON.stringify(calls)}`,
  )
  assert.equal(registeredDefs.filter((def) => def.key === 'dailyUsage').length, 1)
})

test('apply 对无 sessionProjections 的组合保持静默（回退 legacy 口径的前提）', async () => {
  const mod = await import('../lib/index.js')
  assert.doesNotThrow(() => {
    mod.apply({
      inject: (deps, callback) => {
        // 组合里只有 settings，没有投影 seam：投影注册走可选链静默跳过
        callback({ settings: { register: () => ({ get: () => undefined, watch: () => () => {} }) }, effect: () => () => {} })
      },
    })
  })
})

// ===== 冷会话 dailyUsage 缓存回填接线 =====

test('apply 注册投影后声明冷会话回填的嵌套 inject（缓存/持久化/会话运行时）', async () => {
  const mod = await import('../lib/index.js')
  const nestedDeps = []
  const registeredDefs = []
  const callbackCtx = {
    settings: { register: () => ({ get: () => undefined, watch: () => () => {} }) },
    effect: () => () => {},
    sessionProjections: { register: (def) => registeredDefs.push(def) },
    inject: (deps, callback) => {
      nestedDeps.push(deps)
      callback({}) // 空服务组合：静默不回填
    },
  }
  mod.apply({
    inject: (deps, callback) => callback(callbackCtx),
  })
  assert.equal(registeredDefs.filter((def) => def.key === 'dailyUsage').length, 1)
  assert.deepEqual(nestedDeps, [['sessionProjectionCache', 'sessionPersistence', 'sessions']])
})

test('回填接线：保留窗内的冷会话触发 coldSnapshot，attach/过旧会话跳过', async () => {
  const mod = await import('../lib/index.js')
  const NOW = Date.now()
  const CUTOFF = NOW - 72 * 3_600_000
  const coldCalls = []
  const nested = []
  const callbackCtx = {
    settings: { register: () => ({ get: () => undefined, watch: () => () => {} }) },
    effect: () => () => {},
    sessionProjections: { register: () => {} },
    inject: (deps, callback) => {
      nested.push({ deps, callback })
    },
  }
  mod.apply({ inject: (deps, callback) => callback(callbackCtx) })
  const wiring = nested.find((n) => n.deps.includes('sessionProjectionCache'))
  assert.ok(wiring, '回填嵌套 inject 已声明')
  const coldSnapshots = []
  wiring.callback({
    sessionProjectionCache: {
      cachedSnapshot: (m) => m.id === 's-fresh' ? { values: { sessionListMetadata: { lastPromptAt: NOW } } } : undefined,
      coldSnapshot: async (id) => { coldSnapshots.push(id) },
    },
    sessionPersistence: {
      list: async () => [
        { id: 's-cold', createdAt: NOW - 3600_000 },
        { id: 's-attached', createdAt: NOW - 3600_000 },
        { id: 's-ancient', createdAt: CUTOFF - 1000 },
      ],
    },
    sessions: { get: (id) => (id === 's-attached' ? { id } : undefined) },
    logger: { warn: () => {} },
  })
  // 回填是 fire-and-forget：等微任务排空
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(coldSnapshots, ['s-cold'])
})

test('回填接线：嵌套 inject 缺少必要服务时静默不回填', async () => {
  const mod = await import('../lib/index.js')
  const nested = []
  const callbackCtx = {
    settings: { register: () => ({ get: () => undefined, watch: () => () => {} }) },
    effect: () => () => {},
    sessionProjections: { register: () => {} },
    inject: (deps, callback) => nested.push(callback),
  }
  mod.apply({ inject: (deps, callback) => callback(callbackCtx) })
  assert.doesNotThrow(() => {
    // 只有部分服务（缺 sessionPersistence）：形态校验失败，静默跳过
    nested[0]({ sessionProjectionCache: { cachedSnapshot: () => undefined, coldSnapshot: async () => {} }, sessions: { get: () => undefined } })
  })
})

// ===== git 指标 SSE 端点接线 =====

test('apply 经 ctx.inject 声明 webServer/sessions/sessionPersistence 依赖', async () => {
  const mod = await import('../lib/index.js')
  const calls = []
  // 回调 ctx 须携带 settings（installSettingsSection 的 inject 回调会立即
  // register，与上方用例同款最小契约）；其余服务留空：git 接线按形态校验
  // 静默跳过，不影响依赖声明断言。
  const callbackCtx = {
    settings: { register: () => ({ get: () => undefined, watch: () => () => {} }) },
    effect: () => () => {},
  }
  const ctx = { inject: (deps, callback) => { calls.push(deps); callback(callbackCtx) } }
  mod.apply(ctx)
  assert.ok(
    calls.some((deps) => deps.includes('webServer') && deps.includes('sessions') && deps.includes('sessionPersistence')),
    `inject 应声明 git 端点依赖，实际：${JSON.stringify(calls)}`,
  )
})
