import { test } from 'node:test'
import assert from 'node:assert/strict'
import { POPOVER_GAP, clampFloatSize, clampPosToViewport, pickPopoverX } from '../src/core/position.ts'

const VP_BIG = { w: 1920, h: 1080 }
const VP_SMALL = { w: 1200, h: 800 }

test('视口内坐标原样保留', () => {
  const out = clampPosToViewport({ x: 100, y: 80 }, { w: 200, h: 160 }, VP_SMALL)
  assert.deepEqual(out, { x: 100, y: 80 })
})

test('恢复坐标越出右/下边界时夹回：另一窗口拖到大屏右下的坐标在小窗仍可见', () => {
  // 真实事故值：大屏 (1682,714)，宽 200 高 192；小窗只有 1200x800
  const out = clampPosToViewport({ x: 1682, y: 714 }, { w: 200, h: 192 }, VP_SMALL)
  assert.equal(out.x, VP_SMALL.w - 200 - 8)
  assert.equal(out.y, VP_SMALL.h - 192 - 8)
})

test('恢复坐标为负或小于边距时夹回左/上边界', () => {
  const out = clampPosToViewport({ x: -500, y: -50 }, { w: 240, h: 160 }, VP_SMALL)
  assert.equal(out.x, 8)
  assert.equal(out.y, 8)
})

test('窗口比面板还小时贴住左上，不产生 NaN/无穷', () => {
  const out = clampPosToViewport({ x: 50, y: 60 }, { w: 1400, h: 900 }, { w: 1000, h: 700 })
  assert.ok(Number.isFinite(out.x) && Number.isFinite(out.y))
  assert.equal(out.x, 8)
  assert.equal(out.y, 8)
})

test('高度自适应（null）按估计高度参与夹取', () => {
  // h=null → 用估计 160：y 越界 → 夹回 vp.h-160-8
  const out = clampPosToViewport({ x: 10, y: 790 }, { w: 200, h: null, fallbackH: 160 }, VP_SMALL)
  assert.equal(out.y, VP_SMALL.h - 160 - 8)
})

test('clampFloatSize：恢复宽度收进视口（对齐拉伸路径的上下限语义）', () => {
  const size = clampFloatSize({ w: 1400, h: 900 }, VP_SMALL)
  assert.equal(size.w, Math.max(VP_SMALL.w - 40, 240))
  assert.equal(size.h, Math.max(VP_SMALL.h - 40, 160))
  const ok = clampFloatSize({ w: 300, h: 300 }, VP_BIG)
  assert.deepEqual(ok, { w: 300, h: 300 })
})

test('pickPopoverX：左侧空间充足时维持左开语义（默认不变）', () => {
  const out = pickPopoverX(1200, 500, 740, 300)
  assert.deepEqual(out, { x: 500 - POPOVER_GAP - 300, side: 'left' })
})

test('pickPopoverX：悬浮窗贴近视口左缘时翻到右侧可见处（本 bug 主场景）', () => {
  // 拖拽下限 x=4 / 吸附 x=8：左开时面板右缘 ≈ 8-14 < 0，整窗出视口
  const out = pickPopoverX(1024, 8, 248, 300)
  assert.deepEqual(out, { x: 262, side: 'right' })
})

test('pickPopoverX：贴近视口右缘时仍优先左开（对称场景）', () => {
  const out = pickPopoverX(1024, 776, 1016, 300)
  assert.deepEqual(out, { x: 776 - POPOVER_GAP - 300, side: 'left' })
})

test('pickPopoverX：两侧都放不下且左右等宽时夹回视口左缘（保持左开偏好）', () => {
  const out = pickPopoverX(800, 246, 554, 300)
  assert.equal(out.side, 'overlap')
  assert.equal(out.x, 8)
})

test('pickPopoverX：两侧都放不下时取剩余更大的一侧并夹取', () => {
  // 左剩 22、右剩 238 → 右侧，理想 x=568 超上界则夹到 vw-W-margin
  const out = pickPopoverX(800, 30, 554, 300)
  assert.equal(out.side, 'overlap')
  assert.equal(out.x, Math.max(800 - 300 - 8, 8))
})

test('pickPopoverX：面板比视口还宽时反转保护贴住左边距，不产生 NaN', () => {
  const out = pickPopoverX(360, 20, 340, 400)
  assert.equal(out.side, 'overlap')
  assert.ok(Number.isFinite(out.x))
  assert.equal(out.x, 8)
})
