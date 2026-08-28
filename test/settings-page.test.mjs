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
const { SettingsPage } = await import('../.testout/settings-page.mjs')

function makeServices(writable = true) {
  const value = { enabled: true, layout: 'grid', refreshMs: 2000, snapToEdge: true, snapThreshold: 16 }
  return {
    services: {
      writeErrorBox: { current: null },
      sessions: undefined,
      getConfig: () => value,
      subscribeConfig: () => () => {},
      subscribeWriteErrors: () => () => {},
      setConfig: () => {},
      configWritable: writable,
      t: (k) => `#${k}`,
      subscribeLocale: () => () => {},
      getLocaleRevision: () => 0,
      interval: () => () => {},
    },
  }
}

async function renderPage(services) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(React.createElement(SettingsPage, { services })))
  return { container, unmount: async () => { await act(async () => root.unmount()); container.remove() } }
}

// 回归：单独设置页的配置界面必须充满设置页内容列宽度（宿主 .options 列 ~564px），
// 不得被旧的 maxWidth:420 截短。
test('设置页根节点充满宽度且无 maxWidth 截短', async () => {
  const { services } = makeServices()
  const p = await renderPage(services)
  try {
    const rootEl = p.container.querySelector('.dsh-mdb-settings')
    assert.ok(rootEl, '.dsh-mdb-settings 根节点存在')
    assert.equal(rootEl.style.width, '100%', '根节点应声明 width:100% 充满设置页内容列')
    assert.equal(rootEl.style.maxWidth, '', '根节点不得残留 maxWidth 上限')
  } finally { await p.unmount() }
})

test('显示项标题右侧带趋势线列标识', async () => {
  const { services } = makeServices()
  const p = await renderPage(services)
  try {
    assert.ok(p.container.textContent.includes('#trendLabel'), '显示项标题行应渲染趋势线标识（#trendLabel）')
  } finally { await p.unmount() }
})

// —— 与悬浮窗 ⚙ 弹层的同构回归（共享 ConfigForm，字段结构以设置页为准）——

test('设置页渲染「外观」分组与共享配置提示', async () => {
  const { services } = makeServices()
  const p = await renderPage(services)
  try {
    const text = p.container.textContent
    assert.ok(text.includes('#secLook'), '应有「外观」独立分组（吸附/阈值/透明度归属）')
    assert.ok(text.includes('#configHint'), '底部应有「面板浮层与设置共享同一份配置」提示')
  } finally { await p.unmount() }
})

test('写失败时设置页显示写入失败摘要（与悬浮窗统一）', async () => {
  const { services } = makeServices()
  services.writeErrorBox.current = 'disk full'
  const p = await renderPage(services)
  try {
    const text = p.container.textContent
    assert.ok(text.includes('#writeFailed'), '应渲染写入失败标签')
    assert.ok(text.includes('disk full'), '应带出失败原因')
  } finally { await p.unmount() }
})
