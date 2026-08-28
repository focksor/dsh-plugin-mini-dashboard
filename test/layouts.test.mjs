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
  buf.push(NOW - 60_000, [10, 20])
  buf.push(NOW - 30_000, [14, 26])
  buf.push(NOW, [18, 32])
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
    assert.equal(wrap.style.flexShrink, '1', '条带可收缩（基准 56px，份额 ~99%：56×1 vs 数值×0.05）')
    assert.equal(wrap.style.minWidth, '28px')
    // 用户七次修正（Task 3h）：恒显底边线已删除，防回归反断言
    assert.equal(wrap.style.borderBottomWidth, '', '不应存在恒显底边线')
    const rowEl = wrap.parentElement
    assert.equal(rowEl.style.display, 'flex', '与数值同行')
    const valueSpanInRow = rowEl.querySelector('span')
    assert.notEqual(valueSpanInRow, null, '数值与条带同一父容器')
    // 数值省略保护
    assert.equal(valueSpanInRow.style.overflow, 'hidden')
    assert.equal(valueSpanInRow.style.textOverflow, 'ellipsis')
    // 数值保宽契约（侵入修复）：数值是极低权重收缩项（0.05），条带触及 28px 下限前
    // 数值不参与收缩、不出现省略号；条带触底后溢出才由数值吸收。
    assert.equal(valueSpanInRow.style.flexShrink, '0.05', '数值收缩权重远低于条带——条带先让位')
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
  const none = await renderComp(React.createElement(GridLayout, { ...props(['todayIn:5m']), buf: fedBuf() }))
  assert.equal(none.container.querySelectorAll('.dsh-mdb-trend').length, 0)
  await none.unmount()
  const thin = await renderComp(React.createElement(GridLayout, { ...props(['speedIn:1m']), buf: (() => { const b = new TrendBuffer(); b.push(NOW, [1, 0]); return b })() }))
  assert.equal(thin.container.querySelectorAll('.dsh-mdb-trend').length, 0)
  await thin.unmount()
  const compact = await renderComp(React.createElement(CompactLayout, { ...props(['speedIn:5m']), buf: fedBuf() }))
  assert.equal(compact.container.querySelectorAll('.dsh-mdb-trend').length, 0)
  await compact.unmount()
})

// ===== 高度比例填充（fillV）：与宽度 minmax 列的「铺满」语义对齐 =====

const FILL_VIEW = { activeCount: 1, todayCount: 2, todayIn: 0, todayOut: 0, todayCacheRead: 0, todayCacheWrite: 0, speedIn: 12, speedOut: 5 }

test('Grid fillV：根高度 100% 且行模板按 ceil(格数/列数) 1fr 均分；卡内内容组垂直居中；缺省零影响', async () => {
  const p = await renderComp(React.createElement(GridLayout, { view: FILL_VIEW, cfg: { ...CONFIG_DEFAULTS }, t, fillV: true }))
  try {
    const root = p.container.firstElementChild
    assert.equal(root.style.height, '100%')
    assert.equal(root.style.gridTemplateRows, 'repeat(4, minmax(min-content, 1fr))', '默认 8 格 / 2 列 → 4 行均分')
    for (const c of root.children) assert.equal(c.style.justifyContent, 'center', '拉伸后卡内内容组垂直居中，不留白在底')
  } finally { await p.unmount() }

  // 非整除：只显示 5 个指标 → ceil(5/2)=3 行
  const partialCfg = { ...CONFIG_DEFAULTS, todayInVisible: false, todayOutVisible: false, cacheReadVisible: false }
  const q = await renderComp(React.createElement(GridLayout, { view: FILL_VIEW, cfg: partialCfg, t, fillV: true }))
  try {
    assert.equal(q.container.firstElementChild.style.gridTemplateRows, 'repeat(3, minmax(min-content, 1fr))')
  } finally { await q.unmount() }

  // 缺省（floatHeight=-1 的 auto 内容模式）：不得出现任何填充键
  const auto = await renderComp(React.createElement(GridLayout, { view: FILL_VIEW, cfg: { ...CONFIG_DEFAULTS }, t }))
  try {
    const root = auto.container.firstElementChild
    assert.equal(root.style.height, '', 'auto 模式不设置显式高度')
    assert.equal(root.style.gridTemplateRows, '', 'auto 模式无行模板')
    assert.equal(root.children[0].style.justifyContent, '', 'auto 模式内容保持顶部自然排布')
  } finally { await auto.unmount() }
})

test('Detail fillV：根 100% 且每行块 flex 均分富余空间、内容组居中；缺省零影响', async () => {
  const cfg = { ...CONFIG_DEFAULTS, layout: 'detail' }
  const p = await renderComp(React.createElement(DetailLayout, { view: FILL_VIEW, cfg, t, fillV: true }))
  try {
    const root = p.container.firstElementChild
    assert.equal(root.style.height, '100%')
    const blocks = [...root.children]
    assert.ok(blocks.length >= 8)
    for (const b of blocks) {
      assert.equal(b.style.flex, '1 0 auto', '每行 grow 均分 / shrink 0 保内容下限')
      assert.equal(b.style.justifyContent, 'center', '拉伸块内「行线 + 条带」内容组垂直居中')
    }
  } finally { await p.unmount() }

  const auto = await renderComp(React.createElement(DetailLayout, { view: FILL_VIEW, cfg, t }))
  try {
    const root = auto.container.firstElementChild
    assert.equal(root.style.height, '')
    for (const b of root.children) assert.equal(b.style.flex, '', '缺省不改行块弹性')
    assert.equal(root.children[0].style.justifyContent, '', '缺省不改行内排布')
  } finally { await auto.unmount() }
})

test('Compact fillV：单行垂直居中；缺省零影响', async () => {
  const cfg = { ...CONFIG_DEFAULTS, layout: 'compact' }
  const p = await renderComp(React.createElement(CompactLayout, { view: FILL_VIEW, cfg, t, fillV: true }))
  try {
    const root = p.container.firstElementChild
    assert.equal(root.style.display, 'flex')
    assert.equal(root.style.alignItems, 'center')
    assert.equal(root.style.height, '100%')
  } finally { await p.unmount() }

  const auto = await renderComp(React.createElement(CompactLayout, { view: FILL_VIEW, cfg, t }))
  try {
    const root = auto.container.firstElementChild
    assert.equal(root.style.display, '')
    assert.equal(root.style.alignItems, '')
    assert.equal(root.style.height, '')
  } finally { await auto.unmount() }
})
