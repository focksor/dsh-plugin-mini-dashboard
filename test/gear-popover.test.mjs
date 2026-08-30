import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  pretendToBeVisual: true,
  url: 'http://localhost/',
})
globalThis.window = dom.window
globalThis.document = dom.window.document
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const React = (await import('react')).default
const { createRoot } = await import('react-dom/client')
const { act } = React
const { GearPopover } = await import('../.testout/gear-popover.mjs')

function makeServices(writable = true) {
  const sets = []
  const value = {
    enabled: true, layout: 'grid', refreshMs: 2000, speedScope: 'current',
    includeSubSessions: false, cacheSplit: false,
    activeVisible: true, todaySessionsVisible: true, speedInVisible: true,
    speedOutVisible: true, todayInVisible: true, todayOutVisible: true, todayCacheVisible: true,
    metricTrends: ['speedIn:5m', 'speedOut:5m'],
  }
  return {
    sets,
    services: {
      writeErrorBox: { current: null },
      sessions: undefined,
      getConfig: () => value,
      subscribeConfig: () => () => {},
      subscribeWriteErrors: () => () => {},
      setConfig: (field, val) => sets.push([field, val]),
      configWritable: writable,
      t: (k) => `#${k}`,
      subscribeLocale: () => () => {},
      getLocaleRevision: () => 0,
      interval: () => () => {},
    },
  }
}

async function renderPopover(services) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(React.createElement(GearPopover, { services, onClose: () => {} })))
  return { container, unmount: async () => { await act(async () => root.unmount()); container.remove() } }
}

test('浮层渲染布局/刷新/速度范围控件与 7 个显隐开关', async () => {
  const { services } = makeServices()
  const p = await renderPopover(services)
  try {
    assert.equal(p.container.querySelectorAll('select').length, 6, '4 个全局 + 2 行速度趋势下拉')
    assert.equal(p.container.querySelectorAll('input[type=checkbox]').length, 15) // 主开关+思维包含+子代理用量+吸附 4 个全局开关 + 11 指标行（METRIC_BASE_ORDER 含 git 三项，Task 7）
    assert.ok(p.container.textContent.includes('#layout'))
    assert.ok(p.container.textContent.includes('#trendLabel'), '显示项标题右侧应有趋势线标识')
  } finally { await p.unmount() }
})

test('改布局经 setConfig 写扁平字段', async () => {
  const { services, sets } = makeServices()
  const p = await renderPopover(services)
  try {
    const selects = [...p.container.querySelectorAll('select')]
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(selects[0].__events ?? {}, '') // jsdom 无直接 handler 访问
      // 直接派发 change 事件
      selects[0].value = 'detail'
      selects[0].dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    assert.deepEqual(sets[0], ['layout', 'detail'])
  } finally { await p.unmount() }
})

test('速度单位行：文本输入逐键 setConfig、只读禁用', async () => {
  const { services, sets } = makeServices()
  const p = await renderPopover(services)
  try {
    assert.ok(p.container.textContent.includes('#speedUnit'), '应有速度单位标签')
    const input = p.container.querySelector('input[type=text]')
    assert.ok(input, '应有速度单位文本输入行')
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, 'tok')
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    assert.deepEqual(sets.at(-1), ['speedUnit', 'tok'])
    // 用户修正回归：输入含空格的单位原样入库，不 strip
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, ' t')
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    assert.deepEqual(sets.at(-1), ['speedUnit', ' t'])
  } finally { await p.unmount() }

  const ro = makeServices(false)
  const q = await renderPopover(ro.services)
  try {
    const input = q.container.querySelector('input[type=text]')
    assert.equal(input.disabled, true, '只读模式禁用输入')
  } finally { await q.unmount() }
})

test('不可写时控件禁用且显示提示', async () => {
  const { services } = makeServices(false)
  const p = await renderPopover(services)
  try {
    for (const s of p.container.querySelectorAll('select')) assert.equal(s.disabled, true)
    assert.ok(p.container.textContent.includes('#configUnavailable'))
  } finally { await p.unmount() }
})

// —— 与「设置」页的同构回归（共享 ConfigForm，字段结构以设置页为准）——

