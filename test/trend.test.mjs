import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  TrendBuffer, viewSample, sparkPaths,
  RAW_KEEP_MS, MAX_RAW_POINTS,
} from '../src/core/trend.ts'
import { buildView } from '../src/core/stats.ts'

// ===== viewSample：2 维向量 [speedIn, speedOut] =====

test('viewSample 只取速度两字段', () => {
  const view = buildView([], { inPerSec: 1.5, outPerSec: 2.5 }, Date.now())
  assert.deepEqual(viewSample(view), [1.5, 2.5])
})

test('非有限值按 0 折入；坏索引返回空', () => {
  const buf = new TrendBuffer()
  buf.push(1000, [NaN, Infinity])
  assert.equal(buf.series(0, 60_000, 2000)[0]?.v, 0)
  assert.equal(buf.series(1, 60_000, 2000)[0]?.v, 0)
  assert.deepEqual(buf.series(2, 60_000, 2000), [], '越界索引')
  assert.deepEqual(buf.series(-1, 60_000, 2000), [])
})

// ===== 单层原始点：窗口裁剪与超龄即弃 =====

test('窗口内全分辨率保留，区间外点不出现', () => {
  const buf = new TrendBuffer()
  const NOW = 1_800_000_000_000
  buf.push(NOW - 310_000, [9, 0])   // 仅出 5m 窗口（310s ∈ (5m,6m] 余量带）
  buf.push(NOW - 120_000, [7, 1])   // 入 3m 与 5m
  buf.push(NOW - 30_000, [5, 2])    // 入 1m
  buf.push(NOW, [1, 3])
  assert.equal(buf.series(0, 60_000, NOW).map((p) => p.v).join(','), '5,1')
  assert.equal(buf.series(0, 180_000, NOW).length, 3)
  assert.equal(buf.series(0, 300_000, NOW).length, 3)
  assert.ok(buf.series(1, 300_000, NOW).every((p) => p.t >= NOW - 300_000))
})

test(`超出 RAW_KEEP(${6}min) 的点弹出即弃`, () => {
  const buf = new TrendBuffer()
  const T0 = 1_800_000_000_000 - 40 * 60_000
  buf.push(T0, [4, 4])
  buf.push(T0 + 40 * 60_000, [1, 1]) // 新鲜点推进淘汰
  assert.deepEqual(buf.series(0, RAW_KEEP_MS, T0 + 40 * 60_000), [{ t: T0 + 40 * 60_000, v: 1 }])
  // 弹出的点不复现于任何更大的查询窗
  assert.equal(buf.series(0, 24 * 3_600_000, T0 + 40 * 60_000).length, 1)
})

test('高频长跑内存有界：硬顶 MAX_RAW_POINTS=720', () => {
  const buf = new TrendBuffer()
  const base = 1_800_000_000_000
  let t = base
  // 1500 点 × 50ms 间隔 = 75s，均处 6min 保留窗内 ⇒ 若无硬顶应为 1500 点
  for (; t < base + 75_000; t += 50) buf.push(t, [t % 7, t % 3])
  const total = buf.series(0, 24 * 3_600_000, t).length
  assert.equal(total, MAX_RAW_POINTS)
  // 最新点仍在窗口内可查
  assert.ok(buf.series(0, 60_000, t).some((p) => p.t >= t - 60_000))
})

// ===== sparkPaths（原样保留，一段不动）=====

// 修复注：path 输出形如 M{x} {y}L{x} {y}…（命令符与坐标间无空格），split 子串解析
// 与该格式互斥会取到 NaN；统一按数值对提取各命令点坐标（x、y 交替出现）。
const coords = (line) => {
  const nums = line.match(/\d+(?:\.\d+)?/g).map(Number)
  const out = []
  for (let i = 0; i < nums.length; i += 2) out.push({ x: nums[i], y: nums[i + 1] })
  return out
}

