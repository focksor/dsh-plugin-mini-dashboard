import { test, mock } from 'node:test'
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
const { GitStatusStore } = await import('../src/client/gitStatus.ts')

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
  const intervals = []
  const writeErrorBox = { current: null }
  // 会话列表夹具：行可变 + 可分发「消息帧到达」通知（宿主 handleMuxEnvelope 对
  // session/projection、activity 等帧 markDirty 的客户端可见效果）。
  // 快照引用必须稳定到下次变更（与宿主 listSnapshotCache 同语义），否则 uSES 会抖死。
  const listListeners = new Set()
  let listSnapshot = { ids: Object.keys(rows), byId: rows, current: 's1' }
  // 实时流夹具：partial 可变，notify 模拟 chunk 到达
  const liveListeners = new Set()
  let livePartial = null
  // workspace registry 夹具：归档集合可变（与宿主 workspace.json 对应）
  let archivedSessionIds = []
  // locale 夹具：语言可变 + 修订号推进（模拟宿主 LocaleRuntime 切换语言）
  let lang = 'zh'
  let localeRevision = 0
  const localeListeners = new Set()
  // git 指标流夹具（Task 7）：真实 GitStatusStore + 惰性 EventSource 工厂（永不发帧）。
  // 快照停在 IDLE_GIT（repo=false）→ 视图 gitBranch/gitChanges 恒 null，三格显示 —，
  // 不影响既有断言；setTarget 由 OverlayRoot 的 effect 正常驱动。
  const git = new GitStatusStore(() => ({ close() {} }))
  return {
    sets,
    intervals,
    switchLang(next) {
      lang = next
      localeRevision++
      for (const l of [...localeListeners]) l()
    },
    setValue(next) {
      value = next
      for (const l of listeners) l()
      for (const l of writeErrorListeners) l()
    },
    failNextWrite(msg) {
      writeErrorBox.current = msg
      for (const l of writeErrorListeners) l()
    },
    /** 模拟一条用量帧：累计 token 跳升后按宿主节奏 notify 列表订阅者。 */
    pushTokenFrame(sid, patch) {
      const row = rows[sid]
      rows[sid] = { ...row, projectionValues: { tokenUsage: { ...row.projectionValues?.tokenUsage, ...patch } } }
      listSnapshot = { ids: Object.keys(rows), byId: rows, current: 's1' }
      for (const l of [...listListeners]) l()
    },
    /** 新增或更新一行（宿主 list 基线增量到达的等价物）。 */
    putRow(sid, partial) {
      rows[sid] = { id: sid, blank: false, updatedAt: NOW, ...rows[sid], ...partial }
      listSnapshot = { ids: Object.keys(rows), byId: rows, current: 's1' }
      for (const l of [...listListeners]) l()
    },
    /** 改写 workspace registry 归档集合。 */
    setArchived(ids) {
      archivedSessionIds = [...ids]
    },
    setPartial(next) {
      livePartial = next
      for (const l of [...liveListeners]) l()
    },
    tick() {
      for (const fn of [...intervals]) fn()
    },
    services: {
      writeErrorBox,
      sessions: {
        list: {
          getSnapshot: () => listSnapshot,
          subscribe: (fn) => { listListeners.add(fn); return () => listListeners.delete(fn) },
        },
      },
      workspaces: {
        list: {
          getSnapshot: () => ({ archivedSessionIds }),
          subscribe: (_fn) => () => {},
        },
      },
      getLivePartial: (_sid) => livePartial,
      subscribeLive: (_sid, cb) => {
        liveListeners.add(cb)
        return () => liveListeners.delete(cb)
      },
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
      git,
      // zh 态保持历史 `#key` 格式（既有 DOM 助手按 # 前缀匹配）；en 态换 `en:` 前缀以便断言切换
      t: (k) => (lang === 'zh' ? `#${k}` : `en:${k}`),
      subscribeLocale: (cb) => { localeListeners.add(cb); return () => localeListeners.delete(cb) },
      getLocaleRevision: () => localeRevision,
      interval: (fn, _ms) => {
        intervals.push(fn)
        return () => {
          const i = intervals.indexOf(fn)
          if (i >= 0) intervals.splice(i, 1)
        }
      },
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

test('#top 悬浮窗 portal 到 document.body 顶层：不被宿主 shell.overlay 层叠上下文困住', async () => {
  const m = makeServices()
  const p = await renderOverlay(m.services)
  try {
    const f = document.body.querySelector('.dsh-mdb-float')
    assert.ok(f, '悬浮窗渲染在 document.body 下')
    // 注意：断言失败时会对 actual/expected 做 util.inspect —— 不能把 jsdom 节点
    // 直接传给 assert.equal（inspect 整棵 document.body 慢到等同挂起），一律先比较成布尔
    assert.ok(f.parentElement === document.body, '必须是 body 直接子节点（portal 逃出 z-index:20 的 overlayLayer）')
    assert.equal(Number(f.style.zIndex), 2147483000, `顶层 z-index，实际 ${f.style.zIndex}`)
    assert.ok(document.body.querySelector('.dsh-mdb-float'), 'portal 后仍可全局查询到')
  } finally { await p.unmount() }
})

test('enabled=false 悬浮窗隐藏；setEnabled 后恢复', async () => {
  const m = makeServices({ enabled: false })
  const p = await renderOverlay(m.services)
  try {
    assert.equal(document.body.querySelector('.dsh-mdb-float'), null)
    await act(async () => m.setValue({ ...m.services.getConfig(), enabled: true }))
    assert.ok(document.body.querySelector('.dsh-mdb-float'))
  } finally { await p.unmount() }
})

test('默认右下放置；双层透明度纯映射与 100% 全透', async () => {
  const m = makeServices({ bgTransparency: 30, fgTransparency: 20 })
  const p = await renderOverlay(m.services)
  try {
    const f0 = () => document.body.querySelector('.dsh-mdb-float')
    assert.equal(f0().style.right, '24px', '未拖动时右下自动放置')
    const glass = document.body.querySelector('.dsh-mdb-glass')
    const content = document.body.querySelector('.dsh-mdb-content')
    assert.equal(content.style.opacity, '0.8', `前景层透明度 ${content.style.opacity}`)
    assert.ok(glass.style.backdropFilter.includes('13px'), `背景层模糊 ${glass.style.backdropFilter}`) // 18*0.7≈12.6→13
    // 改成 100% 背景透明 → 玻璃完全关闭
    await act(async () => m.setValue({ ...m.services.getConfig(), bgTransparency: 100 }))
    const glass2 = document.body.querySelector('.dsh-mdb-glass')
    assert.equal(glass2.style.backdropFilter, 'none', '100% 时 backdropFilter=none')
  } finally { await p.unmount() }
})

test('拖动写回 posX/posY（吸附可关）', async () => {
  const m = makeServices({ snapToEdge: false })
  const p = await renderOverlay(m.services)
  try {
    await act(async () => document.body.querySelector('.dsh-mdb-drag').dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, clientX: 200, clientY: 200 })))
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
    await act(async () => {
      const el = document.body.querySelector('[aria-label="resize-x"]')
      el.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 500, clientY: 100 }))
    })
    await act(async () => window.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 560, clientY: 100 })))
    await act(async () => window.dispatchEvent(new window.MouseEvent('mouseup', {})))
    const w = parseFloat(document.body.querySelector('.dsh-mdb-float').style.width)
    assert.equal(w, 300, `宽度应为 300 实际 ${w}`)
    assert.ok(m.sets.some(([f, v]) => f === 'floatWidth' && v === 300), JSON.stringify(m.sets))
  } finally { await p.unmount() }
})

