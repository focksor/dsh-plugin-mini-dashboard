import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseStatusOutput,
  parseNumstatOutput,
  sameGitStatus,
  emptyGitStatus,
} from '../src/core/git.ts'

test('status 头行解析：纯分支名', () => {
  const out = '## main\n?? new.txt\n M a.txt\n'
  assert.deepEqual(parseStatusOutput(out), { branch: 'main', files: 2 })
})

test('status 头行解析：剥离 tracking 与 ahead/behind', () => {
  const out = '## main...origin/main [ahead 1, behind 2]\n M a.txt\n'
  assert.deepEqual(parseStatusOutput(out), { branch: 'main', files: 1 })
})

test('status 头行解析：detached HEAD', () => {
  const out = '## HEAD (no branch)\n'
  assert.deepEqual(parseStatusOutput(out), { branch: 'HEAD', files: 0 })
})

test('status 头行解析：空仓库 No commits yet', () => {
  const out = '## No commits yet on main\n?? a.txt\n?? b.txt\n'
  assert.deepEqual(parseStatusOutput(out), { branch: 'main', files: 2 })
})

test('status 头行解析：无头行 branch 为 null；CRLF 按行切分', () => {
  const out = ' M a.txt\r\n?? b.txt\r\n'
  assert.deepEqual(parseStatusOutput(out), { branch: null, files: 2 })
})

test('status 计数：rename 一行计 1，空行跳过', () => {
  const out = '## dev\nR  old.txt -> new.txt\nM  x.txt\n\n'
  assert.deepEqual(parseStatusOutput(out), { branch: 'dev', files: 2 })
})

test('numstat 解析：合计 ins/del，二进制 - 计 0，空输出为 0', () => {
  assert.deepEqual(parseNumstatOutput('3\t1\ta.txt\n5\t0\tb.txt\n-\t-\timg.png\n'), { additions: 8, deletions: 1 })
  assert.deepEqual(parseNumstatOutput(''), { additions: 0, deletions: 0 })
})

test('numstat 解析：路径含空格不影响前两列', () => {
  assert.deepEqual(parseNumstatOutput('2\t2\tmy file.txt\n'), { additions: 2, deletions: 2 })
})

test('sameGitStatus：逐字段比较', () => {
  const a = { repo: true, branch: 'main', files: 1, additions: 1, deletions: 0 }
  assert.equal(sameGitStatus(a, { ...a }), true)
  assert.equal(sameGitStatus(a, { ...a, files: 2 }), false)
  assert.equal(sameGitStatus(a, { ...a, repo: false }), false)
})

test('emptyGitStatus：全零不可用视图', () => {
  assert.deepEqual(emptyGitStatus(), { repo: false, branch: null, files: 0, additions: 0, deletions: 0 })
})
