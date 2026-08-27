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
const { Panel } = await import('../.testout/panel.mjs')
import { CONFIG_DEFAULTS } from '../src/config.ts'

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
  const listeners = new Set()
  const sets = []
  let value = { ...CONFIG_DEFAULTS, ...overrides }
  const listSnapshot = { ids: Object.keys(rows), byId: rows, current: 's1' }
  return {
    sets,
    setValue(next) { value = next; for (const l of listeners) l() },
    services: {
      sessions: {
        list: {
          getSnapshot: () => listSnapshot,
          subscribe: (_fn) => () => {},
        },
      },
      getConfig: () => value,
      subscribeConfig: (cb) => { listeners.add(cb); return () => listeners.delete(cb) },
      setConfig: (field, val) => { sets.push([field, val]) },
      configWritable: true,
      t: (k) => `#${k}`,
      interval: () => () => {},
    },
  }
}

async function renderPanel(services, wide = true) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(React.createElement(Panel, { wide, services })))
  return { container, unmount: async () => { await act(async () => root.unmount()) ; container.remove() } }
}

test('grid 布局渲染启用指标的卡片值', async () => {
  const { services } = makeServices()
  const p = await renderPanel(services)
  try {
    const text = p.container.textContent
    // 活跃=1（blank/subagent 排除）；今日会话=2；输入 1010→1.0K；输出 2020→2.0K；缓存合并 800
    assert.ok(text.includes('#active'), '有活跃标签')
    assert.ok(text.includes('1'), '活跃计数为 1')
    assert.ok(!text.includes('999999'), '子代理行不计入')
    assert.ok(text.includes('1.0K'), `今日输入格式化，实际: ${text}`)
    assert.ok(text.includes('2.0K'), `今日输出格式化`)
    assert.ok(text.includes('800'), '缓存合并值')
    assert.ok(text.includes('0/s'), '速度初始为 0/s')
  } finally { await p.unmount() }
})

test('wide=false / enabled=false / 缺 sessions 时返回 null', async () => {
  for (const [services, wide] of [
    [makeServices().services, false],
    [makeServices({ enabled: false }).services, true],
  ]) {
    const p = await renderPanel(services, wide)
    try { assert.equal(p.container.innerHTML.includes('dsh-mdb-root'), false) } finally { await p.unmount() }
  }
  const noSessions = makeServices().services
  noSessions.sessions = undefined
  const p3 = await renderPanel(noSessions)
  try { assert.equal(p3.container.innerHTML.includes('dsh-mdb-root'), false) } finally { await p3.unmount() }
})

test('compact 单行与 detail 列表形态', async () => {
  const a = makeServices({ layout: 'compact' })
  const pa = await renderPanel(a.services)
  try {
    const line = pa.container.querySelector('.dsh-mdb-root > div:last-child')
    assert.ok(line.textContent.includes('#active'), 'compact 含活跃标签')
  } finally { await pa.unmount() }

  const b = makeServices({ layout: 'detail' })
  const pb = await renderPanel(b.services)
  try {
    const dottedRows = pb.container.querySelectorAll('.dsh-mdb-root > div:last-child > div').length
    // 默认 7 个指标全开 → detail 7 行
    assert.equal(dottedRows, 7)
  } finally { await pb.unmount() }
})

test('显隐开关关闭后对应指标消失；cacheSplit 拆分两行', async () => {
  const { services } = makeServices({
    activeVisible: false, todaySessionsVisible: false,
    speedInVisible: false, speedOutVisible: false,
    todayInVisible: false, todayOutVisible: false,
    cacheSplit: true,
  })
  const p = await renderPanel(services)
  try {
    const cells = p.container.querySelectorAll('.dsh-mdb-root > div:nth-child(2) > div')
    // 只剩 cacheRead + cacheWrite 两张卡
    assert.equal(cells.length, 2)
    assert.ok(p.container.textContent.includes('#cacheRead'))
    assert.ok(p.container.textContent.includes('#cacheWrite'))
  } finally { await p.unmount() }
})


test('collapsedEnabled 开启后 rail 渲染单列迷你视图（独立显隐）', async () => {
  const { services } = makeServices({ collapsedEnabled: true, collapsedSpeedInVisible: true })
  const p = await renderPanel(services, false)
  try {
    const rail = p.container.querySelector('.dsh-mdb-rail')
    assert.ok(rail, '存在 rail 视图')
    assert.ok(rail.textContent.includes('#active'), '默认含活跃')
    assert.ok(rail.textContent.includes('#speedIn'), '折叠侧速度独立开启生效')
    assert.equal(p.container.querySelector('.dsh-mdb-gear'), null, 'rail 无齿轮')
    assert.ok(!rail.textContent.includes('#cacheRead') || !rail.textContent.includes('800'), '折叠侧缓存默认关闭')
  } finally { await p.unmount() }
})

test('标题为 dashboard', async () => {
  const { services } = makeServices()
  const p = await renderPanel(services)
  try {
    assert.ok(p.container.textContent.includes('dashboard'))
    assert.ok(!p.container.textContent.includes('>DSH<'))
  } finally { await p.unmount() }
})