test('下缘手柄调高：写回 floatHeight', async () => {
  const m = makeServices()
  const p = await renderOverlay(m.services)
  try {
    await act(async () => {
      const el = document.body.querySelector('[aria-label="resize-y"]')
      el.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 100, clientY: 300 }))
    })
    await act(async () => window.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 100, clientY: 380 })))
    await act(async () => window.dispatchEvent(new window.MouseEvent('mouseup', {})))
    assert.equal(parseFloat(document.body.querySelector('.dsh-mdb-float').style.height), 240)
    assert.ok(m.sets.some(([f, v]) => f === 'floatHeight' && v === 240), JSON.stringify(m.sets))
  } finally { await p.unmount() }
})

test('高度比例填充：floatHeight 有值时指标网格铺满；auto(-1) 与纯内容高度；拖高中实时生效', async () => {
  // 有确定高度：GridLayout 根带比例行模板（11 指标 / 2 列 → 6 行；git 三指标默认可见）
  const m = makeServices({ floatHeight: 240 })
  const p = await renderOverlay(m.services)
  try {
    const gridRoot = () => document.body.querySelector('.dsh-mdb-content > div')?.firstElementChild
    assert.equal(gridRoot().style.height, '100%')
    assert.equal(gridRoot().style.gridTemplateRows, 'repeat(6, minmax(min-content, 1fr))')
  } finally { await p.unmount() }

  // auto 高度（默认 -1）：无任何填充键，行为与旧版逐字节一致
  const m2 = makeServices()
  const p2 = await renderOverlay(m2.services)
  try {
    const gridRoot = () => document.body.querySelector('.dsh-mdb-content > div')?.firstElementChild
    assert.equal(gridRoot().style.height, '')
    assert.equal(gridRoot().style.gridTemplateRows, '')
    // 从 auto 状态拉高（不松手）即进入比例填充 —— fillV 随 size.h 逐帧生效
    await act(async () => {
      const el = document.body.querySelector('[aria-label="resize-y"]')
      el.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 100, clientY: 300 }))
    })
    await act(async () => window.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 100, clientY: 380 })))
    assert.notEqual(gridRoot().style.gridTemplateRows, '', '拖高中已按确定高度填充')
    await act(async () => window.dispatchEvent(new window.MouseEvent('mouseup', {})))
    assert.equal(gridRoot().style.gridTemplateRows, 'repeat(6, minmax(min-content, 1fr))')
  } finally { await p2.unmount() }
})

