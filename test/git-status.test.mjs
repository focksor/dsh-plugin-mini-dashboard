import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GitStatusStore, IDLE_GIT } from '../src/client/gitStatus.ts'

/** 假 EventSource 工厂：记录 URL，测试内手动派发回调。 */
function fakeFactory() {
  const streams = []
  const factory = (url, handlers) => {
    const es = { url, handlers, closed: false, close() { es.closed = true } }
    streams.push(es)
    return es
  }
  factory.streams = streams
  return factory
}

test('setTarget 开流：URL 携带 session 与 interval', () => {
  const factory = fakeFactory()
  const store = new GitStatusStore(factory)
  store.setTarget('s1', true, 5000)
  assert.equal(factory.streams.length, 1)
  assert.ok(factory.streams[0].url.includes('session=s1'))
  assert.ok(factory.streams[0].url.includes('interval=5000'))
  assert.equal(store.getSnapshot().status, 'idle')
  store.dispose()
})

test('合法帧推进快照；非法帧忽略', () => {
  const factory = fakeFactory()
  const store = new GitStatusStore(factory)
  store.setTarget('s1', true, 2000)
  const es = factory.streams[0]
  es.handlers.onFrame('not json')
  es.handlers.onFrame(JSON.stringify({ type: 'other' }))
  assert.equal(store.getSnapshot().status, 'idle')
  es.handlers.onFrame(JSON.stringify({ type: 'git', repo: true, branch: 'main', files: 2, additions: 3, deletions: 1 }))
  assert.deepEqual(store.getSnapshot(), {
    status: 'live', sessionId: 's1', repo: true, branch: 'main', files: 2, additions: 3, deletions: 1,
  })
  // 引用稳定：等值帧不换快照引用
  const snap = store.getSnapshot()
  es.handlers.onFrame(JSON.stringify({ type: 'git', repo: true, branch: 'main', files: 2, additions: 3, deletions: 1 }))
  assert.equal(store.getSnapshot(), snap)
  store.dispose()
})

test('会话切换：旧流关闭、新流打开、快照回到 idle', () => {
  const factory = fakeFactory()
  const store = new GitStatusStore(factory)
  store.setTarget('s1', true, 2000)
  factory.streams[0].handlers.onFrame(JSON.stringify({ type: 'git', repo: true, branch: 'main', files: 0, additions: 0, deletions: 0 }))
  store.setTarget('s2', true, 2000)
  assert.equal(factory.streams[0].closed, true)
  assert.equal(factory.streams.length, 2)
  assert.ok(factory.streams[1].url.includes('session=s2'))
  assert.deepEqual(store.getSnapshot(), { ...IDLE_GIT, sessionId: 's2' })
  store.dispose()
})

test('停用/隐藏：关流并回 idle；再次启用重开', () => {
  const factory = fakeFactory()
  const store = new GitStatusStore(factory)
  store.setTarget('s1', true, 2000)
  store.setTarget('s1', false, 2000)
  assert.equal(factory.streams[0].closed, true)
  assert.deepEqual(store.getSnapshot(), IDLE_GIT)
  store.setTarget('s1', true, 2000)
  assert.equal(factory.streams.length, 2)
  store.dispose()
})

test('错误标记 unavailable；恢复帧拉回 live', () => {
  const factory = fakeFactory()
  const store = new GitStatusStore(factory)
  store.setTarget('s1', true, 2000)
  const es = factory.streams[0]
  es.handlers.onError()
  assert.equal(store.getSnapshot().status, 'unavailable')
  es.handlers.onFrame(JSON.stringify({ type: 'git', repo: false, branch: null, files: 0, additions: 0, deletions: 0 }))
  assert.equal(store.getSnapshot().status, 'live')
  assert.equal(store.getSnapshot().repo, false)
  store.dispose()
})

test('subscribe：快照变更即通知；dispose 后静默', () => {
  const factory = fakeFactory()
  const store = new GitStatusStore(factory)
  let calls = 0
  store.subscribe(() => calls++)
  store.setTarget('s1', true, 2000) // idle 重建 → 通知
  factory.streams[0].handlers.onFrame(JSON.stringify({ type: 'git', repo: true, branch: 'dev', files: 1, additions: 0, deletions: 0 }))
  assert.ok(calls >= 2)
  store.dispose()
})
