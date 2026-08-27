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
const { FooterEntry } = await import('../.testout/footer-entry.mjs')
const { CONFIG_DEFAULTS } = await import('../src/config.ts')

const NOW = Date.now()

function makeServices(overrides = {}) {
  const rows = {
    s1: {
      id: 's1', running: true, blank: false, updatedAt: NOW,
      projectionValues: { tokenUsage: { uncachedInputTokens: 1000, outputTokens: 2000, cacheReadTokens: 500, cacheWriteTokens: 300 } },
    },
    s2: {
      id: 's2', running: false, blank: false, updatedAt: NOW,
      projectionValues: { tokenUsage: { uncachedInputTokens: 10, outputTokens: 20 } },
    },
    sBlank: { id: 'sBlank', running: false, blank: true, updatedAt: NOW },
    sSub: { id: 'sSub', origin: 'subagent', blank: false, updatedAt: NOW, projectionValues: { tokenUsage: { outputTokens: 999999 } } },
  }
  let value = { ...CONFIG_DEFAULTS, ...overrides }
  const listeners = new Set()
  const writeErrorListeners = new Set()
  const sets = []
  const writeErrorBox = { current: null }
  const listSnapshot = { ids: Object.keys(rows), byId: rows, current: 's1' }
  return {
    sets,
    setValue(next) { value = next; for (const l of listeners) l() },
    failNextWrite(msg) {
      writeErrorBox.current = msg
      for (const l of writeErrorListeners) l()
    },
    services: {
      writeErrorBox,
      sessions: {
        list: { getSnapshot: () => listSnapshot, subscribe: () => () => {} },
      },
      getConfig: () => value,
      subscribeConfig: (cb) => { listeners.add(cb); return () => listeners.delete(cb) },
      subscribeWriteErrors: (cb) => { writeErrorListeners.add(cb); return () => writeErrorListeners.delete(cb) },
      setConfig: (field, val) => {
        if (writeErrorBox.current !== null && !value.enabled) return
        sets.push([field, val])
      },
      configWritable: true,
      t: (k) => `#${k}`,
      interval: () => () => {},
    },
  }
}

async function renderEntry(services, wide = true) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(React.createElement(FooterEntry, { wide, services })))
  return { container, unmount: async () => { await act(async () => root.unmount()); container.remove() } }
}

function click(el) {
  return act(async () => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })))
}

test('展开态渲染 chip，点击后弹出悬浮仪表盘（含指标）', async () => {
  const { services } = makeServices()
  const p = await renderEntry(services)
  try {
    assert.ok(!p.container.querySelector('.dsh-mdb-float'), '初始无悬浮窗')
    await click(p.container.querySelector('.dsh-mdb-chip'))
    const floatEl = p.container.querySelector('.dsh-mdb-float')
    assert.ok(floatEl, '点击 chip 后出现悬浮窗')
    assert.ok(floatEl.textContent.includes('dashboard'), '标题 dashboard')
    assert.ok(floatEl.textContent.includes('1.0K'), `今日输入格式化: ${floatEl.textContent}`)
    assert.ok(!floatEl.textContent.includes('999999'), '子代理行不计入')
  } finally { await p.unmount() }
})

test('拖动标题栏更新位置并把 posX/posY 写回配置', async () => {
  const { services, sets } = makeServices()
  const p = await renderEntry(services)
  try {
    await click(p.container.querySelector('.dsh-mdb-chip'))
    const handle = p.container.querySelector('.dsh-mdb-drag')
    const downEv = new window.MouseEvent('mousedown', { bubbles: true, clientX: 100, clientY: 100 })
    await act(async () => handle.dispatchEvent(downEv))
    await act(async () => window.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 160, clientY: 150 })))
    await act(async () => window.dispatchEvent(new window.MouseEvent('mouseup', {})))
    assert.ok(p.container.querySelector('.dsh-mdb-float').style.left === '64px' || sets.some(([f]) => f === 'posX'), '位置已应用或写回')
    assert.deepEqual(sets.map(([f]) => f).sort(), ['posX', 'posY'].sort())
  } finally { await p.unmount() }
})

test('gridColumns 生效于网格列数', async () => {
  const { services } = makeServices({ gridColumns: 3 })
  const p = await renderEntry(services)
  try {
    await click(p.container.querySelector('.dsh-mdb-chip'))
    const grid = p.container.querySelector('.dsh-mdb-float > div:last-child > div[style*="grid"]')
    assert.ok(grid || p.container.innerHTML.includes('repeat(3'), '网格模板包含 repeat(3')
    assert.ok(p.container.innerHTML.includes('repeat(3'))
  } finally { await p.unmount() }
})

test('下拉选项使用不透明主题色（Canvas）避免白底白字', async () => {
  const { services } = makeServices()
  const p = await renderEntry(services)
  try {
    await click(p.container.querySelector('.dsh-mdb-chip'))
    await click([...p.container.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'settings'))
    const select = [...p.container.querySelectorAll('select')][0]
    assert.ok(String(select.getAttribute('style')).toLowerCase().includes('background: canvas'), String(select.getAttribute('style')))
    const optionStyle = select.querySelector('option').getAttribute('style') ?? ''
    assert.ok(optionStyle.toLowerCase().includes('canvas'), optionStyle)
  } finally { await p.unmount() }
})

test('rail 分支保持：collapsedEnabled 默认关闭隐藏，开启后显示单列视图', async () => {
  const off = makeServices()
  const pOff = await renderEntry(off.services, false)
  try { assert.equal(pOff.container.querySelector('.dsh-mdb-rail'), null) } finally { await pOff.unmount() }

  const on = makeServices({ collapsedEnabled: true })
  const pOn = await renderEntry(on.services, false)
  try {
    const rail = pOn.container.querySelector('.dsh-mdb-rail')
    assert.ok(rail)
    assert.ok(rail.textContent.includes('#active'))
  } finally { await pOn.unmount() }
})


test('总开关关闭：chip 置灰保留，打开悬浮窗显示恢复提示而非消失', async () => {
  const m = makeServices()
  const p = await renderEntry(m.services)
  try {
    await click(p.container.querySelector('.dsh-mdb-chip'))
    assert.ok(p.container.querySelector('.dsh-mdb-float'), '开启时悬浮窗在')
    await act(async () => m.setValue({ ...CONFIG_DEFAULTS, enabled: false }))
    assert.equal(p.container.querySelector('.dsh-mdb-chip').getAttribute('data-disabled'), 'true', 'chip 置灰标记')
    const floatEl = p.container.querySelector('.dsh-mdb-float')
    assert.ok(floatEl, '悬浮窗不卸载')
    assert.ok(floatEl.textContent.includes('#disabledHint'), '显示恢复提示')
  } finally { await p.unmount() }
})

test('写入失败显性化：浮层出现失败行', async () => {
  const m = makeServices()
  const p = await renderEntry(m.services)
  try {
    await click(p.container.querySelector('.dsh-mdb-chip'))
    await click([...p.container.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'settings'))
    await act(async () => m.failNextWrite('SETTINGS_CONFLICT'))
    const fl = p.container.querySelector('.dsh-mdb-float')
    assert.ok(fl.textContent.includes('#writeFailed'))
    assert.ok(p.container.textContent.includes('SETTINGS_CONFLICT'))
  } finally { await p.unmount() }
})
