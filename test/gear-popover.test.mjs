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
    assert.equal(p.container.querySelectorAll('select').length, 4)
    assert.equal(p.container.querySelectorAll('input[type=checkbox]').length, 10) // 主开关+思维包含+缓存拆分+7显隐 // 主开关+缓存拆分+7 显隐
    assert.ok(p.container.textContent.includes('#layout'))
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