test('#8 指标按 metricOrder 排列渲染', async () => {
  const order = ['todayOut', 'active', 'cacheRead', 'cacheWrite', 'speedIn', 'speedOut', 'todayIn', 'todaySessions']
  const m = makeServices({ metricOrder: order })
  const p = await renderOverlay(m.services)
  try {
    const text = document.body.querySelector('.dsh-mdb-float').textContent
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
    const f = document.body.querySelector('.dsh-mdb-float')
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
    await act(async () => document.body.querySelector('.dsh-mdb-drag').dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, clientX: 200, clientY: 200 })))
    await act(async () => window.dispatchEvent(new window.MouseEvent('mousemove', { clientX: 210, clientY: 120 })))
    await act(async () => window.dispatchEvent(new window.MouseEvent('mouseup', {})))
    assert.ok(m.sets.some(([f, v]) => f === 'posX' && v === 8), JSON.stringify(m.sets))
  } finally { await p.unmount() }
})

function speedOutValue(container) {
  const label = [...container.querySelectorAll('span')].find((s) => s.textContent === '#speedOut')
  if (label === undefined) return null
  return label.parentElement.firstChild.textContent
}

function activeValue(container) {
  const label = [...container.querySelectorAll('span')].find((s) => s.textContent === '#active')
  if (label === undefined) return null
  return label.previousElementSibling?.textContent ?? null
}

test('#9 思考中（usage 未到达）流式估算输出速度 >0', async () => {
  const m = makeServices()
  const p = await renderOverlay(m.services)
  try {
    // 静止阶段：无 partial、累计不变 → 速度为 0t/s（默认单位 t）
    await act(async () => m.tick())
    const idle = speedOutValue(document.body)
    assert.equal(idle, '0t/s', `静止时应为 0t/s，实际 ${idle}`)
    // 模拟思考：reasoning 增量持续到达，而 tokenUsage 全程不变
    m.setPartial({ turn: 1, step: 1, blocks: [{ kind: 'reasoning', text: 'r'.repeat(40) }] })
    await act(async () => m.tick())
    m.setPartial({ turn: 1, step: 1, blocks: [{ kind: 'reasoning', text: 'r'.repeat(400) }] })
    await act(async () => m.tick())
    const during = speedOutValue(document.body)
    assert.ok(during !== null && !during.startsWith('0t/'), `思考中应显示非零估算速度，实际 ${during}`)
  } finally { await p.unmount() }
})

