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
const { OverlayRoot } = await import('../.testout/overlay-root.mjs')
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
  }
  let value = { ...CONFIG_DEFAULTS, ...overrides }
  const listeners = new Set()
  const writeErrorListeners = new Set()
  const sets = []
  const writeErrorBox = { current: null }
  const listSnapshot = { ids: Object.keys(rows), byId: rows, current: 's1' }
  return {
    sets,
    setValue(next) {
      value = next
      for (const l of listeners) l()
      for (const l of writeErrorListeners) l()
    },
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
      // 模拟真实链路：写成功后宿主推送新快照
      setConfig(field, val) {
        sets.push([field, val])
        value = { ...value, [field]: val }
        for (const l of listeners) l()
        for (const l of writeErrorListeners) l()
      },
      configWritable: true,
      t: (k) => `#${k}`,
      interval: () => () => {},
    },
  }
}

async function renderEl(el, props) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(React.createElement(el, props)))
  return { container, unmount: async () => { await act(async () => root.unmount()); container.remove() } }
}

function click(selOrEl) {
  const el = typeof selOrEl === 'string' ? document.querySelector(selOrEl) : selOrEl
  return act(async () => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })))
}

test('#1 展开态侧边栏零残留：wide 时 FooterEntry 为 null', async () => {
  const m = makeServices({ collapsedEnabled: true })
  const p = await renderEl(FooterEntry, { wide: true, services: m.services })
  try {
    assert.equal(p.container.innerHTML, '')
  } finally { await p.unmount() }
})

test('overlay：Tab 常驻；点击开/关悬浮窗', async () => {
  const m = makeServices()
  const p = await renderEl(OverlayRoot, { services: m.services })
  try {
    assert.ok(p.container.querySelector('.dsh-mdb-tab'), '右缘 Tab 存在')
    assert.ok(p.container.querySelector('.dsh-mdb-float'), '初始 open=true 悬浮窗应在')
    await click(p.container.querySelector('.dsh-mdb-tab'))
    assert.equal(p.container.querySelector('.dsh-mdb-float'), null, '再次点击 Tab 关闭悬浮窗')
    await click(p.container.querySelector('.dsh-mdb-tab'))
    assert.ok(p.container.querySelector('.dsh-mdb-float'), '再点恢复')
  } finally { await p.unmount() }
})

test('#2 不启用面板时悬浮窗隐藏，点 Tab 一键恢复（写回 enabled）', async () => {
  const m = makeServices({ enabled: false })
  const p = await renderEl(OverlayRoot, { services: m.services })
  try {
    assert.equal(p.container.querySelector('.dsh-mdb-float'), null, '停用时无悬浮窗')
    await click(p.container.querySelector('.dsh-mdb-tab'))
    assert.deepEqual(m.sets[0], ['enabled', true], '点击 Tab 写回 enabled:true')
    assert.ok(p.container.querySelector('.dsh-mdb-float'), '随后悬浮窗出现')
  } finally { await p.unmount() }
})

test('#3 透明度生效且配置打开时强制 ≥0.9', async () => {
  const m = makeServices({ floatOpacity: 60 })
  const p = await renderEl(OverlayRoot, { services: m.services })
  try {
    const getFloat = () => p.container.querySelector('.dsh-mdb-float')
    assert.equal(getFloat().style.opacity, '0.6', '常规态应用配置透明度')
    await click(getFloat().querySelector('[aria-label=settings]'))
    assert.equal(Number(getFloat().style.opacity), 0.9, '配置浮层打开时抬升至 0.9')
    await click(getFloat().querySelector('[aria-label=settings]'))
    assert.equal(getFloat().style.opacity, '0.6', '关闭配置后回落')
  } finally { await p.unmount() }
})

test('拖动标题栏更新位置并把 posX/posY 写回配置', async () => {
  const m = makeServices()
  const p = await renderEl(OverlayRoot, { services: m.services })
  try {
    const handle = p.container.querySelector('.dsh-mdb-drag')
    await act(async () => handle.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, clientX: 100, clientY: 100 })))
    await act(async () => window.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 160, clientY: 150 })))
    await act(async () => window.dispatchEvent(new window.MouseEvent('mouseup', {})))
    const names = m.sets.map(([f]) => f).sort()
    assert.deepEqual(names, ['posX', 'posY'])
  } finally { await p.unmount() }
})

test('折叠 rail：collapsedEnabled 开启时单列视图可用', async () => {
  const off = makeServices({ enabled: false })
  const pOff = await renderEl(FooterEntry, { wide: false, services: off.services })
  try { assert.equal(pOff.container.querySelector('.dsh-mdb-rail'), null) } finally { await pOff.unmount() }

  const on = makeServices({ collapsedEnabled: true })
  const pOn = await renderEl(FooterEntry, { wide: false, services: on.services })
  try {
    const rail = pOn.container.querySelector('.dsh-mdb-rail')
    assert.ok(rail && rail.textContent.includes('#active'))
  } finally { await pOn.unmount() }
})
