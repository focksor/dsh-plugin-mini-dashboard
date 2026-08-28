import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  USAGE_SLOT_MS,
  USAGE_RETENTION_MS,
  zeroBuckets,
  bucketsFromUsage,
  sampleOf,
  foldDailyUsage,
  dailyUsageInWindow,
} from '../src/core/daily-usage.ts'
import {
  startOfLocalDay,
  hasDailyUsage,
  sumTodayUsage,
  buildView,
} from '../src/core/stats.ts'
import { dailyUsageProjectionDefinition } from '../src/host/daily-usage-projection.ts'

// 固定「现在」：2026-08-26 15:00 本地时间（与 stats.test.mjs 同基线）
const NOW = new Date(2026, 7, 26, 15, 0, 0).getTime()
const SLOT = USAGE_SLOT_MS
const slotKey = (ms) => String(Math.floor(ms / SLOT))

function chunkEvent(time, turn, step, usage) {
  return { type: 'assistant/chunk', time, data: { turn, step, chunk: { type: 'usage', usage } } }
}

function messageEvent(time, turn, step, usage) {
  return { type: 'assistant/message', time, data: { turn, step, message: {}, usage } }
}

function makeView(pairs) {
  // pairs: [key|time, buckets][] — 数字按 epoch ms 折成槽位键，字符串按原样
  const slots = {}
  for (const [at, buckets] of pairs) {
    slots[typeof at === 'string' ? at : slotKey(at)] = buckets
  }
  return { slots }
}

const b = (input, out, read = 0, write = 0) => ({
  uncachedInputTokens: input,
  outputTokens: out,
  cacheReadTokens: read,
  cacheWriteTokens: write,
})

// ===== bucketsFromUsage：提供方 usage → 四互斥桶 =====

test('bucketsFromUsage 映射四桶；缓存字段缺失按 0', () => {
  assert.deepEqual(bucketsFromUsage({ inputTokens: 10, outputTokens: 20 }), b(10, 20))
  assert.deepEqual(bucketsFromUsage({ inputTokens: 10, outputTokens: 20, cacheReadTokens: 30 }), b(10, 20, 30))
  assert.deepEqual(
    bucketsFromUsage({ inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 }),
    b(1, 2, 3, 4),
  )
})

test('bucketsFromUsage 防御：非对象/缺关键字段/负数与非有限值', () => {
  assert.equal(bucketsFromUsage(null), null)
  assert.equal(bucketsFromUsage('x'), null)
  assert.equal(bucketsFromUsage({ outputTokens: 1 }), null) // 缺 inputTokens
  assert.equal(bucketsFromUsage({ inputTokens: NaN, outputTokens: 1 }), null)
  assert.equal(bucketsFromUsage({ inputTokens: Infinity, outputTokens: 1 }), null)
  assert.deepEqual(bucketsFromUsage({ inputTokens: -5, outputTokens: 2.9 }), b(0, 2)) // 钳零 + 取整
  assert.deepEqual(bucketsFromUsage({ inputTokens: 1, outputTokens: 1, cacheReadTokens: -9 }), b(1, 1, 0))
})

// ===== sampleOf：事件 → 样本 =====

test('sampleOf 识别 chunk usage 与 message usage 两类载体', () => {
  const s1 = sampleOf(chunkEvent(1000, 1, 2, { inputTokens: 5, outputTokens: 6 }))
  assert.deepEqual(s1, { turn: 1, step: 2, time: 1000, buckets: b(5, 6) })
  const s2 = sampleOf(messageEvent(2000, 3, 4, { inputTokens: 7, outputTokens: 8, cacheWriteTokens: 9 }))
  assert.deepEqual(s2, { turn: 3, step: 4, time: 2000, buckets: b(7, 8, 0, 9) })
})

test('sampleOf 无 usage 的 message / 非 usage chunk / 缺时间 / 缺 turn 全部不可见', () => {
  assert.equal(sampleOf({ type: 'assistant/message', time: 1, data: { turn: 1, step: 1, message: {} } }), null)
  assert.equal(sampleOf({ type: 'assistant/chunk', time: 1, data: { turn: 1, step: 1, chunk: { type: 'text' } } }), null)
  assert.equal(sampleOf({ type: 'assistant/chunk', data: { turn: 1, step: 1, chunk: { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } } } }), null)
  assert.equal(sampleOf({ type: 'assistant/message', time: 1, data: { step: 1, usage: { inputTokens: 1, outputTokens: 1 } } }), null)
  assert.equal(sampleOf({ type: 'user/message', time: 1, data: {} }), null)
  assert.equal(sampleOf(null), null)
})

// ===== foldDailyUsage：折算 / 替换 / 剪枝 =====

test('折算无关事件返回同一引用（零下游工作契约）', () => {
  const state = { slots: {}, last: null }
  assert.equal(foldDailyUsage(state, { type: 'step/start', time: 1, data: { turn: 1, step: 1 } }), state)
  assert.equal(foldDailyUsage(state, { type: 'user/message', time: 1, data: {} }), state)
})