test('#9 关闭“包含思考”后 reasoning 不计入估算', async () => {
  const m = makeServices({ speedIncludeReasoning: false })
  const p = await renderOverlay(m.services)
  try {
    await act(async () => m.tick())
    // 只有 reasoning 在增长
    m.setPartial({ turn: 1, step: 1, blocks: [{ kind: 'reasoning', text: 'r'.repeat(400) }] })
    await act(async () => m.tick())
    const during = speedOutValue(document.body)
    assert.equal(during, '0t/s', `纯 reasoning 增长且开关关闭时应为 0t/s，实际 ${during}`)
  } finally { await p.unmount() }
})


test('#4 背景 100% 时玻璃层完全透明', async () => {
  const m = makeServices({ bgTransparency: 100 })
  const p = await renderOverlay(m.services)
  try {
    const glass = document.body.querySelector('.dsh-mdb-glass')
    assert.equal(glass.style.backdropFilter, 'none')
    assert.ok(glass.style.background.includes('transparent'))
  } finally { await p.unmount() }
})

test('#1 标题徽标水平居中', async () => {
  const m = makeServices()
  const p = await renderOverlay(m.services)
  try {
    const head = document.body.querySelector('.dsh-mdb-head')
    assert.equal(head.style.left, '50%')
    assert.ok((head.style.transform || '').includes('-50%'))
  } finally { await p.unmount() }
})

test('#2 点击齿轮不劫持为拖动（无 posX 写回）', async () => {
  const m = makeServices()
  const p = await renderOverlay(m.services)
  try {
    const gear = document.body.querySelector('[aria-label=settings]')
    // 真实交互顺序：mousedown(冒泡至头部) → mouseup → click
    await act(async () => gear.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })))
    await act(async () => window.dispatchEvent(new window.MouseEvent('mouseup', { clientX: 20, clientY: 20 })))
    await click(gear)
    assert.ok(!m.sets.some(([f]) => f === 'posX' || f === 'posY'), JSON.stringify(m.sets))
    assert.ok(document.body.querySelector('.dsh-mdb-popover'), '设置浮层正常打开')
  } finally { await p.unmount() }
})

// ---------- 回归：标题行二次交互跳位（拖拽/纯点击均突变到挂载时位置） ----------

function dragHarness(p) {
  const f = () => document.body.querySelector('.dsh-mdb-float')
  const head = () => f().querySelector('.dsh-mdb-drag')
  return {
    f,
    async down(x, y) {
      await act(async () => head().dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: y })))
    },
    async move(x, y) {
      await act(async () => window.dispatchEvent(new window.MouseEvent('mousemove', { clientX: x, clientY: y })))
    },
    async up() {
      await act(async () => window.dispatchEvent(new window.MouseEvent('mouseup', {})))
    },
  }
}

test('回归：纯点击标题行（同一会话第二次交互）窗口不得跳回挂载位置', async () => {
  const m = makeServices({ posX: 100, posY: 100, snapToEdge: false })
  const p = await renderOverlay(m.services)
  try {
    const d = dragHarness(p)
    assert.equal(d.f().style.left, '100px', '初始按配置锚定')
    assert.equal(d.f().style.top, '100px')
    // 第一次拖拽：(100,100) + (+60,-50) → (160,50)
    await d.down(200, 200)
    await d.move(260, 150)
    await d.up()
    assert.equal(d.f().style.left, '160px', `首次拖拽后 left=${d.f().style.left}`)
    assert.equal(d.f().style.top, '50px')
    // 纯点击标题行（无位移）：按下瞬间与释放后都必须保持 (160,50)
    await d.down(200, 200)
    assert.equal(d.f().style.left, '160px', `mousedown 瞬间不得跳位, got ${d.f().style.left}`)
    assert.equal(d.f().style.top, '50px')
    await d.up()
    assert.equal(d.f().style.left, '160px', '释放后仍应保持原位')
    assert.equal(d.f().style.top, '50px')
  } finally { await p.unmount() }
})

