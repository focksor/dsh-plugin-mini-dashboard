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
const { CONFIG_DEFAULTS, METRIC_BASE_ORDER } = await import('../src/config.ts')

const NOW = Date.now()

function makeServices(overrides = {}) {
  const rows = {
    s1: {
      id: 's1', running: true, blank: false, updatedAt: NOW,
      projectionValues: { tokenUsage: { uncachedInputTokens: 1000, outputTokens: 2000, cacheReadTokens: 500, cacheWriteTokens: 300 } },
    },
    s2: { id: 's2', running: false, blank: false, updatedAt: NOW, projectionValues: { tokenUsage: { uncachedInputTokens: 10, outputTokens: 20 } } },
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
      sessions: { list: { getSnapshot: () => listSnapshot, subscribe: () => () => {} } },
      getConfig: () => value,
      subscribeConfig: (cb) => { listeners.add(cb); return () => listeners.delete(cb) },
      subscribeWriteErrors: (cb) => { writeErrorListeners.add(cb); return () => writeErrorListeners.delete(cb) },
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

async function renderOverlay(services) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(React.createElement(OverlayRoot, { services })))
  return { container, unmount: async () => { await act(async () => root.unmount()); container.remove() } }
}

function click(el) {
  return act(async () => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })))
}

test('enabled=false 悬浮窗隐藏；setEnabled 后恢复', async () => {
  const m = makeServices({ enabled: false })
  const p = await renderOverlay(m.services)
  try {
    assert.equal(p.container.querySelector('.dsh-mdb-float'), null)
    await act(async () => m.setValue({ ...m.services.getConfig(), enabled: true }))
    console.log('DBG11 html-len', p.container.innerHTML.length)
    assert.ok(p.container.querySelector('.dsh-mdb-float'))
  } finally { await p.unmount() }
})

test('默认右下放置；双层透明度：玻璃模糊+前景内容分离，gear 打开抬升', async () => {
  const m = makeServices({ bgTransparency: 30, fgTransparency: 20 })
  const p = await renderOverlay(m.services)
  try {
    const f = p.container.querySelector('.dsh-mdb-float')
    assert.equal(f.style.right, '24px', '未拖动时右下自动放置')
    const glass = f.querySelector('.dsh-mdb-glass')
    const content = f.querySelector('.dsh-mdb-content')
    assert.equal(content.style.opacity, '0.8', `前景层透明度 ${content.style.opacity}`)
    assert.ok(glass.style.backdropFilter.includes('13px'), `背景层模糊 ${glass.style.backdropFilter}`) // 4+16*0.7
    await click(f.querySelector('[aria-label=settings]'))
    assert.equal(Number(content.style.opacity), 0.9, '配置打开时前景抬升 0.9')
    assert.ok(glass.style.backdropFilter.includes('16px'), '配置打开时背景抬升至 0.9 档') // 4+16*0.9
  } finally { await p.unmount() }
})

test('拖动写回 posX/posY（吸附可关）', async () => {
  const m = makeServices({ snapToEdge: false })
  const p = await renderOverlay(m.services)
  try {
    await act(async () => p.container.querySelector('.dsh-mdb-drag').dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, clientX: 200, clientY: 200 })))
    await act(async () => window.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 260, clientY: 150 })))
    await act(async () => window.dispatchEvent(new window.MouseEvent('mouseup', {})))
    assert.ok(m.sets.some(([f]) => f === 'posX'), JSON.stringify(m.sets))
    assert.ok(m.sets.some(([f]) => f === 'posY'))
  } finally { await p.unmount() }
})

test('右缘手柄调宽：样式实时变化且写回 floatWidth', async () => {
  const m = makeServices()
  const p = await renderOverlay(m.services)
  try {
    await act(async () => p.container.querySelector('[aria-label="resize-x"]').dispatchEvent(new window.MouseEvent('mousedown', { bubbles: false, cancelable: true, clientX: 500, clientY: 100 })))
    await act(async () => window.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 560, clientY: 100 })))
    await act(async () => window.dispatchEvent(new window.MouseEvent('mouseup', {})))
    const w = parseFloat(p.container.querySelector('.dsh-mdb-float').style.width)
    assert.equal(w, 300, `宽度应为 300 实际 ${w}`)
    assert.ok(m.sets.some(([f, v]) => f === 'floatWidth' && v === 300), JSON.stringify(m.sets))
  } finally { await p.unmount() }
})

test('下缘手柄调高：写回 floatHeight', async () => {
  const m = makeServices()
  const p = await renderOverlay(m.services)
  try {
    await act(async () => p.container.querySelector('[aria-label="resize-y"]').dispatchEvent(new window.MouseEvent('mousedown', { bubbles: false, cancelable: true, clientX: 100, clientY: 300 })))
    await act(async () => window.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 100, clientY: 380 })))
    await act(async () => window.dispatchEvent(new window.MouseEvent('mouseup', {})))
    assert.equal(parseFloat(p.container.querySelector('.dsh-mdb-float').style.height), 240)
    assert.ok(m.sets.some(([f, v]) => f === 'floatHeight' && v === 240), JSON.stringify(m.sets))
  } finally { await p.unmount() }
})

test('#8 指标按 metricOrder 排列渲染', async () => {
  const order = ['todayOut', 'active', 'cacheRead', 'cacheWrite', 'speedIn', 'speedOut', 'todayIn', 'todaySessions']
  const m = makeServices({ metricOrder: order })
  const p = await renderOverlay(m.services)
  try {
    const text = p.container.querySelector('.dsh-mdb-float').textContent
    console.log('DBG14 len', text.length, JSON.stringify(text.slice(0, 200)))
    const iTodayOut = text.indexOf('#todayOut')
    const iActive = text.indexOf('#active')
    assert.ok(iTodayOut > -1 && iActive > -1, `指标齐全: ${text}`)
    assert.ok(text.indexOf('#todayOut') < text.indexOf('#speedIn'), '自定义顺序生效')
  } finally { await p.unmount() }
})

test('#5 标题栏 hover 显示：进入浮现、离开隐藏；齿轮打开时常显', async () => {
  const m = makeServices()
  const p = await renderOverlay(m.services)
  try {
    const f = p.container.querySelector('.dsh-mdb-float')
    const head = f.querySelector('.dsh-mdb-head')
    await act(async () => f.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true })))
    assert.equal(head.style.opacity, '1', 'hover 后可见')
    await act(async () => f.dispatchEvent(new window.MouseEvent('mouseout', { bubbles: true })))
    assert.equal(head.style.opacity, '0', '离开后隐藏')
    await click(f.querySelector('[aria-label=settings]'))
    assert.equal(head.style.opacity, '1', '配置打开期间保持可见')
  } finally { await p.unmount() }
})


test('#8 吸附：拖拽释放后按阈值贴齐并写回坐标', async () => {
  const m = makeServices({ snapToEdge: true, snapThreshold: 24 })
  const p = await renderOverlay(m.services)
  try {
    await act(async () => p.container.querySelector('.dsh-mdb-drag').dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, clientX: 200, clientY: 200 })))
    await act(async () => window.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 210, clientY: 120 })))
    await act(async () => window.dispatchEvent(new window.MouseEvent('mouseup', {})))
    assert.ok(m.sets.some(([f, v]) => f === 'posX' && v === 8), JSON.stringify(m.sets))
  } finally { await p.unmount() }
})
