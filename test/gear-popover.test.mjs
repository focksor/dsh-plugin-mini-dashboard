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
    assert.equal(p.container.querySelectorAll('input[type=checkbox]').length, 11) // 主开关+思维包含+吸附+8指标行(读写分开)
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

test('不可写时控件禁用且显示提示', async () => {
  const { services } = makeServices(false)
  const p = await renderPopover(services)
  try {
    for (const s of p.container.querySelectorAll('select')) assert.equal(s.disabled, true)
    assert.ok(p.container.textContent.includes('#configUnavailable'))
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