test('回归：连续第二次拖拽应从当前位置继续跟随，不跳回挂载位置', async () => {
  const m = makeServices({ posX: 100, posY: 100, snapToEdge: false })
  const p = await renderOverlay(m.services)
  try {
    const d = dragHarness(p)
    // 第一次拖拽 → (160,50)
    await d.down(200, 200)
    await d.move(260, 150)
    await d.up()
    assert.equal(d.f().style.left, '160px')
    // 第二次拖拽：指针从 (300,300) 移到 (320,320)，基准必须是当前位置 (160,50) → (180,70)
    await d.down(300, 300)
    assert.equal(d.f().style.left, '160px', '按下瞬间不得先跳回 (100,100)')
    await d.move(320, 320)
    await d.up()
    assert.equal(d.f().style.left, '180px', `第二次拖拽终点 left=${d.f().style.left}`)
    assert.equal(d.f().style.top, '70px', `第二次拖拽终点 top=${d.f().style.top}`)
  } finally { await p.unmount() }
})

test('回归：第二次右缘拉伸应从当前宽度继续，不跳回挂载宽度', async () => {
  const m = makeServices()
  const p = await renderOverlay(m.services)
  try {
    const fx = () => document.body.querySelector('[aria-label="resize-x"]')
    const grab = (x) => act(async () => fx().dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: 100 })))
    const move = (x) => act(async () => window.dispatchEvent(new window.MouseEvent('mousemove', { clientX: x, clientY: 100 })))
    const up = () => act(async () => window.dispatchEvent(new window.MouseEvent('mouseup', {})))
    const w = () => parseFloat(document.body.querySelector('.dsh-mdb-float').style.width)
    // 第一次：240 + 60 → 300
    await grab(500); await move(560); await up()
    assert.equal(w(), 300, `首次拉伸后宽 ${w()}`)
    // 第二次：从当前 300 继续 +40 → 340
    await grab(560); await move(600); await up()
    assert.equal(w(), 340, `第二次拉伸应在 300 基础上 +40, got ${w()}`)
  } finally { await p.unmount() }
})

// ---------- 回归：多窗口共享持久坐标必须在每个窗口视口内可见 ----------
// 真实事故：大窗口把悬浮窗拖到 (1682,714)，坐标写进全局 settings；
// 另一个更小的 dsh web 窗口恢复同一绝对坐标 → 完全落在视口外，看起来「没有显示」。

function setViewport(w, h) {
  Object.defineProperty(window, 'innerWidth', { value: w, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: h, configurable: true })
}

test('#M 挂载即恢复越界持久坐标时夹回当前视口内', async () => {
  setViewport(1024, 768)
  const m = makeServices({ posX: 1682, posY: 714, floatWidth: 200, floatHeight: 192 })
  const p = await renderOverlay(m.services)
  try {
    const f = document.body.querySelector('.dsh-mdb-float')
    assert.equal(f.style.left, `${1024 - 200 - 8}px`, `left=${f.style.left}`)
    assert.equal(f.style.top, `${768 - 192 - 8}px`, `top=${f.style.top}`)
    // 本地视觉夹取不得写回全局配置
    assert.ok(!m.sets.some(([fl]) => fl === 'posX' || fl === 'posY' || fl === 'floatWidth'), JSON.stringify(m.sets))
  } finally { await p.unmount(); setViewport(1024, 768) }
})

