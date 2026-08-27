import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  visibleRows,
  isToday,
  startOfLocalDay,
  sumUsage,
  cumulativeTotals,
  SpeedWindow,
  StreamPaceMeter,
  CHARS_PER_TOKEN,
  streamChars,
  buildView,
} from '../src/core/stats.ts'
import { formatTokens, formatRate } from '../src/core/format.ts'

// 固定「现在」：2026-08-26 15:00 本地时间
const NOW = new Date(2026, 7, 26, 15, 0, 0).getTime()

function row(overrides = {}) {
  return {
    id: 's1',
    running: false,
    blank: false,
    updatedAt: NOW - 60_000,
    origin: undefined,
    projectionValues: undefined,
    ...overrides,
  }
}

function usage(input, out, cacheRead = 0, cacheWrite = 0) {
  return {
    projectionValues: {
      tokenUsage: {
        uncachedInputTokens: input,
        outputTokens: out,
        cacheReadTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
      },
    },
  }
}

test('visibleRows 固定排除空白与子代理', () => {
  const rows = [
    row({ id: 'a' }),
    row({ id: 'blank', blank: true }),
    row({ id: 'sub', origin: 'subagent' }),
    row({ id: 'fork', parentId: 'p' }),
  ]
  const kept = visibleRows(rows)
  assert.deepEqual(kept.map((r) => r.id), ['a', 'fork'])
})

test('isToday 午夜边界', () => {
  const midnight = startOfLocalDay(NOW)
  assert.equal(isToday(midnight, NOW), true)
  assert.equal(isToday(midnight - 1, NOW), false)
  assert.equal(isToday(NOW, NOW), true)
  assert.equal(isToday(undefined, NOW), false)
})

test('sumUsage 缺失桶按 0 计', () => {
  const total = sumUsage([row(usage(10, 20, 30, 40)), row(), row({ projectionValues: { tokenUsage: {} } })])
  assert.deepEqual(total, {
    uncachedInputTokens: 10,
    outputTokens: 20,
    cacheReadTokens: 30,
    cacheWriteTokens: 40,
  })
})

test('cumulativeTotals 求和输入输出', () => {
  const c = cumulativeTotals([row(usage(10, 20)), row(usage(1, 2))])
  assert.deepEqual(c, { inTotal: 11, outTotal: 22 })
})

test('SpeedWindow 滚动差分与空闲归零', () => {
  const w = new SpeedWindow(10_000)
  w.push(0, 100, 100)
  w.push(5_000, 200, 300) // +100 in / +200 out over 5s
  let r = w.rates()
  assert.ok(Math.abs(r.inPerSec - 20) < 1e-6)
  assert.ok(Math.abs(r.outPerSec - 40) < 1e-6)
  // 空闲推进：窗口滑过增量点后速率衰减为 0
  w.push(12_000, 200, 300)
  w.push(20_000, 200, 300)
  r = w.rates()
  assert.equal(r.inPerSec, 0)
  assert.equal(r.outPerSec, 0)
})

test('SpeedWindow 累计值回退（切换统计对象）时重置基线', () => {
  const w = new SpeedWindow(60_000)
  w.push(0, 500, 500)
  w.push(1_000, 100, 100) // 回退 → 只保留本样本
  const r = w.rates()
  assert.equal(r.inPerSec, 0)
  assert.equal(r.outPerSec, 0)
})

test('buildView 汇总全部指标', () => {
  const vis = [
    row({ running: true, updatedAt: NOW, ...usage(100, 200, 300, 400) }),
    row({ updatedAt: NOW, ...usage(10, 20) }),
    row({ updatedAt: NOW - 90 * 24 * 3600_000, ...usage(999, 999) }),
  ]
  const view = buildView(vis, { inPerSec: 12.5, outPerSec: 3.25 }, NOW)
  assert.equal(view.activeCount, 1)
  assert.equal(view.todayCount, 2)
  assert.equal(view.todayIn, 110)
  assert.equal(view.todayOut, 220)
  assert.equal(view.todayCacheRead, 300)
  assert.equal(view.todayCacheWrite, 400)
  assert.equal(view.speedIn, 12.5)
  assert.equal(view.speedOut, 3.25)
})

test('formatTokens 与 formatRate', () => {
  assert.equal(formatTokens(0), '0')
  assert.equal(formatTokens(517), '517')
  assert.equal(formatTokens(12_234), '12.2K')
  assert.equal(formatTokens(1_234_567), '1.2M')
  assert.equal(formatRate(0), '0/s')
  assert.equal(formatRate(12.34), '12.3/s')
})

// ===== 思考中的实时流估算（修复：请求内 usage 不到达导致速度恒 0）=====

function partial(blocks) {
  return { turn: 3, step: 2, blocks }
}

const streamFixture = () => [
  { kind: 'reasoning', text: 'abcdef' },
  { kind: 'text', text: 'abcd' },
  { kind: 'tool-call', name: 'tool', argsRaw: '{}' },
]

test('CHARS_PER_TOKEN 与 DSH 固定密度启发式一致', () => {
  assert.equal(CHARS_PER_TOKEN, 4)
})

test('streamChars 按块类型计字符；includeReasoning 控制思考段', () => {
  // reasoning 6 + text 4 + args 2 + name 4 = 16
  assert.equal(streamChars(partial(streamFixture()), true), 16)
  // 关闭思考段：6 不计入
  assert.equal(streamChars(partial(streamFixture()), false), 10)
})

test('streamChars 边界：null partial / 非 blocks / 非字符串字段按 0 计', () => {
  assert.equal(streamChars(null, true), 0)
  assert.equal(streamChars(undefined, true), 0)
  assert.equal(streamChars({}, true), 0)
  assert.equal(
    streamChars(partial([{ kind: 'text' }, { kind: 'text', text: 42 }, { kind: 'other' }]), true),
    0,
  )
})

test('StreamPaceMeter 累计单调增长并输出累计字符', () => {
  const m = new StreamPaceMeter()
  assert.equal(m.observe(10), 0) // 基线
  assert.equal(m.observe(25), 15)
  assert.equal(m.observe(40), 30)
  assert.equal(m.observe(40), 30) // 无增量
})

test('StreamPaceMeter 步进重置（partial 缩小）时钳制为 0 并重立基线', () => {
  const m = new StreamPaceMeter()
  m.observe(100)
  assert.equal(m.observe(120), 20)
  // 新 step：blocks 重置变小 → 差分被钳制，基线重立
  assert.equal(m.observe(5), 20)
  assert.equal(m.observe(9), 24)
})

