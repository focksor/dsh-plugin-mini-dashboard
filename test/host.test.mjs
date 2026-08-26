import { test } from 'node:test'
import assert from 'node:assert/strict'

// 宿主入口依赖 @deepseek-ai/dsh-settings（external），冒烟只验证模块形状与常量。
// 真实 settings 注册在 Task 8 真机验收覆盖。

test('宿主入口具名导出 name/apply', async () => {
  const mod = await import('../lib/index.js')
  assert.equal(mod.name, 'dsh-mini-dashboard')
  assert.equal(typeof mod.apply, 'function')
})

test('apply 对缺失 services 的 ctx 安全返回', async () => {
  const mod = await import('../lib/index.js')
  // 不抛错即可（ctx.inject 缺失时 installSettingsSection 内部等待，不崩）
  assert.doesNotThrow(() => mod.apply({}))
})