test('#M 配置晚到时吸收持久坐标并夹回视口（快速启动页不再丢失恢复位置）', async () => {
  setViewport(1024, 768)
  const m = makeServices()
  const p = await renderOverlay(m.services)
  try {
    assert.equal(document.body.querySelector('.dsh-mdb-float').style.right, '24px', '配置未到前右下自动放置')
    await act(async () => m.setValue({ ...m.services.getConfig(), posX: 1682, posY: 714, floatWidth: 220, floatHeight: 180 }))
    const f = document.body.querySelector('.dsh-mdb-float')
    assert.equal(f.style.right, '', '吸收后切换为像素锚定')
    assert.equal(f.style.left, `${1024 - 220 - 8}px`, `left=${f.style.left}`)
    assert.equal(f.style.top, `${768 - 180 - 8}px`, `top=${f.style.top}`)
    assert.ok(!m.sets.some(([fl]) => fl === 'posX' || fl === 'floatWidth'), JSON.stringify(m.sets))
  } finally { await p.unmount(); setViewport(1024, 768) }
})

test('#M 用户拖动过后不再吸收其他窗口写入的坐标', async () => {
  setViewport(1024, 768)
  const m = makeServices({ snapToEdge: false })
  const p = await renderOverlay(m.services)
  try {
    const d = (() => {
      const head = () => document.body.querySelector('.dsh-mdb-drag')
      return {
        async down(x, y) { await act(async () => head().dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: y }))) },
        async move(x, y) { await act(async () => window.dispatchEvent(new window.MouseEvent('mousemove', { clientX: x, clientY: y }))) },
        async up() { await act(async () => window.dispatchEvent(new window.MouseEvent('mouseup', {}))) },
      }
    })()
    await d.down(200, 200)
    await d.move(260, 150)
    await d.up()
    const before = document.body.querySelector('.dsh-mdb-float').style.left
    await act(async () => m.setValue({ ...m.services.getConfig(), posX: 10, posY: 10 }))
    assert.equal(document.body.querySelector('.dsh-mdb-float').style.left, before, '交互后的本地位置不被覆盖')
  } finally { await p.unmount(); setViewport(1024, 768) }
})

test('#M 窗口 resize 后悬浮窗重新收进新视口且不写回配置', async () => {
  setViewport(1400, 900)
  const m = makeServices({ posX: 1000, posY: 300, floatWidth: 200, floatHeight: 160 })
  const p = await renderOverlay(m.services)
  try {
    assert.equal(document.body.querySelector('.dsh-mdb-float').style.left, '1000px')
    setViewport(800, 600)
    await act(async () => window.dispatchEvent(new window.Event('resize')))
    const f = document.body.querySelector('.dsh-mdb-float')
    assert.equal(f.style.left, `${800 - 200 - 8}px`, `left=${f.style.left}`)
    assert.equal(f.style.top, '300px', `top=${f.style.top}（仍在视口内则保持不动）`)
    assert.ok(!m.sets.some(([fl]) => fl === 'posX' || fl === 'posY'), JSON.stringify(m.sets))
  } finally { await p.unmount(); setViewport(1024, 768) }
})

// ---------- 回归：速度显示只随刷新节拍变化，不被消息帧推着刷新 ----------

test('#10 消息帧到达不改悬浮窗显示；节拍到点才吸收新速率', async () => {
  const m = makeServices()
  const p = await renderOverlay(m.services)
  try {
    // 渲染探针：MutationObserver 只认「真实的 DOM 写入」（重渲染且输出变化才计）
    let domWrites = 0
    const mo = new document.body.ownerDocument.defaultView.MutationObserver(() => { domWrites++ })
    mo.observe(document.body.querySelector('.dsh-mdb-content'), { subtree: true, childList: true, characterData: true })
    // 静止基线：空转一个节拍，速率归零
    await act(async () => m.tick())
    const frozen = speedOutValue(document.body)
    assert.ok(frozen !== null)
    domWrites = 0
    // 连续多条消息帧（模拟流式输出期间的高频帧）：累计用量逐帧跳升 +
    // 宿主逐帧 notify 列表订阅者；每条间隔一个真实渲染回合。
    for (const out of [22_000, 37_000, 52_000]) {
      await act(async () => m.pushTokenFrame('s1', { outputTokens: out }))
      const live = speedOutValue(document.body)
      assert.equal(live, frozen, `未到节拍显示必须冻结，实际 ${frozen} → ${live}（帧 output=${out}）`)
    }
    // 节拍到达：吸收新样本并更新显示
    await act(async () => m.tick())
    const afterBeat = speedOutValue(document.body)
    assert.ok(afterBeat !== null && !afterBeat.startsWith('0/'), `节拍后应显示非零速率，实际 ${afterBeat}`)
  } finally { await p.unmount() }
})