test('sparkPaths 含零窗口零值锚定条带底边：0→贴底 98.5、hi→顶 12（消除零点悬浮）', () => {
  const now = 1_800_000_000_000
  const p = sparkPaths([
    { t: now - 60_000, v: 0 },
    { t: now - 30_000, v: 5 },
    { t: now, v: 10 },
  ], 120_000, now)
  const ys = coords(p.line).map((c) => c.y)
  assert.ok(Math.abs(ys[0] - 98.5) < 0.5, `零值应贴底 98.5 ${ys[0]}`)
  assert.ok(Math.abs(ys[1] - 56) < 0.5, `半值应在线性位 56 ${ys[1]}`)
  assert.ok(Math.abs(ys[2] - 12) < 0.5, `hi 应在 12 ${ys.at(-1)}`)
})

test('sparkPaths 空闲+爆发真实形态：整段零值贴底，仅峰值抬升', () => {
  const now = 1_800_000_000_000
  const seq = [0, 0, 0, 120, 95, 0, 0]
  const p = sparkPaths(seq.map((v, i) => ({ t: now - (seq.length - 1 - i) * 10_000, v })), 300_000, now)
  const pairs = coords(p.line)
  pairs.forEach((c, i) => {
    if (seq[i] === 0) assert.ok(Math.abs(c.y - 98.5) < 0.5, `零值应贴底 ${JSON.stringify(c)}`)
  })
  assert.ok(Math.abs(pairs[3].y - 12) < 0.5, `峰值应在 12 ${pairs[3].y}`)
})

test('sparkPaths 非零窗口维持 min/max 铺满：lo→88、hi→12（累计值可见性不回退）', () => {
  const now = 1_800_000_000_000
  const p = sparkPaths([
    { t: now - 60_000, v: 48_000 },
    { t: now - 30_000, v: 48_040 },
    { t: now, v: 48_080 },
  ], 120_000, now)
  const ys = coords(p.line).map((c) => c.y)
  assert.ok(Math.abs(ys[0] - 88) < 0.5, `lo 应在 88 ${ys[0]}`)
  assert.ok(Math.abs(ys[1] - 50) < 0.5, `中值应在 50 ${ys[1]}`)
  assert.ok(Math.abs(ys[2] - 12) < 0.5, `hi 应在 12 ${ys.at(-1)}`)
  // 紧贴正值窗口（lo 距零远、span 极小）同样走铺满分支，不误触发零锚定
  const tight = sparkPaths([
    { t: now - 60_000, v: 5 },
    { t: now, v: 6 },
  ], 120_000, now)
  const tys = coords(tight.line).map((c) => c.y)
  assert.ok(Math.abs(tys[0] - 88) < 0.5 && Math.abs(tys[1] - 12) < 0.5, JSON.stringify(tys))
})

test('sparkPaths 持平序列贴底（不分正负），不再画悬空中线', () => {
  const now = 1_800_000_000_000
  for (const v of [0, 7, -5]) {
    const p = sparkPaths([{ t: now - 50_000, v }, { t: now, v }], 100_000, now)
    for (const c of coords(p.line)) assert.ok(c.y >= 96, `持平应贴底 ${JSON.stringify(c)}`)
  }
})

test('sparkPaths：X 绝对时间锚定与结构守卫、<2 点空串', () => {
  const range = 100_000
  const now = 1_800_000_000_000
  const rising = sparkPaths([
    { t: now - 45_000, v: 0 },
    { t: now, v: 10 },
  ], range, now)
  assert.match(rising.line, /^M[\d.]+ [\d.]+/)
  assert.match(rising.area, / Z$/)
  const pairs = coords(rising.line)
  assert.equal(pairs.length, 2)
  // 第一条 y 应在下半区（低值），末条在上半区
  assert.ok(pairs[0].y > pairs[pairs.length - 1].y,
    `低值应在下 y0=${pairs[0].y} y1=${pairs[pairs.length - 1].y}`)
  // 年轻缓冲：曲线贴右（首点 x > 50）
  assert.ok(pairs[0].x > 50)
  assert.deepEqual(sparkPaths([{ t: now, v: 1 }], range, now), { line: '', area: '' })
})

test('sparkPaths 含负值退回 min/max 双侧余量归一化', () => {
  const p = sparkPaths([{ t: 0, v: -10 }, { t: 1, v: 10 }], 100, 1)
  const ys = coords(p.line).map((c) => c.y)
  assert.ok(Math.abs(ys[0] - 88) < 0.5 && Math.abs(ys[1] - 12) < 0.5, JSON.stringify(ys))
})
