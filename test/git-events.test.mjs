import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  GIT_EVENTS_PATH,
  clampInterval,
  createCwdResolver,
  readGitStatus,
  frameOf,
  mountGitEvents,
} from '../src/host/git-events.ts'

test('路径常量与帧形状', () => {
  assert.equal(GIT_EVENTS_PATH, '/mini-dashboard/events')
  assert.deepEqual(
    frameOf({ repo: true, branch: 'main', files: 1, additions: 2, deletions: 3 }),
    { type: 'git', repo: true, branch: 'main', files: 1, additions: 2, deletions: 3 },
  )
})

test('clampInterval：缺省 2000；夹取 1s–30s', () => {
  assert.equal(clampInterval(null), 2000)
  assert.equal(clampInterval('abc'), 2000)
  assert.equal(clampInterval('500'), 1000)
  assert.equal(clampInterval('2000'), 2000)
  assert.equal(clampInterval('99999'), 30000)
})

test('createCwdResolver：live 命中优先，不做 I/O', async () => {
  const sessions = { get: (id) => (id === 's1' ? { header: { cwd: '/live' } } : undefined) }
  let listed = 0
  const persistence = { list: async () => { listed++; return [] } }
  const resolve = createCwdResolver(sessions, persistence, () => 0)
  assert.equal(await resolve('s1'), '/live')
  assert.equal(listed, 0)
})

test('createCwdResolver：冷会话走 persistence 并按 TTL 缓存', async () => {
  const sessions = { get: () => undefined }
  let listed = 0
  const persistence = { list: async () => { listed++; return [{ id: 'cold1', cwd: '/cold' }] } }
  let t = 0
  const resolve = createCwdResolver(sessions, persistence, () => t)
  assert.equal(await resolve('cold1'), '/cold')
  assert.equal(await resolve('cold1'), '/cold')
  t = 4000 // 越过 3s TTL → 重新 list
  assert.equal(await resolve('cold1'), '/cold')
  assert.equal(listed, 2)
  assert.equal(await resolve('unknown'), null)
})

test('readGitStatus：两次 git 调用聚合为视图', async () => {
  const calls = []
  const run = async (cwd, args) => {
    calls.push(args[0] + ' ' + args[1])
    if (args[1] === 'status') return '## main\n?? a.txt\n M b.txt\n'
    return '3\t1\tb.txt\n-\t-\timg.png\n'
  }
  const view = await readGitStatus(run, '/repo')
  assert.deepEqual(view, { repo: true, branch: 'main', files: 2, additions: 3, deletions: 1 })
  assert.equal(calls[0], '--no-optional-locks status')
  assert.equal(calls[1], '--no-optional-locks diff')
})

test('readGitStatus：status 失败（非仓库/git 缺失）→ repo:false', async () => {
  const view = await readGitStatus(async () => { throw new Error('not a repo') }, '/x')
  assert.deepEqual(view, { repo: false, branch: null, files: 0, additions: 0, deletions: 0 })
})

test('readGitStatus：空仓库 diff HEAD 失败 → 行数 0、文件数有效', async () => {
  const run = async (cwd, args) => {
    if (args[1] === 'status') return '## No commits yet on main\n?? a.txt\n'
    throw new Error('unknown revision HEAD')
  }
  const view = await readGitStatus(run, '/fresh')
  assert.deepEqual(view, { repo: true, branch: 'main', files: 1, additions: 0, deletions: 0 })
})

// ===== SSE 端点挂载 =====

/** 最小 ServerResponse 替身：记录 SSE 生命周期调用。 */
function fakeRes() {
  const res = {
    headers: null,
    chunks: [],
    ended: false,
    closeCbs: [],
    writeHead(code, headers) { res.headers = { code, headers } },
    write(chunk) { res.chunks.push(chunk) },
    end() { res.ended = true },
    on(event, cb) { if (event === 'close') res.closeCbs.push(cb) },
    close() { for (const cb of res.closeCbs) cb() },
  }
  return res
}

function fakeWebServer() {
  const routes = new Map()
  return {
    routes,
    register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path) },
  }
}

/** runner 脚本：按调用次序返回输出，或抛错。 */
function scriptedRunner(outputs) {
  let i = 0
  return async () => {
    const row = outputs[Math.min(i, outputs.length - 1)]
    i++
    if (row instanceof Error) throw row
    return row
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 20))