// ===== 活跃口径对齐 web UI（修复：悬浮窗活跃数与侧边栏可见状态不一致）=====
// web UI 侧边栏 sessionVisible：排除子代理来源 / 归档 / 空白；父行在
// 「运行中的子代理后代」存在时同样点状态灯（runningSubagentCount）。

test('#live 归档会话不计入活跃数（侧边栏不可见即不计）', async () => {
  const m = makeServices()
  const p = await renderOverlay(m.services)
  try {
    // 基线：s1 running + 归档行 sArch running → 侧边栏只显示 1 行在跑，
    // 悬浮窗此前会把两个都数进去（事故口径）
    m.putRow('sArch', { id: 'sArch', running: true })
    await act(async () => m.tick())
    assert.equal(activeValue(document.body), '2', `归档前基线应为 2，实际 ${activeValue(document.body)}`)
    // 归档到达：悬浮窗与侧边栏同拍收敛为 1
    await act(async () => {
      m.setArchived(['sArch'])
      m.tick()
    })
    assert.equal(activeValue(document.body), '1', `归档后应为 1，实际 ${activeValue(document.body)}`)
  } finally { await p.unmount() }
})

test('#live 父会话自身空闲但子代理后代运行中计为活跃', async () => {
  const m = makeServices()
  const p = await renderOverlay(m.services)
  try {
    // s2 自身空闲；它的子代理 child 在跑 → 侧边栏给 s2 点「1 个子代理运行中」灯
    m.putRow('child', { id: 'child', parentId: 's2', origin: 'subagent', running: true, projectionValues: undefined })
    await act(async () => m.tick())
    // 可见活跃：s1(running) + s2(后代运行中)；sSub(sSub/child) 为子代理来源行不显式计数
    assert.equal(activeValue(document.body), '2', `实际 ${activeValue(document.body)}`)
    // 后代停止后回落
    await act(async () => {
      m.putRow('child', { running: false })
      m.tick()
    })
    assert.equal(activeValue(document.body), '1', `子代理停跑后应回落为 1，实际 ${activeValue(document.body)}`)
  } finally { await p.unmount() }
})

// ===== 指标趋势线采集与渲染接线 =====

test('#trend 默认速度两指标 @5m：两次喂样后格内出现趋势 svg', async () => {
  // 仅 mock Date（生产代码统一读 Date.now()，两侧一致）；本机 node@22.15 的
  // MockTimers 尚无 setCurrentTime，时钟基线即启用时刻，用 tick 推进即可。
  mock.timers.enable({ apis: ['Date'] })
  try {
    const m = makeServices()
    const p = await renderOverlay(m.services)
    try {
      assert.equal(document.body.querySelectorAll('.dsh-mdb-trend').length, 0, '单点样本不画线')
      // 首拍无视图不采样（挂载时 latestViewRef.current 仍为 null，且不推进节流基线）
      await act(async () => { mock.timers.tick(2_000); m.tick() })
      // 第二拍：推进时钟越过 refreshMs(2000) 节流并驱动一次渲染节拍 → 第二个采样点成线
      await act(async () => { mock.timers.tick(2_000); m.tick() })
      const strips = document.body.querySelectorAll('.dsh-mdb-trend')
      assert.equal(strips.length, 2, `speedIn/speedOut 各一条带，实际 ${strips.length}`)
      assert.ok(strips[0].querySelector('path'), '条带内含描边')
    } finally { await p.unmount() }
  } finally { mock.timers.reset() }
})

// ===== 语言切换即时重渲染 =====

