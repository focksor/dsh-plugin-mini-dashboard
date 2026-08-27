import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' })
globalThis.window = dom.window
globalThis.document = dom.window.document
// 修复注：与 float/gear-popover 测试约定一致，声明 act 渲染环境，消除 10 条告警
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const React = (await import('react')).default
const { createRoot } = await import('react-dom/client')
const { act } = React
const { GridLayout, DetailLayout, CompactLayout } = await import('../.testout/layouts.mjs')
const { TrendBuffer } = await import('../src/core/trend.ts')
import { CONFIG_DEFAULTS } from '../src/config.ts'

// 修复注：brief 硬编码 NOW = 1_800_000_000_000（≈2027-01-15），晚于现实时钟时样本全部为「未来点」，
// series() 按 t <= nowMs 裁剪后恒为空，测试 1/2 断言的 svg 永远画不出来。改为真实时钟回拨 120s：
// 样本在任意执行时刻恒为「2–3 分钟前」——落在 5m 窗口内、1m 窗口外，与原断言语义完全一致。
const NOW = Date.now() - 120_000

function fedBuf() {
  const buf = new TrendBuffer()
  buf.push(NOW - 60_000, [1, 2, 10, 20, 100, 50, 7, 8])
  buf.push(NOW - 30_000, [2, 3, 14, 26, 140, 66, 9, 9])
  buf.push(NOW, [3, 4, 18, 32, 180, 82, 11, 10])
  return buf
}

async function renderComp(el) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(el))
  return { container, unmount: async () => { await act(async () => root.unmount()); container.remove() } }
}

const t = (k) => k

test('Grid：趋势条带与数值同一行（固定宽度右对齐芯片）', async () => {
  const cfg = { ...CONFIG_DEFAULTS, metricTrends: ['speedIn:5m'] }
  const p = await renderComp(React.createElement(GridLayout, {
    view: { activeCount: 0, todayCount: 0, todayIn: 0, todayOut: 0, todayCacheRead: 0, todayCacheWrite: 0, speedIn: 12, speedOut: 5 },
    cfg, t, buf: fedBuf(),
  }))
  try {
    // 用户二次修正（Task 3c）：条带不再独占一行，与数值共用横向 flex 首行
    const strips = p.container.querySelectorAll('.dsh-mdb-trend')
    assert.equal(strips.length, 1)
    const wrap = strips[0]
    assert.equal(wrap.style.position, 'relative')
    assert.equal(wrap.style.width, '56px', '同行情内固定独立宽度')
    assert.equal(wrap.style.marginLeft, 'auto', '条带右对齐于数值行')
    assert.equal(wrap.style.flexShrink, '0')
    const rowEl = wrap.parentElement
    assert.equal(rowEl.style.display, 'flex', '与数值同行')
    const valueSpanInRow = rowEl.querySelector('span')
    assert.notEqual(valueSpanInRow, null, '数值与条带同一父容器')
    assert.equal(rowEl.style.alignItems, 'flex-end', '条带底边对齐文字底边')
    const svgInStrip = wrap.querySelector('svg')
    assert.equal(svgInStrip.querySelectorAll('path').length, 2)
    assert.equal(svgInStrip.getAttribute('preserveAspectRatio'), 'none')
  } finally { await p.unmount() }
})

test('Detail：仅描边一条 path 且不破坏行结构', async () => {
  const cfg = { ...CONFIG_DEFAULTS, layout: 'detail', metricTrends: ['speedIn:5m', 'speedOut:5m'] }
  const p = await renderComp(React.createElement(DetailLayout, {
    view: { activeCount: 0, todayCount: 0, todayIn: 0, todayOut: 0, todayCacheRead: 0, todayCacheWrite: 0, speedIn: 12, speedOut: 5 },
    cfg, t, buf: fedBuf(),
  }))
  try {
    const strips = p.container.querySelectorAll('.dsh-mdb-trend')
    assert.equal(strips.length, 2)
    for (const s of strips) assert.equal(s.querySelectorAll('path').length, 1)
    // 不重叠契约（Task 3b）：条带为常规文档流，行容器由单行变为「行内容+条带」两段
    const svgsPathOnly = [...strips].map((s) => s.querySelector('svg'))
    for (const s of svgsPathOnly) {
      const wrap = s.closest('.dsh-mdb-trend')
      assert.equal(wrap.style.position, 'relative')
      assert.equal(wrap.parentElement.children.length, 2, '行内容 + 条带两段')
    }
  } finally { await p.unmount() }
})

test('未配置/缓冲不足两点时不渲染；Compact 恒为 0', async () => {
  const props = (metricTrends) => ({
    view: { activeCount: 0, todayCount: 0, todayIn: 0, todayOut: 0, todayCacheRead: 0, todayCacheWrite: 0, speedIn: 12, speedOut: 5 },
    cfg: { ...CONFIG_DEFAULTS, metricTrends }, t,
  })
  const none = await renderComp(React.createElement(GridLayout, { ...props(['active:1m']), buf: fedBuf() }))
  assert.equal(none.container.querySelectorAll('.dsh-mdb-trend').length, 0)
  await none.unmount()
  const thin = await renderComp(React.createElement(GridLayout, { ...props(['speedIn:1m']), buf: (() => { const b = new TrendBuffer(); b.push(NOW, [0,0,1,0,0,0,0,0]); return b })() }))
  assert.equal(thin.container.querySelectorAll('.dsh-mdb-trend').length, 0)
  await thin.unmount()
  const compact = await renderComp(React.createElement(CompactLayout, { ...props(['speedIn:5m']), buf: fedBuf() }))
  assert.equal(compact.container.querySelectorAll('.dsh-mdb-trend').length, 0)
  await compact.unmount()
})