test('浮层与设置页同构：渲染「外观」分组与共享配置提示', async () => {
  const { services } = makeServices()
  const p = await renderPopover(services)
  try {
    const text = p.container.textContent
    assert.ok(text.includes('#secLook'), '应有「外观」独立分组（对齐设置页）')
    assert.ok(text.includes('#configHint'), '底部应有共享配置提示（对齐设置页）')
    const lookIdx = text.indexOf('#secLook')
    const snapIdx = text.indexOf('#snapToEdge')
    const fgIdx = text.indexOf('#fgTransparency')
    assert.ok(lookIdx !== -1 && snapIdx > lookIdx && fgIdx > snapIdx, '吸附与透明度应归入「外观」分组之后')
  } finally { await p.unmount() }
})

test('写失败时浮层显示写入失败摘要（fontSize 与设置页统一为 11）', async () => {
  const { services } = makeServices()
  services.writeErrorBox.current = 'disk full'
  const p = await renderPopover(services)
  try {
    const errEl = [...p.container.querySelectorAll('div')].find(
      (d) => d.children.length === 0 && d.textContent.includes('#writeFailed'),
    )
    assert.ok(errEl, '应渲染写入失败标签')
    assert.ok(errEl.textContent.includes('disk full'), '应带出失败原因')
    assert.equal(errEl.style.fontSize, '11px', '错误行字号与设置页统一')
  } finally { await p.unmount() }
})

test('点击遮罩触发 onClose', async () => {
  let closed = false
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const services = makeServices().services
  await act(async () => root.render(React.createElement(GearPopover, { services, onClose: () => { closed = true } })))
  const backdrop = container.querySelector('[data-testid=dsh-mdb-backdrop]')
  await act(async () => backdrop.dispatchEvent(new window.MouseEvent('click', { bubbles: true })))
  assert.equal(closed, true)
  await act(async () => root.unmount())
})

// —— 横向展开侧选择（贴近视口左缘时翻到可见一侧）——
// jsdom 无布局引擎：对 Element 原型的盒度量与视口宽度打桩后验证决策结果。
const POPOVER_W = 300
const BASE_OFFSET_LEFT = -(14 + POPOVER_W) // 左开样式下弹层相对父 padding box 的真实偏移

function stubPopoverMetrics() {
  // 注意：offsetWidth/offsetLeft 定义在 HTMLElement.prototype（jsdom 与 DOM 规范一致），
  // 打在 Element.prototype 会被 HTML 元素原型链上的原访问器遮蔽
  const origW = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, 'offsetWidth')
  const origL = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, 'offsetLeft')
  const isPop = (el) => el instanceof window.Element && el.classList.contains('dsh-mdb-popover')
  Object.defineProperty(window.HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get() { return isPop(this) ? POPOVER_W : origW?.get?.call(this) ?? 0 },
  })
  Object.defineProperty(window.HTMLElement.prototype, 'offsetLeft', {
    configurable: true,
    get() { return isPop(this) ? BASE_OFFSET_LEFT : origL?.get?.call(this) ?? 0 },
  })
  return () => {
    Object.defineProperty(window.HTMLElement.prototype, 'offsetWidth', origW ?? { configurable: true, value: 0 })
    Object.defineProperty(window.HTMLElement.prototype, 'offsetLeft', origL ?? { configurable: true, value: 0 })
  }
}

function setViewportWidth(vw) {
  const desc = Object.getOwnPropertyDescriptor(window, 'innerWidth')
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: vw })
  return () => {
    if (desc) Object.defineProperty(window, 'innerWidth', desc)
    else delete window.innerWidth
  }
}

async function renderInRect(left, right) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  container.getBoundingClientRect = () => ({ left, right, top: 40, bottom: 200, width: right - left, height: 160 })
  const root = createRoot(container)
  await act(async () => root.render(React.createElement(GearPopover, { services: makeServices().services, onClose: () => {} })))
  return {
    transform: () => container.querySelector('.dsh-mdb-popover')?.style.transform ?? '',
    unmount: async () => { await act(async () => root.unmount()); container.remove() },
  }
}