test('chunk usage 落入事件时间对应槽位', () => {
  const t = 5_000_000 * SLOT // 槽位 5,000,000 的起点
  const state = foldDailyUsage({ slots: {}, last: null }, chunkEvent(t + 123, 1, 1, { inputTokens: 10, outputTokens: 4 }))
  assert.deepEqual(state.slots, { [slotKey(t)]: b(10, 4) })
  assert.deepEqual(state.last, { turn: 1, step: 1, slot: Math.floor(t / SLOT), buckets: b(10, 4) })
})

test('同 (turn,step) 的 message 最终样本替换 chunk 早到样本，不重复计数', () => {
  let state = foldDailyUsage({ slots: {}, last: null }, chunkEvent(1000, 1, 1, { inputTokens: 100, outputTokens: 50 }))
  state = foldDailyUsage(state, messageEvent(2000, 1, 1, { inputTokens: 120, outputTokens: 80, cacheReadTokens: 30 }))
  assert.deepEqual(state.slots, { [slotKey(1000)]: b(120, 80, 30) })
})

test('跨槽位替换：旧槽位扣减（归零收键），新槽位计入最终样本', () => {
  const t1 = 100 * SLOT + 60_000 // 23:50 之类：槽位 100 内
  const t2 = 101 * SLOT + 60_000 // 下一槽位 101
  let state = foldDailyUsage({ slots: {}, last: null }, chunkEvent(t1, 2, 1, { inputTokens: 100, outputTokens: 10 }))
  state = foldDailyUsage(state, messageEvent(t2, 2, 1, { inputTokens: 130, outputTokens: 25 }))
  assert.deepEqual(state.slots, { '101': b(130, 25) })
})

test('不同 (turn,step) 累加不替换；slot 内多次请求叠加', () => {
  let state = foldDailyUsage({ slots: {}, last: null }, messageEvent(1000, 1, 1, { inputTokens: 10, outputTokens: 5 }))
  state = foldDailyUsage(state, messageEvent(2000, 1, 2, { inputTokens: 20, outputTokens: 6 }))
  state = foldDailyUsage(state, messageEvent(3000, 2, 1, { inputTokens: 30, outputTokens: 7 }))
  assert.deepEqual(state.slots, { [slotKey(1000)]: b(60, 18) })
})

test('同 (turn,step) 同槽位同桶：原引用返回（幂等短路面）', () => {
  const event = messageEvent(1000, 1, 1, { inputTokens: 10, outputTokens: 5 })
  const state = foldDailyUsage({ slots: {}, last: null }, event)
  const replay = foldDailyUsage(state, event)
  assert.equal(replay, state)
})

test('剪枝：只保留当前事件时间起 72h 内的槽位', () => {
  const now = 100_000 * SLOT
  const stale = slotKey(now - USAGE_RETENTION_MS - SLOT) // 超窗一个槽位
  const fresh = slotKey(now - SLOT)
  let state = {
    slots: { [stale]: b(999, 999), [fresh]: b(1, 1) },
    last: null,
  }
  state = foldDailyUsage(state, messageEvent(now, 5, 5, { inputTokens: 2, outputTokens: 2 }))
  assert.equal(stale in state.slots, false)
  assert.deepEqual(state.slots[fresh], b(1, 1))
  assert.deepEqual(state.slots[slotKey(now)], b(2, 2))
})

// ===== zod 边界：宿主注册定义的 state/view schema =====

test('dailyUsage 定义通过真实 zod schema 往返校验', () => {
  let state = foldDailyUsage({ slots: {}, last: null }, chunkEvent(1000, 1, 1, { inputTokens: 10, outputTokens: 5, cacheReadTokens: 3 }))
  state = foldDailyUsage(state, messageEvent(2000, 1, 1, { inputTokens: 12, outputTokens: 7, cacheWriteTokens: 2 }))
  const parsed = dailyUsageProjectionDefinition.stateSchema.parse(state)
  assert.deepEqual(parsed, state)
  const view = dailyUsageProjectionDefinition.wire.view(state)
  assert.deepEqual(dailyUsageProjectionDefinition.wire.viewSchema.parse(view), { slots: state.slots })
  assert.equal(dailyUsageProjectionDefinition.key, 'dailyUsage')
  assert.equal(dailyUsageProjectionDefinition.stateVersion, 1)
  // 空状态与初始状态也要能通过 schema
  dailyUsageProjectionDefinition.stateSchema.parse(dailyUsageProjectionDefinition.init())
})

test('dailyUsage 定义拒绝脏状态（strict + 非负整数桶）', () => {
  assert.throws(() => dailyUsageProjectionDefinition.stateSchema.parse({ slots: { x: { uncachedInputTokens: -1 } }, last: null }))
  assert.throws(() => dailyUsageProjectionDefinition.stateSchema.parse({ slots: {}, last: null, extra: 1 }))
  assert.throws(() => dailyUsageProjectionDefinition.wire.viewSchema.parse({ slots: { x: { outputTokens: 1.5 } } }))
})

