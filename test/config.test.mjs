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

// ===== speedUnit 速度单位（spec 2026-08-28）=====

test('speedUnit 默认 t；空串与自定义值合法', () => {
  assert.equal(CONFIG_DEFAULTS.speedUnit, 't')
  assert.equal(Config({}).speedUnit, 't')
  assert.equal(Config({ speedUnit: '' }).speedUnit, '', '空串合法（回退 num/s）')
  assert.equal(Config({ speedUnit: 'tok' }).speedUnit, 'tok')
})

// ===== metricTrends 趋势线配置 =====

test('metricTrends 默认值：速度两条', () => {
  assert.deepEqual(CONFIG_DEFAULTS.metricTrends, ['speedIn:5m', 'speedOut:5m'])
  assert.deepEqual(Config({}).metricTrends, TREND_DEFAULTS)
})

test('parseTrendToken 合法/非法矩阵', () => {
  assert.deepEqual(parseTrendToken('speedIn:5m'), { id: 'speedIn', range: '5m' })
  assert.deepEqual(parseTrendToken('speedOut:3m'), { id: 'speedOut', range: '3m' })
  // 非速度指标整条拒绝（spec：静默丢弃）
  assert.equal(parseTrendToken('cacheRead:1d'), null, '非速度指标')
  assert.equal(parseTrendToken('active:1m'), null, '非速度指标')
  // 超档位 range 拒绝
  assert.equal(parseTrendToken('speedIn:30m'), null, '未知范围')
  assert.equal(parseTrendToken('speedIn:9h'), null, '未知范围')
  assert.equal(parseTrendToken('banana:5m'), null, '未知指标')
  assert.equal(parseTrendToken('active'), null, '缺分隔符')
  assert.equal(parseTrendToken('a:b:c'), null, '多段')
  assert.equal(parseTrendToken(null), null)
})

test('normalizeConfig 清洗脏元素并去重保首个', () => {
  const cleaned = normalizeConfig(Config({
    metricTrends: [
      'nonsense', 'active:9h', 'cacheRead:5m', 'todayOut:1h',
      'speedIn:5m', 'speedIn:1m', 'speedIn:30m',
    ],
  }))
  assert.deepEqual(cleaned.metricTrends, ['speedIn:5m'])
})

test('非数组 metricTrends 清洗为空且不抛', () => {
  const bogus = { ...CONFIG_DEFAULTS, metricTrends: 'oops' }
  assert.doesNotThrow(() => normalizeConfig(bogus))
  assert.deepEqual(normalizeConfig(bogus).metricTrends, [])
})

test('新建档位 3m 属于合法范围', () => {
  const cleaned = normalizeConfig(Config({ metricTrends: ['speedOut:3m'] }))
  assert.deepEqual(cleaned.metricTrends, ['speedOut:3m'])
})

test('trendMap 输出指标→范围映射且容忍缺失字段', () => {
  const map = trendMap({ ...CONFIG_DEFAULTS })
  assert.equal(map.get('speedIn'), '5m')
  assert.equal(map.get('speedOut'), '5m')
  assert.equal(map.has('active'), false)
  assert.equal(trendMap({ ...CONFIG_DEFAULTS, metricTrends: undefined }).size, 0)
})

test('git 三指标：空对象解析出默认可见', () => {
  const resolved = Config({})
  assert.equal(resolved.gitBranchVisible, true)
  assert.equal(resolved.gitChangesVisible, true)
  assert.equal(resolved.gitStatusVisible, true)
})

test('git 三指标：归一化时追加到 metricOrder 尾部（老配置升级）', () => {
  const legacy = { ...CONFIG_DEFAULTS, metricOrder: ['active', 'speedIn'] }
  const normalized = normalizeConfig(legacy)
  assert.deepEqual(normalized.metricOrder, [
    'active', 'speedIn',
    'todaySessions', 'speedOut', 'todayIn', 'todayOut', 'cacheRead', 'cacheWrite',
    'gitBranch', 'gitChanges', 'gitStatus',
  ])
})

test('git 三指标：默认排列位于尾部', () => {
  assert.deepEqual(CONFIG_DEFAULTS.metricOrder.slice(-3), ['gitBranch', 'gitChanges', 'gitStatus'])
})
