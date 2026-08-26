import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NS, Config, CONFIG_DEFAULTS } from '../src/config.ts'

test('命名空间常量', () => {
  assert.equal(NS, 'mini-dashboard')
})

test('空对象解析出全部默认值', () => {
  const resolved = Config({})
  assert.deepEqual(resolved, CONFIG_DEFAULTS)
})

test('部分覆盖时其余字段取默认', () => {
  const resolved = Config({ layout: 'detail', todayInVisible: false })
  assert.equal(resolved.layout, 'detail')
  assert.equal(resolved.todayInVisible, false)
  assert.equal(resolved.refreshMs, CONFIG_DEFAULTS.refreshMs)
  assert.equal(resolved.enabled, true)
})

test('非法值被拒绝', () => {
  assert.throws(() => Config({ layout: 'banana' }))
  assert.throws(() => Config({ refreshMs: 300 }))
})
