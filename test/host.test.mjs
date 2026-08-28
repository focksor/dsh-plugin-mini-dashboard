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