// ===== dailyUsageInWindow：窗口求和 =====

test('窗口求和：覆盖槽位整槽计入，端点对齐槽位时精确', () => {
  const view = makeView([
    [10 * SLOT, b(1, 0, 0, 0)],
    [11 * SLOT, b(0, 2, 0, 0)],
    [12 * SLOT, b(0, 0, 3, 0)],
    [13 * SLOT, b(0, 0, 0, 4)],
  ])
  // [11*S, 13*S)：恰好槽位 11、12
  assert.deepEqual(dailyUsageInWindow(view, 11 * SLOT, 13 * SLOT), b(0, 2, 3, 0))
  // 端点在槽位内部：首尾覆盖槽位整槽计入
  assert.deepEqual(dailyUsageInWindow(view, 11 * SLOT + 1, 12 * SLOT + 1), b(0, 2, 3, 0))
  assert.deepEqual(dailyUsageInWindow(view, 10 * SLOT, 10 * SLOT + 1), b(1, 0, 0, 0))
})

test('窗口求和防御：空/脏视图、非法窗口、脏值按 0', () => {
  assert.deepEqual(dailyUsageInWindow(undefined, 0, SLOT), zeroBuckets())
  assert.deepEqual(dailyUsageInWindow(null, 0, SLOT), zeroBuckets())
  assert.deepEqual(dailyUsageInWindow({}, 0, SLOT), zeroBuckets())
  assert.deepEqual(dailyUsageInWindow({ slots: null }, 0, SLOT), zeroBuckets())
  assert.deepEqual(dailyUsageInWindow(makeView([['x', b(1, 1)]]), 0, SLOT), zeroBuckets()) // 键不在窗口
  assert.deepEqual(dailyUsageInWindow(makeView([[0, { uncachedInputTokens: 'x' }]]), 0, SLOT), zeroBuckets())
  assert.deepEqual(dailyUsageInWindow(makeView([[0, b(5, 5)]]), 10, 5), zeroBuckets()) // end<=start
  assert.deepEqual(dailyUsageInWindow(makeView([[0, b(5, 5)]]), NaN, SLOT), zeroBuckets())
})

// ===== 客户端口径：hasDailyUsage / sumTodayUsage / buildView =====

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

test('hasDailyUsage 检测任一行携带投影；空集合为 false', () => {
  assert.equal(hasDailyUsage([]), false)
  assert.equal(hasDailyUsage([row()]), false)
  assert.equal(hasDailyUsage([row(), row({ projectionValues: { dailyUsage: { slots: {} } } })]), true)
})

test('sumTodayUsage 只取本地日窗口内的槽位（昨日槽位不计入今日）', () => {
  const midnight = startOfLocalDay(NOW)
  const todaySlot = midnight + 3 * 3_600_000 // 今天 03:00
  const yestSlot = midnight - 3 * 3_600_000 // 昨天 21:00
  const rows = [
    row({ projectionValues: { dailyUsage: makeView([[todaySlot, b(100, 200, 300, 400)], [yestSlot, b(9, 9, 9, 9)]]) } }),
  ]
  assert.deepEqual(sumTodayUsage(rows, NOW, true), b(100, 200, 300, 400))
})

test('sumTodayUsage 口径：归档会话照计；子代理由开关决定；空白行不计', () => {
  const midnight = startOfLocalDay(NOW)
  const todaySlot = midnight + 3_600_000
  const make = () => makeView([[todaySlot, b(10, 10, 0, 0)]])
  const rows = [
    row({ id: 'main', projectionValues: { dailyUsage: make() } }),
    row({ id: 'arch', projectionValues: { dailyUsage: make() } }), // 归档与否由调用方集合决定，此处不区分
    row({ id: 'sub', origin: 'subagent', projectionValues: { dailyUsage: make() } }),
    row({ id: 'blank', blank: true, projectionValues: { dailyUsage: make() } }),
  ]
  assert.deepEqual(sumTodayUsage(rows, NOW, true), b(30, 30, 0, 0))
  assert.deepEqual(sumTodayUsage(rows, NOW, false), b(20, 20, 0, 0))
})

test('buildView 优先采用传入的今日用量（跨天会话只计今日槽位）', () => {
  const vis = [
    row({ running: true, updatedAt: NOW, projectionValues: { tokenUsage: { uncachedInputTokens: 1000, outputTokens: 1000 } } }),
  ]
  // legacy（不传）：整生命周期 1000 全部计入「今日」
  const legacy = buildView(vis, { inPerSec: 0, outPerSec: 0 }, NOW)
  assert.equal(legacy.todayIn, 1000)
  // dailyUsage 口径：只传今日槽位合计 400
  const view = buildView(vis, { inPerSec: 0, outPerSec: 0 }, NOW, undefined, b(400, 300, 0, 0))
  assert.equal(view.todayIn, 400)
  assert.equal(view.todayOut, 300)
  // active/todaySessions 口径不受影响
  assert.equal(view.activeCount, 1)
  assert.equal(view.todayCount, 1)
})
