import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  NS, Config, CONFIG_DEFAULTS, normalizeConfig,
  parseTrendToken, trendMap, TREND_DEFAULTS,
} from '../src/config.ts'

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

// ===== metricTrends 趋势线配置 =====

test('metricTrends 默认值：速度两条', () => {
  assert.deepEqual(CONFIG_DEFAULTS.metricTrends, ['speedIn:5m', 'speedOut:5m'])
  assert.deepEqual(Config({}).metricTrends, TREND_DEFAULTS)
})

test('parseTrendToken 合法/非法矩阵', () => {
  assert.deepEqual(parseTrendToken('cacheRead:1d'), { id: 'cacheRead', range: '1d' })
  assert.equal(parseTrendToken('banana:5m'), null, '未知指标')
  assert.equal(parseTrendToken('active:9h'), null, '未知范围')
  assert.equal(parseTrendToken('active'), null, '缺分隔符')
  assert.equal(parseTrendToken('a:b:c'), null, '多段')
  assert.equal(parseTrendToken(null), null)
})

test('normalizeConfig 清洗脏元素并去重保首个', () => {
  const cleaned = normalizeConfig(Config({
    metricTrends: ['nonsense', 'active:9h', 'speedIn:5m', 'speedIn:1m', 'todayOut:1h'],
  }))
  assert.deepEqual(cleaned.metricTrends, ['speedIn:5m', 'todayOut:1h'])
})

test('非数组 metricTrends 清洗为空且不抛', () => {
  const bogus = { ...CONFIG_DEFAULTS, metricTrends: 'oops' }
  assert.doesNotThrow(() => normalizeConfig(bogus))
  assert.deepEqual(normalizeConfig(bogus).metricTrends, [])
})

test('trendMap 输出指标→范围映射且容忍缺失字段', () => {
  const map = trendMap({ ...CONFIG_DEFAULTS })
  assert.equal(map.get('speedIn'), '5m')
  assert.equal(map.get('speedOut'), '5m')
  assert.equal(map.has('active'), false)
  assert.equal(trendMap({ ...CONFIG_DEFAULTS, metricTrends: undefined }).size, 0)
})