test('#locale 语言切换即时生效：不依赖刷新节拍（禁用态同样跟随）', async () => {
  const m = makeServices()
  const p = await renderOverlay(m.services)
  try {
    assert.ok(document.body.textContent.includes('#active'), '初始为 zh 文案（#active）')
    // 不调 tick()：纯靠 locale 订阅触发的重渲染就必须换文案
    await act(async () => m.switchLang('en'))
    assert.ok(document.body.textContent.includes('en:active'), `切 en 后应为 en:active，实际片段 ${document.body.textContent.slice(0, 200)}`)
    assert.ok(!document.body.textContent.includes('#active'), '旧语言文案不应残留')
    await act(async () => m.switchLang('zh'))
    assert.ok(document.body.textContent.includes('#active'), '切回 zh 立即恢复')
  } finally { await p.unmount() }
})

test('#locale enabled=false 时语言切换仍被吸收（不抛错、恢复后用新语言）', async () => {
  const m = makeServices({ enabled: false })
  const p = await renderOverlay(m.services)
  try {
    assert.equal(document.body.querySelector('.dsh-mdb-float'), null)
    await act(async () => m.switchLang('en'))
    await act(async () => m.setValue({ ...m.services.getConfig(), enabled: true }))
    assert.ok(document.body.textContent.includes('en:active'), '恢复显示时直接是切换后的语言')
  } finally { await p.unmount() }
})

// ===== 冷会话 dailyUsage 覆盖补齐（nudge）=====

test('覆盖补齐：缺 dailyUsage 的行触发有限次 sessions.refresh；全部就位即自清', async () => {
  const m = makeServices()
  const refreshCalls = []
  m.services.sessions.refresh = () => { refreshCalls.push(refreshCalls.length) }
  const p = await renderOverlay(m.services)
  try {
    // 夹具行只带 tokenUsage（seam 在、dailyUsage 缺）：每一拍至多补一拉
    await act(async () => m.tick())
    assert.equal(refreshCalls.length, 1, `首拍应触发一次重拉，实际 ${refreshCalls.length}`)
    await act(async () => m.tick())
    assert.equal(refreshCalls.length, 2)

    // 全部行就位（dailyUsage 到达）：下一拍自清，不再重拉
    await act(async () => {
      m.putRow('s1', { projectionValues: { dailyUsage: { slots: {} } } })
      m.putRow('s2', { projectionValues: { dailyUsage: { slots: {} } } })
      m.putRow('sSub', { projectionValues: { dailyUsage: { slots: {} } } })
    })
    await act(async () => m.tick())
    assert.equal(refreshCalls.length, 2, '就位后不应再触发重拉')
    await act(async () => m.tick())
    assert.equal(refreshCalls.length, 2)
  } finally { await p.unmount() }
})

test('覆盖补齐：达到上限后停止重拉', async () => {
  const m = makeServices()
  let refreshCalls = 0
  m.services.sessions.refresh = () => { refreshCalls++ }
  const p = await renderOverlay(m.services)
  try {
    for (let i = 0; i < 40; i++) await act(async () => m.tick())
    assert.equal(refreshCalls, 30, `上限 30 次，实际 ${refreshCalls}`)
  } finally { await p.unmount() }
})

test('覆盖补齐：sessions 无 refresh 方法时不注册 nudge（legacy 组合静默）', async () => {
  const m = makeServices()
  const p = await renderOverlay(m.services)
  try {
    const intervalsBefore = m.intervals.length
    assert.equal(intervalsBefore, 1, '只有刷新节拍 interval，无补齐 interval')
  } finally { await p.unmount() }
})

test('覆盖补齐：整集合无 projectionValues（无投影 seam）不触发 nudge', async () => {
  const m = makeServices()
  let refreshCalls = 0
  m.services.sessions.refresh = () => { refreshCalls++ }
  await act(async () => {
    m.putRow('s1', { projectionValues: undefined })
    m.putRow('s2', { projectionValues: undefined })
    m.putRow('sSub', { projectionValues: undefined })
  })
  const p = await renderOverlay(m.services)
  try {
    await act(async () => m.tick())
    assert.equal(refreshCalls, 0, 'legacy 口径的世界不做补齐重拉')
  } finally { await p.unmount() }
})
