import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  TrendBuffer, viewSample, sparkPaths,
  RAW_KEEP_MS, BUCKET_MS, COARSE_KEEP_MS,
} from '../src/core/trend.ts'
import { buildView } from '../src/core/stats.ts'

const N8 = (a) => [a[0] ?? 0, a[1] ?? 0, a[2] ?? 0, a[3] ?? 0, a[4] ?? 0, a[5] ?? 0, a[6] ?? 0, a[7] ?? 0]

test('viewSample 与 DashView 字段一一对应', () => {
  const view = buildView([], { inPerSec: 1.5, outPerSec: 2.5 }, Date.now())
  assert.deepEqual(viewSample(view), [0, 0, 1.5, 2.5, 0, 0, 0, 0])
})

test('原始层保留 35 分钟内全分辨率', () => {
  const buf = new TrendBuffer()
  const T0 = 1_800_000_000_000
  for (let i = 0; i < 10; i++) buf.push(T0 + i * 1000, N8([i]))
  // 窗口 30min：10 点全部保留
  assert.equal(buf.series(0, 30 * 60_000, T0 + 9000).length, 10)
})

test('超龄点折入 5 分钟聚合桶，桶代表时刻取中点', () => {
  const buf = new TrendBuffer()
  const T0 = 1_800_000_000_000 - 40 * 60_000 // 基准前移，制造超龄
  // 同一 5 分钟桶内的三点：t=…00/60/120s
  buf.push(T0, N8([4]))           // 桶 idx = floor(T0/BW)
  buf.push(T0 + 60_000, N8([6]))
  buf.push(T0 + 120_000, N8([8]))
  buf.push(T0 + 40 * 60_000, N8([1])) // 新鲜点推进 fold
  const pts = buf.series(0, COARSE_KEEP_MS, T0 + 40 * 60_000)
  const coarse = pts.filter((p) => p.t < T0 + 40 * 60_000)
  assert.equal(coarse.length, 1)
  const mid = Math.floor((T0 / BUCKET_MS) * BUCKET_MS + BUCKET_MS / 2)
  assert.equal(coarse[0].t, mid)
  assert.equal(coarse[0].v, 6) // (4+6+8)/3
})

test('series 六档窗口裁剪正确且区间外点不出现', () => {
  const buf = new TrendBuffer()
  const NOW = 1_800_000_000_000
  buf.push(NOW - 90 * 60_000, N8([9]))   // 只属于 1h 以上窗口
  buf.push(NOW - 40 * 60_000, N8([7]))   // 属于 1h/5h/1d
  buf.push(NOW - 30_000, N8([5]))
  buf.push(NOW, N8([1]))
  assert.equal(buf.series(0, 60_000, NOW).map((p) => p.v).join(','), '5,1')
  assert.ok(buf.series(0, 5 * 60_000, NOW).every((p) => p.t >= NOW - 300_000))
  assert.equal(buf.series(0, 86_400_000, NOW).length, 4)
})

test('长跑内存有界（模拟 36 小时 @1 分钟采样）', () => {
  const buf = new TrendBuffer()
  const base = 1_800_000_000_000
  let t = base
  for (; t < base + 36 * 3_600_000; t += 60_000) buf.push(t, N8([t % 7]))
  const total = buf.series(0, COARSE_KEEP_MS, t).length
  assert.ok(total <= 24 * 12 + 36, `层数上限=${total}`) // 288 桶 + 35min 原始点余量
})

test('非有限值按 0 折入；坏索引返回空', () => {
  const buf = new TrendBuffer()
  buf.push(1000, [NaN, undefined, Infinity, 0, 0, 0, 5, 6])
  // 修复注：series 合约为标量 v（Array<{t,v:number}>，见测试 3/4 的用法），
  // 逐指标取值后按原断言的切片形态核对「前三位折 0、第 7/8 位保真」。
  assert.equal(buf.series(0, 60_000, 2000).length, 1)
  const vec = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => buf.series(i, 60_000, 2000)[0]?.v)
  assert.deepEqual(vec.slice(0, 3), [0, 0, 0])
  assert.deepEqual(vec.slice(6), [5, 6])
  assert.deepEqual(buf.series(9, 60_000, 2000), [])
  assert.deepEqual(buf.series(-1, 60_000, 2000), [])
})

// 修复注：path 输出形如 M{x} {y}L{x} {y}…（命令符与坐标间无空格），split 子串解析
// 与该格式互斥会取到 NaN；统一按数值对提取各命令点坐标（x、y 交替出现）。
const coords = (line) => {
  const nums = line.match(/\d+(?:\.\d+)?/g).map(Number)
  const out = []
  for (let i = 0; i < nums.length; i += 2) out.push({ x: nums[i], y: nums[i + 1] })
  return out
}

test('sparkPaths 零锚定：非负窗口 0 在底边、峰值带顶部余量', () => {
  const now = 1_800_000_000_000
  const p = sparkPaths([
    { t: now - 60_000, v: 0 },
    { t: now - 30_000, v: 5 },
    { t: now, v: 10 },
  ], 120_000, now)
  assert.match(p.line, /^M[\d.]+ [\d.]+/)
  assert.match(p.area, / Z$/)
  const ys = coords(p.line).map((c) => c.y)
  assert.equal(ys.length, 3)
  assert.ok(ys[0] >= 96, `0 应贴底 ${ys[0]}`)
  assert.ok(Math.abs(ys[ys.length - 1] - 12) < 0.5, `峰值应在 12 上余量 ${ys.at(-1)}`)
})

test('sparkPaths：X 绝对时间锚定、零值持平贴底、<2 点空串', () => {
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
  // 零锚定语义：非负持平不再画悬空中线，而是贴条带底边
  const flatZero = sparkPaths([{ t: now - 50_000, v: 0 }, { t: now, v: 0 }], range, now)
  const fy = coords(flatZero.line).map((c) => c.y)
  assert.ok(fy.length === 2 && fy.every((y) => y >= 96 && y <= 98.5),
    `非负持平应贴底而非悬空中线 ${fy}`)
  assert.deepEqual(sparkPaths([{ t: now, v: 1 }], range, now), { line: '', area: '' })
})

test('sparkPaths 含负值退回 min/max 双侧余量归一化', () => {
  const p = sparkPaths([{ t: 0, v: -10 }, { t: 1, v: 10 }], 100, 1)
  const ys = coords(p.line).map((c) => c.y)
  assert.ok(Math.abs(ys[0] - 88) < 0.5 && Math.abs(ys[1] - 12) < 0.5, JSON.stringify(ys))
  // 兜底分支：含负值的持平序列仍是水平中线
  const flatNeg = sparkPaths([{ t: 0, v: -5 }, { t: 1, v: -5 }], 100, 1)
  const fys = coords(flatNeg.line).map((c) => c.y)
  assert.ok(fys.every((y) => Math.abs(y - 50) < 0.01), JSON.stringify(fys))
})
