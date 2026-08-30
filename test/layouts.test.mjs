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
const { GridLayout, DetailLayout, CompactLayout, metricCells } = await import('../.testout/layouts.mjs')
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

test('Grid：趋势条带为右侧通栏轨道（跨数值+标签两行，零线锚定内容底）', async () => {
  const cfg = { ...CONFIG_DEFAULTS, metricTrends: ['speedIn:5m'] }
  const p = await renderComp(React.createElement(GridLayout, {
    view: { activeCount: 0, todayCount: 0, todayIn: 0, todayOut: 0, todayCacheRead: 0, todayCacheWrite: 0, speedIn: 12, speedOut: 5 },
    cfg, t, buf: fedBuf(),
  }))
  try {
    // 悬空修复（用户修正）：条带不再夹在数值行与标签行之间（零线悬于卡 50% 高度），
    // 改为右列通栏轨道——纵跨两行、撑满内容高，零线（条带底边）= 卡片内容底。
    const strips = p.container.querySelectorAll('.dsh-mdb-trend')
    assert.equal(strips.length, 1)
    const wrap = strips[0]
    assert.equal(wrap.style.position, 'relative')
    assert.equal(wrap.style.gridColumn, '2', '条带占右侧轨道列')
    assert.equal(wrap.style.gridRow, '1 / 3', '条带纵跨数值行与标签行')
    assert.equal(wrap.style.alignSelf, 'stretch', '轨道撑满两行总高')
    assert.equal(wrap.style.height, '100%', '曲线铺满轨道高（不再钉在 16px）')
    assert.equal(wrap.style.width, '100%', '宽度由轨道列（56px）约束')
    // 用户七次修正（Task 3h）：恒显底边线已删除，防回归反断言
    assert.equal(wrap.style.borderBottomWidth, '', '不应存在恒显底边线')
    // 卡片内容为两列网格：左列文字（数值上/标签下，28px 保底防截断），右列 56px 固定轨道
    const grid = wrap.parentElement
    assert.equal(grid.style.display, 'grid', '卡片内容为文字列 + 轨道列网格')
    assert.equal(grid.style.gridTemplateColumns, 'minmax(28px, 1fr) 56px', '文字列 28px 保底、轨道列固定 56px')
    assert.equal(grid.style.columnGap, '6px')
    assert.equal(grid.style.rowGap, '1px')
    assert.equal(grid.children.length, 3, '数值 + 标签 + 轨道条带')
    const valueSpan = grid.children[0]
    assert.equal(valueSpan.style.gridColumn, '1', '数值在左列上行')
    assert.equal(valueSpan.style.gridRow, '1')
    assert.equal(valueSpan.style.overflow, 'hidden')
    assert.equal(valueSpan.style.textOverflow, 'ellipsis')
    const labelSpan = grid.children[1]
    assert.equal(labelSpan.style.gridColumn, '1', '标签在左列下行')
    assert.equal(labelSpan.style.gridRow, '2')
    // 曲线与文字分列——结构上不可能重叠（侵入修复的网格化表达）
    const svgInStrip = wrap.querySelector('svg')
    assert.equal(svgInStrip.querySelectorAll('path').length, 2)
    assert.equal(svgInStrip.getAttribute('preserveAspectRatio'), 'none')
  } finally { await p.unmount() }
})

test('Grid：未配置趋势的卡片无轨道列（文字独占整卡宽）', async () => {
  const cfg = { ...CONFIG_DEFAULTS, metricTrends: [] }
  const p = await renderComp(React.createElement(GridLayout, {
    view: { activeCount: 0, todayCount: 0, todayIn: 0, todayOut: 0, todayCacheRead: 0, todayCacheWrite: 0, speedIn: 12, speedOut: 5 },
    cfg, t, buf: fedBuf(),
  }))
  try {
    assert.equal(p.container.querySelectorAll('.dsh-mdb-trend').length, 0)
    const card = p.container.firstElementChild.firstElementChild
    assert.equal(card.style.display, 'flex', '无趋势卡片保持 flex 单列，不预留轨道')
  } finally { await p.unmount() }
})