test('悬浮窗贴近视口左缘时配置面板翻到右侧可见处', async () => {
  const restoreMetrics = stubPopoverMetrics()
  const restoreVw = setViewportWidth(1024)
  let p
  try {
    p = await renderInRect(8, 248) // 吸附位置 x=8、悬浮窗宽 240
    // 目标落点 pickPopoverX(1024, 8, 248, 300) = { x: 262 }
    // 平移量 = 262 - (8 - 314) = 568
    assert.equal(p.transform(), 'translateX(568px)')
  } finally {
    if (p) await p.unmount()
    restoreMetrics()
    restoreVw()
  }
})

test('悬浮窗居中时左开空间充足，不做任何平移（行为不变）', async () => {
  const restoreMetrics = stubPopoverMetrics()
  const restoreVw = setViewportWidth(1024)
  let p
  try {
    p = await renderInRect(500, 740)
    // 理想左开落点 = 500-14-300 = 186 ≥ 边距 8，且与当前实际渲染位一致 → dx=0
    assert.equal(p.transform(), '')
  } finally {
    if (p) await p.unmount()
    restoreMetrics()
    restoreVw()
  }
})

test('极窄视口两侧都放不下时夹回视口内可见（overlap 兜底）', async () => {
  const restoreMetrics = stubPopoverMetrics()
  const restoreVw = setViewportWidth(500)
  let p
  try {
    p = await renderInRect(8, 492)
    // clamp 落点 x=8；平移量 = 8 - (8-314) = 314
    assert.equal(p.transform(), 'translateX(314px)')
  } finally {
    if (p) await p.unmount()
    restoreMetrics()
    restoreVw()
  }
})

test('#trend 趋势下拉整组写回：原位替换保序（三档选项）', async () => {
  const { services, sets } = makeServices()
  const p = await renderPopover(services)
  try {
    const sel = p.container.querySelector('[aria-label="speedIn-trend"]')
    assert.equal(sel.value, '5m', '初始值来自配置')
    assert.equal(sel.options.length, 4, '关闭+三档范围')
    await act(async () => {
      sel.value = '3m'
      sel.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    assert.deepEqual(sets[0], ['metricTrends', ['speedIn:3m', 'speedOut:5m']])
  } finally { await p.unmount() }
})

test('#trend 选关闭即整组移除该指标', async () => {
  const { services, sets } = makeServices()
  const p = await renderPopover(services)
  try {
    const sel = p.container.querySelector('[aria-label="speedOut-trend"]')
    await act(async () => {
      sel.value = 'off'
      sel.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    assert.deepEqual(sets[0], ['metricTrends', ['speedIn:5m']])
  } finally { await p.unmount() }
})

test('#trend 速度行从尾部追加未配置项；非速度行不再有下拉', async () => {
  const setsTail = []
  const value = {
    enabled: true, layout: 'grid', refreshMs: 2000, speedScope: 'current',
    includeSubSessions: false, cacheSplit: false,
    activeVisible: true, todaySessionsVisible: true, speedInVisible: true,
    speedOutVisible: true, todayInVisible: true, todayOutVisible: true, todayCacheVisible: true,
    metricTrends: ['speedIn:5m'],
  }
  const tailServices = {
    writeErrorBox: { current: null }, sessions: undefined,
    getConfig: () => value,
    subscribeConfig: () => () => {},
    subscribeWriteErrors: () => () => {},
    setConfig: (field, val) => setsTail.push([field, val]),
    configWritable: true,
    t: (k) => `#${k}`,
    subscribeLocale: () => () => {},
    getLocaleRevision: () => 0,
    interval: () => () => {},
  }
  const p = await renderPopover(tailServices)
  try {
    assert.equal(p.container.querySelector('[aria-label="active-trend"]'), null, '非速度指标不渲染趋势下拉')
    assert.equal(p.container.querySelectorAll('[aria-label$="-trend"]').length, 2, '仅两个速度行有下拉')
    const sel = p.container.querySelector('[aria-label="speedOut-trend"]')
    assert.equal(sel.value, 'off')
    await act(async () => {
      sel.value = '1m'
      sel.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    assert.deepEqual(setsTail[0], ['metricTrends', ['speedIn:5m', 'speedOut:1m']])
  } finally { await p.unmount() }
  const ro = makeServices(false).services
  const q = await renderPopover(ro)
  try {
    for (const s of q.container.querySelectorAll('select')) assert.equal(s.disabled, true)
  } finally { await q.unmount() }
})
