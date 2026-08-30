import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  GIT_EVENTS_PATH,
  clampInterval,
  createCwdResolver,
  readGitStatus,
  frameOf,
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