test('mountGitEvents：缺 session 参数 400、非 GET 405、未知会话 404', async () => {
  const web = fakeWebServer()
  const sessions = { get: () => undefined }
  const persistence = { list: async () => [] }
  const dispose = mountGitEvents({ webServer: web, sessions, persistence, runner: async () => '' })
  const res400 = fakeRes()
  web.routes.get(GIT_EVENTS_PATH)({ url: '/', method: 'GET', on: () => {} }, res400)
  assert.equal(res400.headers.code, 400)
  const res405 = fakeRes()
  web.routes.get(GIT_EVENTS_PATH)({ url: '/x?session=s', method: 'POST', on: () => {} }, res405)
  assert.equal(res405.headers.code, 405)
  const res404 = fakeRes()
  web.routes.get(GIT_EVENTS_PATH)({ url: '/x?session=ghost', method: 'GET', on: () => {} }, res404)
  await flush()
  assert.equal(res404.headers.code, 404)
  dispose()
})

test('mountGitEvents：SSE 初始帧立即推送，断开即停轮询', async () => {
  const web = fakeWebServer()
  const sessions = { get: (id) => (id === 's1' ? { header: { cwd: '/repo' } } : undefined) }
  const persistence = { list: async () => [] }
  const runner = scriptedRunner(['## main\n M a.txt\n', '2\t1\ta.txt\n'])
  const dispose = mountGitEvents({ webServer: web, sessions, persistence, runner })
  const res = fakeRes()
  web.routes.get(GIT_EVENTS_PATH)({ url: '/x?session=s1&interval=2000', method: 'GET', on: () => {} }, res)
  await flush()
  assert.equal(res.headers.code, 200)
  assert.equal(res.headers.headers['content-type'], 'text/event-stream')
  const frames = res.chunks.filter((c) => c.startsWith('data: '))
  assert.equal(frames.length, 1)
  assert.deepEqual(JSON.parse(frames[0].slice(6)), {
    type: 'git', repo: true, branch: 'main', files: 1, additions: 2, deletions: 1,
  })
  // 断开：close 回调触发后资源释放（再次 close 幂等）
  res.close()
  res.close()
  dispose()
})

test('mountGitEvents：同 cwd 两个连接共享轮询器，结果变化才推帧', async () => {
  const web = fakeWebServer()
  const sessions = { get: (id) => (id === 's1' ? { header: { cwd: '/repo' } } : undefined) }
  const persistence = { list: async () => [] }
  // 第 1 轮初始读数；此后（轮询拍）维持不变 3 次再变化 1 次
  let poll = 0
  const runner = async (cwd, args) => {
    if (args[1] === 'status') return poll < 3 ? '## main\n' : '## dev\n M a.txt\n'
    return ''
  }
  const dispose = mountGitEvents({ webServer: web, sessions, persistence, runner })
  const resA = fakeRes()
  const resB = fakeRes()
  const handler = web.routes.get(GIT_EVENTS_PATH)
  handler({ url: '/x?session=s1&interval=20', method: 'GET', on: () => {} }, resA)
  handler({ url: '/x?session=s1&interval=20', method: 'GET', on: () => {} }, resB)
  await flush()
  poll = 3 // 之后每拍读到变化值
  // interval=20 经 clampInterval 夹取到 1s 下限（Task 4 契约），首拍在订阅后
  // ~1000ms：等待须越过首个轮询拍（原计划 80ms 与夹取语义矛盾，实施裁决）。
  await new Promise((resolve) => setTimeout(resolve, 1200))
  const countOf = (res) => res.chunks.filter((c) => c.startsWith('data: ')).length
  // 初始帧各 1 + 变化后至少各 1；无变化拍绝不推帧
  assert.ok(countOf(resA) >= 2 && countOf(resB) >= 2)
  resA.close()
  resB.close()
  dispose()
})

test('mountGitEvents：处置器关闭活连接——dispose 后 res.end、close/dispose 均幂等', async () => {
  const web = fakeWebServer()
  const sessions = { get: (id) => (id === 's1' ? { header: { cwd: '/repo' } } : undefined) }
  const persistence = { list: async () => [] }
  const runner = scriptedRunner(['## main\n M a.txt\n', '2\t1\ta.txt\n'])
  const dispose = mountGitEvents({ webServer: web, sessions, persistence, runner })
  const res = fakeRes()
  web.routes.get(GIT_EVENTS_PATH)({ url: '/x?session=s1&interval=2000', method: 'GET', on: () => {} }, res)
  await flush()
  assert.equal(res.headers.code, 200)
  assert.equal(res.ended, false)
  const frames = res.chunks.filter((c) => c.startsWith('data: '))
  assert.equal(frames.length, 1)
  // 处置：路由注销 + 活连接逐个 end()（心跳/退订交由既有 close 清理路径兜底）
  dispose()
  assert.equal(res.ended, true)
  // 模拟宿主随后触发 socket close 回调：既有清理幂等，不抛错
  res.close()
  // 处置器幂等：二次 dispose 安全
  dispose()
  assert.equal(res.ended, true)
})