test('速度卡片按 speedUnit 渲染 num+unit/s；空单位回退 num/s', async () => {
  const view = { activeCount: 0, todayCount: 0, todayIn: 0, todayOut: 0, todayCacheRead: 0, todayCacheWrite: 0, speedIn: 12, speedOut: 5 }
  const render = (cfg) => renderComp(React.createElement(GridLayout, { view, cfg, t }))
  // 数字格式契约不变：<100 保留 1 位小数（12 → 12.0、5 → 5.0），仅后缀随单位
  const def = await render({ ...CONFIG_DEFAULTS, metricTrends: [] })
  try {
    assert.ok(def.container.textContent.includes('12.0t/s'), `默认单位 t：${def.container.textContent}`)
    assert.ok(def.container.textContent.includes('5.0t/s'), '输出速度共用同一单位')
  } finally { await def.unmount() }
  const custom = await render({ ...CONFIG_DEFAULTS, metricTrends: [], speedUnit: 'tok' })
  try {
    assert.ok(custom.container.textContent.includes('12.0tok/s'))
    assert.ok(custom.container.textContent.includes('5.0tok/s'))
  } finally { await custom.unmount() }
  const empty = await render({ ...CONFIG_DEFAULTS, metricTrends: [], speedUnit: '' })
  try {
    assert.ok(empty.container.textContent.includes('12.0/s'), '空单位回退 num/s')
    assert.equal(empty.container.textContent.includes('12.0t/s'), false)
  } finally { await empty.unmount() }
  // 用户修正回归：单位空格原样保留（走 .testout 构建产物的真实显示路径）
  const spaced = await render({ ...CONFIG_DEFAULTS, metricTrends: [], speedUnit: ' t' })
  try {
    assert.ok(spaced.container.textContent.includes('12.0 t/s'), `空格应保留：${spaced.container.textContent}`)
  } finally { await spaced.unmount() }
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
    assert.equal(root.style.gridTemplateRows, 'repeat(6, minmax(min-content, 1fr))', '默认 11 格 / 2 列 → 6 行均分（git 三指标默认可见）')
    for (const c of root.children) assert.equal(c.style.justifyContent, 'center', '拉伸后卡内内容组垂直居中，不留白在底')
  } finally { await p.unmount() }

  // 非整除：隐藏输入/输出两项 → 9 格（11 默认 − 2）/ 2 列 → ceil(9/2)=5 行
  const partialCfg = { ...CONFIG_DEFAULTS, todayInVisible: false, todayOutVisible: false }
  const q = await renderComp(React.createElement(GridLayout, { view: FILL_VIEW, cfg: partialCfg, t, fillV: true }))
  try {
    assert.equal(q.container.firstElementChild.style.gridTemplateRows, 'repeat(5, minmax(min-content, 1fr))')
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

// ===== git 三指标格（Task 7：DashView 追加 gitBranch/gitChanges + cellValues/VIS_FLAG 三 case）=====

const noopT = (key) => key

const EMPTY_VIEW = {
  activeCount: 0, todayCount: 0, todayIn: 0, todayOut: 0,
  todayCacheRead: 0, todayCacheWrite: 0, speedIn: 0, speedOut: 0,
}

test('git 三指标格：分支/变更/组合按格式渲染', () => {
  const view = {
    ...EMPTY_VIEW,
    gitBranch: 'main',
    gitChanges: { files: 3, additions: 42, deletions: 7 },
  }
  const cells = metricCells(view, { ...CONFIG_DEFAULTS, metricOrder: ['gitBranch', 'gitChanges', 'gitStatus'] }, noopT)
  assert.deepEqual(
    cells.map((c) => [c.key, c.value]),
    [
      ['gitBranch', 'main'],
      ['gitChanges', '3 · +42 -7'],
      ['gitStatus', 'main · 3 · +42 -7'],
    ],
  )
})

test('git 三指标格：null 不可用显示占位符；隐藏开关生效', () => {
  const view = { ...EMPTY_VIEW, gitBranch: null, gitChanges: null }
  const cells = metricCells(view, { ...CONFIG_DEFAULTS, metricOrder: ['gitBranch', 'gitChanges', 'gitStatus'], gitChangesVisible: false }, noopT)
  assert.deepEqual(
    cells.map((c) => [c.key, c.value]),
    [
      ['gitBranch', '—'],
      ['gitStatus', '—'],
    ],
  )
})
