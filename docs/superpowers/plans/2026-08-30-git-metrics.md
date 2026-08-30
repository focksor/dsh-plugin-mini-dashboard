# git 分支/变更/组合指标 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为迷你仪表盘新增「分支」「变更」「git 状态」三个指标：宿主半区以 SSE 推送当前会话仓库的 git 状态，客户端订阅渲染。

**Architecture:** 宿主半区用 `ctx.webServer.register` 挂载 `GET /mini-dashboard/events?session=<id>&interval=<ms>` SSE 端点（与内置 client-hmr 同机制），按会话 id 解析 cwd（live sessions / 冷会话 persistence，3s TTL），按 cwd 复用轮询器（引用计数）执行 git，结果变化才推帧；客户端 `GitStatusStore` 持有 EventSource，uSES 快照并入 `DashView`，经 `metricCells` 渲染。

**Tech Stack:** TypeScript（node:test + `--experimental-strip-types` 直测 src）、esbuild 双入口构建、React 18（宿主注入）、Node `node:child_process.execFile`。

**规格：** `docs/superpowers/specs/2026-08-30-git-metrics-design.md`

## Global Constraints

- 不新增任何 npm 依赖；宿主半区 node 内置模块只允许 `node:child_process`
- 测试命令：`node --test --experimental-strip-types`（pretest 先 `node scripts/build.mjs`）；测试直接 import `../src/*.ts`
- 所有新增注释使用中文，遵循仓库现有注释风格（讲契约与原因）
- git 调用固定：`execFile('git', args, { timeout: 4000, maxBuffer: 8*1024*1024, windowsHide: true })`，全局参数 `--no-optional-locks`，无 shell
- 端点只接受 `session`（会话 id）与 `interval`（1–30s 夹取）两个查询参数；不收路径
- SSE 帧形状（wire 契约，两端一致）：`{ type: 'git', repo: boolean, branch: string|null, files: number, additions: number, deletions: number }`
- 新指标 id：`gitBranch` / `gitChanges` / `gitStatus`，追加到 `METRIC_BASE_ORDER` 尾部，可见性默认 `true`，不进 `TREND_METRIC_IDS`
- 全链路 fail-soft：任何服务/git 缺失都降级为显示 `—`，绝不抛出影响面板其余指标

---

### Task 1: core/git.ts —— git 输出解析纯函数

**Files:**
- Create: `src/core/git.ts`
- Test: `test/git.test.mjs`

**Interfaces:**
- Produces: `GitStatusView { repo: boolean; branch: string|null; files: number; additions: number; deletions: number }`、`parseStatusOutput(output: string): { branch: string|null; files: number }`、`parseNumstatOutput(output: string): { additions: number; deletions: number }`、`sameGitStatus(a: GitStatusView, b: GitStatusView): boolean`（Task 4/5 消费）

- [ ] **Step 1: 写失败测试**

创建 `test/git.test.mjs`：

```js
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
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test --experimental-strip-types test/git.test.mjs`
Expected: FAIL（`Cannot find module '../src/core/git.ts'`）

- [ ] **Step 3: 最小实现**

创建 `src/core/git.ts`：

```ts
/**
 * git 指标纯函数层：porcelain v1 与 numstat 输出解析、视图聚合。
 * 零 Node 依赖（node:test 直测）；宿主半区 git-events 与客户端格式化共用视图形状。
 */

/** git 状态视图（SSE 帧的业务负载；repo=false 时其余字段无意义）。 */
export interface GitStatusView {
  repo: boolean
  branch: string | null
  files: number
  additions: number
  deletions: number
}

/** 全零不可用视图：git 缺失 / 非仓库 / 执行失败时的兜底形状。 */
export function emptyGitStatus(): GitStatusView {
  return { repo: false, branch: null, files: 0, additions: 0, deletions: 0 }
}

/**
 * 解析 `git status --porcelain=v1 --branch` 输出。
 * - `## ` 头行 → 分支：剥离 tracking（`...` 起）与 ahead/behind；
 *   detached 显示 `HEAD`；空仓库取 `No commits yet on <分支>` 的分支名；
 * - 其余非空行 → 改动文件数（v1 下 rename 一行计 1；`??` 未跟踪计入）。
 */
export function parseStatusOutput(output: string): { branch: string | null; files: number } {
  let branch: string | null = null
  let files = 0
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '') continue
    if (line.startsWith('## ')) {
      branch = parseBranchHeader(line.slice(3))
      continue
    }
    files++
  }
  return { branch, files }
}

/** 单个 `##` 头行内容 → 分支名。 */
function parseBranchHeader(rest: string): string | null {
  const noCommits = /^No commits yet on (.+)$/.exec(rest)
  if (noCommits !== null) return noCommits[1]
  if (rest === 'HEAD (no branch)') return 'HEAD'
  const cut = rest.indexOf('...')
  return cut === -1 ? rest : rest.slice(0, cut)
}

/**
 * 解析 `git diff HEAD --numstat` 输出：每行 `ins\tdel\tpath`，
 * 二进制文件前两列为 `-` 计 0；路径可能含空格，只取前两列。
 */
export function parseNumstatOutput(output: string): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const rawLine of output.split(/\r?\n/)) {
    if (rawLine === '') continue
    const parts = rawLine.split('\t')
    if (parts.length < 3) continue
    additions += parseCount(parts[0])
    deletions += parseCount(parts[1])
  }
  return { additions, deletions }
}

function parseCount(field: string): number {
  if (field === '-') return 0
  const n = Number.parseInt(field, 10)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** 帧差分依据：逐字段等值（轮询结果不变即不推帧）。 */
export function sameGitStatus(a: GitStatusView, b: GitStatusView): boolean {
  return (
    a.repo === b.repo &&
    a.branch === b.branch &&
    a.files === b.files &&
    a.additions === b.additions &&
    a.deletions === b.deletions
  )
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test --experimental-strip-types test/git.test.mjs`
Expected: PASS（10 个测试全绿）

- [ ] **Step 5: 提交**

```bash
git add src/core/git.ts test/git.test.mjs
git commit -m "feat(git): porcelain/numstat 解析纯函数"
```

---

### Task 2: config.ts —— 三个新指标 id 与可见性开关

**Files:**
- Modify: `src/config.ts`（MetricId、METRIC_BASE_ORDER、METRIC_UNION、MiniDashboardConfig、CONFIG_DEFAULTS、Config schema）
- Test: `test/config.test.mjs`（追加用例）

**Interfaces:**
- Produces: `MetricId` 联合新增 `'gitBranch' | 'gitChanges' | 'gitStatus'`；`MiniDashboardConfig` 新增 `gitBranchVisible/gitChangesVisible/gitStatusVisible: boolean`（默认 true）；`CONFIG_DEFAULTS` 含三项。Task 6/7 消费。

- [ ] **Step 1: 写失败测试**

在 `test/config.test.mjs` 末尾追加：

```js
test('git 三指标：空对象解析出默认可见', () => {
  const resolved = Config({})
  assert.equal(resolved.gitBranchVisible, true)
  assert.equal(resolved.gitChangesVisible, true)
  assert.equal(resolved.gitStatusVisible, true)
})

test('git 三指标：归一化时追加到 metricOrder 尾部（老配置升级）', () => {
  const legacy = { ...CONFIG_DEFAULTS, metricOrder: ['active', 'speedIn'] }
  const normalized = normalizeConfig(legacy)
  assert.deepEqual(normalized.metricOrder, [
    'active', 'speedIn',
    'todaySessions', 'speedOut', 'todayIn', 'todayOut', 'cacheRead', 'cacheWrite',
    'gitBranch', 'gitChanges', 'gitStatus',
  ])
})

test('git 三指标：默认排列位于尾部', () => {
  assert.deepEqual(CONFIG_DEFAULTS.metricOrder.slice(-3), ['gitBranch', 'gitChanges', 'gitStatus'])
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test --experimental-strip-types test/config.test.mjs`
Expected: FAIL（`gitBranchVisible` 为 undefined / deepEqual 不匹配）

- [ ] **Step 3: 最小实现**

`src/config.ts` 五处修改（保持既有字段顺序，git 相关一律放尾部）：

① `MetricId` 联合与 `METRIC_BASE_ORDER`：

```ts
/** 指标稳定 ID 与默认排列。 */
export type MetricId =
  | 'active'
  | 'todaySessions'
  | 'speedIn'
  | 'speedOut'
  | 'todayIn'
  | 'todayOut'
  | 'cacheRead'
  | 'cacheWrite'
  | 'gitBranch'
  | 'gitChanges'
  | 'gitStatus'

export const METRIC_BASE_ORDER: MetricId[] = [
  'active',
  'todaySessions',
  'speedIn',
  'speedOut',
  'todayIn',
  'todayOut',
  'cacheRead',
  'cacheWrite',
  'gitBranch',
  'gitChanges',
  'gitStatus',
]
```

② `METRIC_UNION` 的 `z.union([...])` 数组尾部追加 `'gitBranch', 'gitChanges', 'gitStatus',` 三行。

③ `MiniDashboardConfig` 接口，在 `todayCacheWriteVisible: boolean` 之后追加：

```ts
  /** 当前会话 git 分支可见性 */
  gitBranchVisible: boolean
  /** 当前会话工作区变更可见性 */
  gitChangesVisible: boolean
  /** 分支+变更组合条目可见性 */
  gitStatusVisible: boolean
```

④ `CONFIG_DEFAULTS`，在 `todayCacheWriteVisible: true,` 之后追加：

```ts
  gitBranchVisible: true,
  gitChangesVisible: true,
  gitStatusVisible: true,
```

⑤ `Config` schema，在 `todayCacheWriteVisible: z.boolean().default(true),` 之后追加：

```ts
  gitBranchVisible: z.boolean().default(true),
  gitChangesVisible: z.boolean().default(true),
  gitStatusVisible: z.boolean().default(true),
```

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test --experimental-strip-types test/config.test.mjs`
Expected: PASS（原有用例 + 3 个新用例全绿）

- [ ] **Step 5: 全量回归（防止默认值断言被新字段打破）**

Run: `node --test --experimental-strip-types`
Expected: 除 `test/host.test.mjs` 外全绿；若有既有用例因 CONFIG_DEFAULTS deepEqual 断言失败，把该断言改为逐字段或补充新字段后重跑至全绿。

- [ ] **Step 6: 提交**

```bash
git add src/config.ts test/config.test.mjs
git commit -m "feat(config): gitBranch/gitChanges/gitStatus 指标 id 与可见性开关"
```

---

### Task 3: format.ts —— git 值格式化

**Files:**
- Modify: `src/core/format.ts`（追加两个纯函数）
- Test: `test/git.test.mjs`（追加用例）

**Interfaces:**
- Produces: `formatGitChanges(c: { files; additions; deletions } | null | undefined): string`（干净 → `'0'`；有变更 → `'N · +A -D'`；不可用 → `'\u2014'`）与 `formatGitSummary(branch: string|null|undefined, c: 同上): string`（干净 → 分支名；有变更 → `'branch · N · +A -D'`；不可用 → `'\u2014'`）。Task 7 的 `cellValues` 消费。

- [ ] **Step 1: 写失败测试**

在 `test/git.test.mjs` 追加 import 与用例：

```js
import { formatGitChanges, formatGitSummary } from '../src/core/format.ts'

test('formatGitChanges：null/undefined 显示占位符', () => {
  assert.equal(formatGitChanges(null), '—')
  assert.equal(formatGitChanges(undefined), '—')
})

test('formatGitChanges：干净显示 0，有变更显示 N · +A -D', () => {
  assert.equal(formatGitChanges({ files: 0, additions: 0, deletions: 0 }), '0')
  assert.equal(formatGitChanges({ files: 3, additions: 42, deletions: 7 }), '3 · +42 -7')
})

test('formatGitSummary：无分支显示占位符；干净只显示分支', () => {
  assert.equal(formatGitSummary(null, { files: 0, additions: 0, deletions: 0 }), '—')
  assert.equal(formatGitSummary('main', { files: 0, additions: 0, deletions: 0 }), 'main')
  assert.equal(formatGitSummary('main', { files: 3, additions: 42, deletions: 7 }), 'main · 3 · +42 -7')
  assert.equal(formatGitSummary('HEAD', null), 'HEAD')
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test --experimental-strip-types test/git.test.mjs`
Expected: FAIL（`formatGitChanges` 未导出）

- [ ] **Step 3: 最小实现**

在 `src/core/format.ts` 末尾追加：

```ts
/** git 指标「变更」值：干净 → '0'；有变更 → 'N · +A -D'；不可用 → '—'。 */
export function formatGitChanges(
  c: { files: number; additions: number; deletions: number } | null | undefined,
): string {
  if (c === null || c === undefined) return '—'
  if (c.files === 0) return '0'
  return `${c.files} · +${c.additions} -${c.deletions}`
}

/** git 指标「git 状态」组合值：干净 → 分支名；有变更 → 'branch · N · +A -D'；分支缺失 → '—'；变更不可用 → 仅分支名。 */
export function formatGitSummary(
  branch: string | null | undefined,
  c: { files: number; additions: number; deletions: number } | null | undefined,
): string {
  if (branch === null || branch === undefined || branch === '') return '—'
  if (c === null || c === undefined) return branch
  const changes = formatGitChanges(c)
  return changes === '0' ? branch : `${branch} · ${changes}`
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test --experimental-strip-types test/git.test.mjs`
Expected: PASS（全部用例绿）

- [ ] **Step 5: 提交**

```bash
git add src/core/format.ts test/git.test.mjs
git commit -m "feat(git): 变更/组合指标值格式化"
```

---

### Task 4: host/git-events.ts —— cwd 解析与 git 执行

**Files:**
- Create: `src/host/git-events.ts`（本任务只做前半部分：常量、faces、clampInterval、createCwdResolver、execGit、readGitStatus、frameOf）
- Test: `test/git-events.test.mjs`

**Interfaces:**
- Consumes: Task 1 的 `GitStatusView/parseStatusOutput/parseNumstatOutput/sameGitStatus/emptyGitStatus`
- Produces（Task 5 消费）: `GIT_EVENTS_PATH = '/mini-dashboard/events'`、`clampInterval(raw: string|null): number`、`createCwdResolver(sessions, persistence, now): (id: string) => Promise<string|null>`、`execGit: GitRunner`、`readGitStatus(run, cwd): Promise<GitStatusView>`、`frameOf(view): GitEventFrame`、faces 类型 `GitWebServerFace/GitSessionsFace/GitPersistenceFace/GitRunner`

- [ ] **Step 1: 写失败测试**

创建 `test/git-events.test.mjs`：

```js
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
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test --experimental-strip-types test/git-events.test.mjs`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 最小实现（前半部分）**

创建 `src/host/git-events.ts`：

```ts
/**
 * git 指标 SSE 端点（宿主半区）。
 *
 * 路由：GET /mini-dashboard/events?session=<id>&interval=<ms>
 * - 只接受会话 id，绝不从 wire 收路径：cwd 一律由宿主解析 —— live
 *   （ctx.sessions.get(id).header.cwd）优先，冷会话走 sessionPersistence.list()
 *   （3s TTL 缓存，避免每请求全量列头）；未知会话/无 cwd → 404。
 * - 响应为 text/event-stream：连接建立即推初始帧，之后按 interval 轮询 git，
 *   与上次结果不同才推帧；20s 心跳注释防中间层闲置断开。
 * - 同一 cwd 的多窗口共享一个轮询器（引用计数，间隔取首个订阅者），
 *   最后一个订阅者离开即销毁。组合缺服务时静默不挂载；请求级错误 fail-soft。
 *
 * git 执行经 GitRunner 注入（默认 execFile，无 shell、超时熔断），便于测试替换。
 */

import { execFile } from 'node:child_process'
import {
  emptyGitStatus,
  parseNumstatOutput,
  parseStatusOutput,
  sameGitStatus,
  type GitStatusView,
} from '../core/git.ts'

/** SSE 帧形状（wire 契约，客户端 gitStatus.ts 据此校验）。 */
export interface GitEventFrame {
  type: 'git'
  repo: boolean
  branch: string | null
  files: number
  additions: number
  deletions: number
}

/** 视图 → wire 帧。 */
export function frameOf(view: GitStatusView): GitEventFrame {
  return { type: 'git', repo: view.repo, branch: view.branch, files: view.files, additions: view.additions, deletions: view.deletions }
}

/** webServer.register 的最小使用面（真实来源：ctx.webServer）。 */
export interface GitWebServerFace {
  register(route: { kind: 'exact'; path: string; handler: (req: unknown, res: unknown) => void }): () => void
}

/** 宿主 sessions 运行时最小面：get(id) → Session（header.cwd 由会话头冻结）。 */
export interface GitSessionsFace {
  get(id: string): { header?: { cwd?: unknown } } | undefined
}

/** sessionPersistence 最小面：list() → 会话头元数据（identity 检查只需 id+cwd）。 */
export interface GitPersistenceFace {
  list(signal?: AbortSignal): Promise<Array<{ id?: unknown; cwd?: unknown }>>
}

/** git 执行器（可注入测试替身）；resolve stdout 或 reject（fail-soft 语义在调用侧）。 */
export type GitRunner = (cwd: string, args: string[]) => Promise<string>

export const GIT_EVENTS_PATH = '/mini-dashboard/events'

const DEFAULT_INTERVAL_MS = 2000
const MIN_INTERVAL_MS = 1000
const MAX_INTERVAL_MS = 30000
const GIT_TIMEOUT_MS = 4000
const CWD_TTL_MS = 3000
const HEARTBEAT_MS = 20_000

/** 查询参数 interval 夹取：非法/缺省 2000，范围 [1s, 30s]。 */
export function clampInterval(raw: string | null): number {
  const n = Number.parseInt(raw ?? '', 10)
  if (!Number.isFinite(n)) return DEFAULT_INTERVAL_MS
  return Math.min(Math.max(n, MIN_INTERVAL_MS), MAX_INTERVAL_MS)
}

/** 冷会话 cwd 缓存行。 */
interface CwdCache {
  at: number
  map: Map<string, string>
}

/**
 * 会话 id → cwd 解析器。live 命中零 I/O；冷会话 list() 结果按 TTL 缓存，
 * 并发请求合并为一次 list（inFlight 复用），TTL 过期后下一次读取触发重拉。
 */
export function createCwdResolver(
  sessions: GitSessionsFace | undefined,
  persistence: GitPersistenceFace | undefined,
  now: () => number,
): (sessionId: string) => Promise<string | null> {
  let cache: CwdCache | null = null
  let inFlight: Promise<Map<string, string>> | null = null
  const loadCold = async (): Promise<Map<string, string>> => {
    const map = new Map<string, string>()
    if (persistence !== undefined && typeof persistence.list === 'function') {
      try {
        for (const row of await persistence.list()) {
          if (typeof row?.id === 'string' && typeof row?.cwd === 'string' && row.cwd !== '') {
            map.set(row.id, row.cwd)
          }
        }
      } catch {
        // 列头失败视为无冷会话：live 会话不受影响
      }
    }
    return map
  }
  return async (sessionId: string): Promise<string | null> => {
    const live = sessions?.get(sessionId) as { header?: { cwd?: unknown } } | undefined
    const liveCwd = live?.header?.cwd
    if (typeof liveCwd === 'string' && liveCwd !== '') return liveCwd
    const t = now()
    if (cache !== null && t - cache.at < CWD_TTL_MS) return cache.map.get(sessionId) ?? null
    if (inFlight === null) inFlight = loadCold().finally(() => { inFlight = null })
    const map = await inFlight
    cache = { at: now(), map }
    return map.get(sessionId) ?? null
  }
}

/** 默认 git 执行器：固定参数面（无 shell）、超时熔断、隐藏窗口。 */
export const execGit: GitRunner = (cwd, args) =>
  new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error !== null) reject(error)
        else resolve(stdout.toString())
      },
    )
  })

/**
 * 单仓库完整读数：status（分支+文件数）+ diff HEAD --numstat（+/- 行数）。
 * status 失败（git 缺失/非仓库/超时）→ repo:false 兜底；
 * 仅 diff 失败（空仓库无 HEAD）→ 行数按 0，文件数仍有效。
 */
export async function readGitStatus(run: GitRunner, cwd: string): Promise<GitStatusView> {
  let status: string
  try {
    status = await run(cwd, ['--no-optional-locks', 'status', '--porcelain=v1', '--branch'])
  } catch {
    return emptyGitStatus()
  }
  const { branch, files } = parseStatusOutput(status)
  let additions = 0
  let deletions = 0
  try {
    const numstat = await run(cwd, ['--no-optional-locks', 'diff', 'HEAD', '--numstat'])
    ;({ additions, deletions } = parseNumstatOutput(numstat))
  } catch {
    // 空仓库等场景：行数按 0
  }
  return { repo: true, branch, files, additions, deletions }
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test --experimental-strip-types test/git-events.test.mjs`
Expected: PASS（7 个测试全绿）

- [ ] **Step 5: 提交**

```bash
git add src/host/git-events.ts test/git-events.test.mjs
git commit -m "feat(git): 会话 cwd 解析与 git 读数"
```

---

### Task 5: host/git-events.ts —— SSE 端点挂载与 src/index.ts 接线

**Files:**
- Modify: `src/host/git-events.ts`（追加后半部分：GitPollers、mountGitEvents、sseData）
- Modify: `src/index.ts`（新增 `inject(['webServer', 'sessions', 'sessionPersistence'])` 接线）
- Test: `test/git-events.test.mjs`（追加用例）、`test/host.test.mjs`（追加接线断言）

**Interfaces:**
- Consumes: Task 4 全部导出；宿主 `ctx.effect`（处置归属 fiber）
- Produces: `mountGitEvents(deps: GitEventsDeps): () => void`（返回整体处置器）；`GitEventsDeps { webServer; sessions?; persistence?; runner?; now? }`

- [ ] **Step 1: 写失败测试**

在 `test/git-events.test.mjs` 追加（import 行补充 `mountGitEvents`）：

```js
import { mountGitEvents } from '../src/host/git-events.ts'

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
  // interval=20 会被 clampInterval 夹到 1s 下限（Task 4 已测契约），等一个完整轮询拍
  await new Promise((resolve) => setTimeout(resolve, 1200))
  const countOf = (res) => res.chunks.filter((c) => c.startsWith('data: ')).length
  // 初始帧各 1 + 变化后至少各 1；无变化拍绝不推帧
  assert.ok(countOf(resA) >= 2 && countOf(resB) >= 2)
  resA.close()
  resB.close()
  dispose()
})
```

同时在 `test/host.test.mjs` 末尾追加：

```js
test('apply 经 ctx.inject 声明 webServer/sessions/sessionPersistence 依赖', async () => {
  const mod = await import('../lib/index.js')
  const calls = []
  // 与本文件既有用例同款忠实假 ctx：installSettingsSection 需要 settings/effect。
  const callbackCtx = {
    settings: { register: () => ({ get: () => undefined, watch: () => () => {} }) },
    effect: () => () => {},
  }
  const ctx = { inject: (deps, callback) => { calls.push(deps); callback(callbackCtx) } }
  mod.apply(ctx)
  assert.ok(
    calls.some((deps) => deps.includes('webServer') && deps.includes('sessions') && deps.includes('sessionPersistence')),
    `inject 应声明 git 端点依赖，实际：${JSON.stringify(calls)}`,
  )
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test --experimental-strip-types test/git-events.test.mjs && node --test --experimental-strip-types test/host.test.mjs`
Expected: FAIL（`mountGitEvents` 未导出；host 用例因 lib 未重建而 FAIL —— 先 `node scripts/build.mjs` 再跑 host 用例）

- [ ] **Step 3: 实现（git-events.ts 后半部分）**

在 `src/host/git-events.ts` 末尾追加：

```ts
// —— SSE 端点挂载 ——

/** 请求的最小读取面。 */
interface ReqLike {
  url?: string | undefined
  method?: string | undefined
  on?(event: string, cb: () => void): unknown
}

/** 响应的最小写入面（SSE 生命周期归本 handler 所有）。 */
interface ResLike {
  writeHead(code: number, headers: Record<string, string>): unknown
  write(chunk: string): unknown
  end(chunk?: string): unknown
  on(event: string, cb: () => void): unknown
}

function sseData(frame: GitEventFrame): string {
  return `data: ${JSON.stringify(frame)}\n\n`
}

interface Poller {
  cwd: string
  intervalMs: number
  timer: ReturnType<typeof setInterval> | null
  last: GitStatusView | null
  refs: number
  subscribers: Set<(view: GitStatusView) => void>
}

/** 按 cwd 复用的轮询器注册表：引用计数归零即销毁（多窗口共享一次 git 执行）。 */
class GitPollers {
  private readonly map = new Map<string, Poller>()
  // 注：不用 TS 参数属性（--experimental-strip-types 不支持），显式字段声明。
  private readonly run: GitRunner

  constructor(run: GitRunner) {
    this.run = run
  }

  subscribe(cwd: string, intervalMs: number, fn: (view: GitStatusView) => void): () => void {
    let poller = this.map.get(cwd)
    if (poller === undefined) {
      poller = { cwd, intervalMs, timer: null, last: null, refs: 0, subscribers: new Set() }
      this.map.set(cwd, poller)
      poller.timer = setInterval(() => void this.poll(poller as Poller), intervalMs)
      poller.timer.unref?.()
    }
    poller.refs++
    poller.subscribers.add(fn)
    // 已有读数直接回放（免一次重复执行）；否则立即首拍
    if (poller.last !== null) fn(poller.last)
    else void this.poll(poller)
    return () => {
      const p = this.map.get(cwd)
      if (p === undefined) return
      p.subscribers.delete(fn)
      p.refs--
      if (p.refs <= 0) {
        if (p.timer !== null) clearInterval(p.timer)
        this.map.delete(cwd)
      }
    }
  }

  /** 单拍：读数 → 与上次等值则静默（不推帧），否则广播给全部订阅者。 */
  private async poll(poller: Poller): Promise<void> {
    const view = await readGitStatus(this.run, poller.cwd).catch(() => emptyGitStatus())
    if (poller.last !== null && sameGitStatus(poller.last, view)) return
    poller.last = view
    for (const fn of poller.subscribers) {
      try {
        fn(view)
      } catch {
        // 单订阅者失败不影响其余
      }
    }
  }

  disposeAll(): void {
    for (const poller of this.map.values()) {
      if (poller.timer !== null) clearInterval(poller.timer)
    }
    this.map.clear()
  }
}

export interface GitEventsDeps {
  webServer: GitWebServerFace
  sessions?: GitSessionsFace
  persistence?: GitPersistenceFace
  runner?: GitRunner
  now?: () => number
}

/**
 * 挂载 SSE 端点并接管全部生命周期：路由注册、按 cwd 轮询器、心跳与断开清理。
 * 返回整体处置器（路由注销 + 轮询器全停）；调用方应经 ctx.effect 归属插件 fiber。
 */
export function mountGitEvents(deps: GitEventsDeps): () => void {
  const run = deps.runner ?? execGit
  const resolveCwd = createCwdResolver(deps.sessions, deps.persistence, deps.now ?? Date.now)
  const pollers = new GitPollers(run)

  const handle = (reqLike: ReqLike, resLike: ResLike): void => {
    try {
      if ((reqLike.method ?? 'GET') !== 'GET') {
        resLike.writeHead(405, {})
        resLike.end()
        return
      }
      const url = new URL(reqLike.url ?? '/', 'http://localhost')
      const sessionId = url.searchParams.get('session')
      if (sessionId === null || sessionId === '') {
        resLike.writeHead(400, {})
        resLike.end()
        return
      }
      const intervalMs = clampInterval(url.searchParams.get('interval'))
      void resolveCwd(sessionId)
        .then((cwd) => {
          if (cwd === null) {
            resLike.writeHead(404, { 'content-type': 'application/json' })
            resLike.end('{"error":"session-not-found"}')
            return
          }
          resLike.writeHead(200, {
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache',
            connection: 'keep-alive',
          })
          resLike.write(': connected\n\n')
          let closed = false
          const heartbeat = setInterval(() => {
            try {
              resLike.write(': ping\n\n')
            } catch {
              // 写失败按断开处理（close 回调会做清理）
            }
          }, HEARTBEAT_MS)
          heartbeat.unref?.()
          const unsubscribe = pollers.subscribe(cwd, intervalMs, (view) => {
            try {
              resLike.write(sseData(frameOf(view)))
            } catch {
              // 同上：写失败等 close 兜底
            }
          })
          const cleanup = (): void => {
            if (closed) return
            closed = true
            clearInterval(heartbeat)
            unsubscribe()
          }
          reqLike.on?.('close', cleanup)
          resLike.on?.('close', cleanup)
        })
        .catch(() => {
          try {
            resLike.writeHead(500, {})
            resLike.end()
          } catch {
            // 响应已不可写：忽略
          }
        })
    } catch {
      try {
        resLike.end()
      } catch {
        // 兜底忽略
      }
    }
  }

  const disposeRoute = deps.webServer.register({ kind: 'exact', path: GIT_EVENTS_PATH, handler: (req, res) => handle(req as ReqLike, res as ResLike) })
  return () => {
    disposeRoute()
    pollers.disposeAll()
  }
}
```

- [ ] **Step 4: 接线 src/index.ts**

`src/index.ts` 三处修改：

① 顶部 import 追加：

```ts
import { mountGitEvents, type GitPersistenceFace, type GitSessionsFace, type GitWebServerFace } from './host/git-events.ts'
```

② `apply()` 内、`inject(['sessionProjections'], …)` 之后追加：

```ts
  // git 指标 SSE 端点：路由 + 轮询器 + 处置全部归属本 fiber；服务缺失的组合
  // 不挂载，客户端 EventSource 连不上即显示 —（全链路 fail-soft）。
  inject(['webServer', 'sessions', 'sessionPersistence'], (inner) => {
    mountGitEventsOnScope(inner)
  })
```

③ 文件末尾追加接线函数：

```ts
/**
 * git 端点接线：三服务齐备才挂载；register/effect 任一不可用即静默放弃。
 * logger 属 inject 守卫面，读取失败降级为无日志（与 backfill 接线同款防御）。
 */
function mountGitEventsOnScope(inner: unknown): void {
  const svc = inner as Record<string, unknown>
  const webServer = svc.webServer as GitWebServerFace | undefined
  const sessions = svc.sessions as GitSessionsFace | undefined
  const persistence = svc.sessionPersistence as GitPersistenceFace | undefined
  if (webServer === undefined || typeof webServer.register !== 'function') return
  let logger: { warn(message: string): void } | undefined
  try {
    const candidate = svc.logger as { warn?: unknown } | undefined
    if (candidate !== undefined && typeof candidate.warn === 'function') {
      logger = candidate as { warn(message: string): void }
    }
  } catch {
    logger = undefined
  }
  try {
    const dispose = mountGitEvents({ webServer, sessions, persistence })
    const effect = (svc as { effect?: unknown }).effect as
      | ((fn: () => (() => void) | void) => unknown)
      | undefined
    if (typeof effect === 'function') {
      effect(() => dispose)
    }
  } catch (error) {
    logger?.warn(`mini-dashboard: git events endpoint mount failed: ${String(error)}`)
  }
}
```

- [ ] **Step 5: 构建并全量跑测试**

Run: `node scripts/build.mjs && node --test --experimental-strip-types`
Expected: 全绿（host.test.mjs 新用例验证 lib/index.js 注入了三个依赖）

- [ ] **Step 6: 提交**

```bash
git add src/host/git-events.ts src/index.ts test/git-events.test.mjs test/host.test.mjs
git commit -m "feat(git): SSE 端点挂载与宿主接线"
```

---

### Task 6: client/gitStatus.ts —— GitStatusStore

**Files:**
- Create: `src/client/gitStatus.ts`
- Test: `test/git-status.test.mjs`

**Interfaces:**
- Consumes: wire 帧形状 `{ type: 'git', repo, branch, files, additions, deletions }`（Task 4/5 定义）
- Produces（Task 7 消费）: `GitSnapshot { status: 'idle'|'live'|'unavailable'; sessionId: string|undefined; repo: boolean; branch: string|null; files: number; additions: number; deletions: number }`、`IDLE_GIT`、`GitStatusStore`（`getSnapshot(): GitSnapshot`、`subscribe(cb): () => void`、`setTarget(sessionId: string|undefined, enabled: boolean, intervalMs: number): void`、`dispose(): void`）、`EventSourceFactory` 注入面

- [ ] **Step 1: 写失败测试**

创建 `test/git-status.test.mjs`：

```js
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
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test --experimental-strip-types test/git-status.test.mjs`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 最小实现**

创建 `src/client/gitStatus.ts`：

```ts
/**
 * git 指标客户端存储：持有当前会话的 SSE 流（/mini-dashboard/events），
 * 把宿主推送的 git 帧折算成引用稳定的可渲染快照（uSES 契约）。
 * EventSource 工厂可注入（测试替身）；断流/关流/会话切换全部 fail-soft ——
 * 任何异常都只影响本组指标显示 —，绝不波及面板其余指标。
 */
import type { GitEventFrame } from '../host/git-events.ts'

export interface GitSnapshot {
  status: 'idle' | 'live' | 'unavailable'
  sessionId: string | undefined
  repo: boolean
  branch: string | null
  files: number
  additions: number
  deletions: number
}

export const IDLE_GIT: GitSnapshot = {
  status: 'idle',
  sessionId: undefined,
  repo: false,
  branch: null,
  files: 0,
  additions: 0,
  deletions: 0,
}

/** git SSE 端点路径（与宿主 GIT_EVENTS_PATH 一致；客户端不 import 宿主文件）。 */
export const GIT_EVENTS_PATH = '/mini-dashboard/events'

export type EventSourceLike = { close(): void }

export interface EventSourceHandlers {
  onFrame(data: string): void
  onError(): void
  onOpen(): void
}

export type EventSourceFactory = (url: string, handlers: EventSourceHandlers) => EventSourceLike

/** 默认工厂：浏览器原生 EventSource（onmessage = 帧；onerror = 故障/断线信号）。 */
const defaultFactory: EventSourceFactory = (url, handlers) => {
  const es = new EventSource(url)
  es.onmessage = (ev: MessageEvent<string>) => handlers.onFrame(typeof ev.data === 'string' ? ev.data : '')
  es.onerror = () => handlers.onError()
  es.onopen = () => handlers.onOpen()
  return es
}

/** 帧校验：形状不符一律 null（wire 数据不可信）。 */
function parseFrame(data: string): Omit<GitEventFrame, 'type'> | null {
  try {
    const value: unknown = JSON.parse(data)
    if (typeof value !== 'object' || value === null) return null
    const v = value as Record<string, unknown>
    if (v.type !== 'git') return null
    const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0)
    return {
      repo: v.repo === true,
      branch: typeof v.branch === 'string' && v.branch !== '' ? v.branch : null,
      files: num(v.files),
      additions: num(v.additions),
      deletions: num(v.deletions),
    }
  } catch {
    return null
  }
}

function sameSnapshot(a: GitSnapshot, b: GitSnapshot): boolean {
  return (
    a.status === b.status &&
    a.sessionId === b.sessionId &&
    a.repo === b.repo &&
    a.branch === b.branch &&
    a.files === b.files &&
    a.additions === b.additions &&
    a.deletions === b.deletions
  )
}

export class GitStatusStore {
  private snapshot: GitSnapshot = IDLE_GIT
  private readonly listeners = new Set<() => void>()
  private es: EventSourceLike | null = null
  private targetSid: string | undefined = undefined
  private targetEnabled = false
  private intervalMs = 2000
  private readonly factory: EventSourceFactory

  constructor(factory: EventSourceFactory = defaultFactory) {
    this.factory = factory
  }

  getSnapshot(): GitSnapshot {
    return this.snapshot
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }

  /**
   * 更新目标：会话切换 / 启用态 / 间隔任一变化即重建流并回到 idle
   * （首帧到达前显示 —）。间隔变化也重建：刷新间隔是用户显式选择。
   */
  setTarget(sessionId: string | undefined, enabled: boolean, intervalMs: number): void {
    const unchanged =
      this.targetSid === sessionId && this.targetEnabled === enabled && this.intervalMs === intervalMs
    this.intervalMs = intervalMs
    if (unchanged) return
    this.targetSid = sessionId
    this.targetEnabled = enabled
    this.closeStream()
    this.snapshot = sessionId !== undefined && enabled ? { ...IDLE_GIT, sessionId } : IDLE_GIT
    this.notify()
    if (sessionId !== undefined && enabled) this.openStream(sessionId)
  }

  dispose(): void {
    this.closeStream()
    this.listeners.clear()
  }

  private openStream(sessionId: string): void {
    const url = `${GIT_EVENTS_PATH}?session=${encodeURIComponent(sessionId)}&interval=${this.intervalMs}`
    this.es = this.factory(url, {
      onOpen: () => {},
      onFrame: (data) => this.ingest(sessionId, data),
      onError: () => this.markUnavailable(sessionId),
    })
  }

  private closeStream(): void {
    const es = this.es
    this.es = null
    try {
      es?.close()
    } catch {
      // 关流失败无补救意义
    }
  }

  /** 帧折算：旧流的迟到帧与等值帧都静默（uSES 引用稳定）。 */
  private ingest(sessionId: string, data: string): void {
    if (sessionId !== this.targetSid) return
    const frame = parseFrame(data)
    if (frame === null) return
    const next: GitSnapshot = {
      status: 'live',
      sessionId,
      repo: frame.repo,
      branch: frame.branch,
      files: frame.files,
      additions: frame.additions,
      deletions: frame.deletions,
    }
    if (sameSnapshot(this.snapshot, next)) return
    this.snapshot = next
    this.notify()
  }

  /** 404/断流等故障：标记 unavailable（EventSource 自带重连；恢复帧拉回 live）。 */
  private markUnavailable(sessionId: string): void {
    if (sessionId !== this.targetSid) return
    if (this.snapshot.status === 'unavailable') return
    this.snapshot = { ...this.snapshot, status: 'unavailable' }
    this.notify()
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test --experimental-strip-types test/git-status.test.mjs`
Expected: PASS（6 个测试全绿）

- [ ] **Step 5: 提交**

```bash
git add src/client/gitStatus.ts test/git-status.test.mjs
git commit -m "feat(client): git 指标 GitStatusStore（SSE 订阅快照）"
```

---

### Task 7: 渲染集成 —— DashView 字段、cellValues、VIS_FLAG、locales、OverlayRoot

**Files:**
- Modify: `src/core/stats.ts`（DashView 追加两个可选字段）
- Modify: `src/client/services.ts`（ClientServices 追加 `git`）
- Modify: `src/client/index.tsx`（resolveServices 装配 GitStatusStore）
- Modify: `src/client/locales.ts`（zh/en 各 3 键）
- Modify: `src/client/layouts.tsx`（VIS_FLAG 3 项 + cellValues 3 case）
- Modify: `src/client/fields.tsx`（VIS_FLAG 3 项）
- Modify: `src/client/OverlayRoot.tsx`（useDashboardView 订阅 git + 合并视图 + setTarget effect）
- Test: `test/layouts.test.mjs`（追加用例）

**Interfaces:**
- Consumes: Task 2 的 config 字段；Task 3 的 `formatGitChanges/formatGitSummary`；Task 6 的 `GitStatusStore/IDLE_GIT`
- Produces: 面板三个新指标格；`ClientServices.git: GitStatusStore`

- [ ] **Step 1: 写失败测试**

在 `test/layouts.test.mjs` 末尾追加（复用文件顶部既有 import；确认已 import `metricCells` 与 `CONFIG_DEFAULTS`，若缺则补 `import { CONFIG_DEFAULTS } from '../src/config.ts'` 与 `import { metricCells } from '../src/client/layouts.tsx'`）：

```js
const noopT = (key) => key

test('git 三指标格：分支/变更/组合按格式渲染', () => {
  const view = {
    ...EMPTY_VIEW,
    gitBranch: 'main',
    gitChanges: { files: 3, additions: 42, deletions: 7 },
  }
  const cells = metricCells(view, { ...CONFIG_DEFAULTS, metricOrder: ['gitBranch', 'gitChanges', 'gitStatus'] }, noopT)
  assert.deepEqual(
    cells.map((c) => [c.key, c.value]),
    [
      ['gitBranch', 'main'],
      ['gitChanges', '3 · +42 -7'],
      ['gitStatus', 'main · 3 · +42 -7'],
    ],
  )
})

test('git 三指标格：null 不可用显示占位符；隐藏开关生效', () => {
  const view = { ...EMPTY_VIEW, gitBranch: null, gitChanges: null }
  const cells = metricCells(view, { ...CONFIG_DEFAULTS, metricOrder: ['gitBranch', 'gitChanges', 'gitStatus'], gitChangesVisible: false }, noopT)
  assert.deepEqual(
    cells.map((c) => [c.key, c.value]),
    [
      ['gitBranch', '—'],
      ['gitStatus', '—'],
    ],
  )
})
```

其中 `EMPTY_VIEW` 若文件内已有等价空视图常量则复用，否则在追加用例前定义：

```js
const EMPTY_VIEW = {
  activeCount: 0, todayCount: 0, todayIn: 0, todayOut: 0,
  todayCacheRead: 0, todayCacheWrite: 0, speedIn: 0, speedOut: 0,
}
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test --experimental-strip-types test/layouts.test.mjs`
Expected: FAIL（cellValues 对 git 键返回空数组 / VIS_FLAG 缺项）

- [ ] **Step 3: 实现**

① `src/core/stats.ts` —— `DashView` 接口末尾追加：

```ts
  /** 当前会话 git 分支（宿主 SSE 推送；null/缺省 = 不可用，显示 —）。 */
  gitBranch?: string | null
  /** 当前会话工作区变更（null/缺省 = 不可用）。 */
  gitChanges?: { files: number; additions: number; deletions: number } | null
```

（`buildView` 本体不动 —— git 值由调用方并入。）

② `src/client/services.ts` —— import 追加：

```ts
import type { GitStatusStore } from './gitStatus.ts'
```

`ClientServices` 接口追加成员（放在 `t(key: string): string` 之前）：

```ts
  /** git 指标流存储：当前会话 SSE 快照（uSES 契约：引用稳定）。 */
  readonly git: GitStatusStore
```

③ `src/client/index.tsx` —— import 追加：

```ts
import { GitStatusStore } from './gitStatus.ts'
```

`resolveServices` 内（`const sessions = ...` 之后）追加：

```ts
  // git 指标流：不依赖任何 ctx 服务（URL 自建、帧校验 fail-soft），
  // 缺宿主端点时快照停在 unavailable，三格显示 —。
  const git = new GitStatusStore()
```

返回对象追加成员（`sessions,` 之后）：

```ts
    git,
```

④ `src/client/locales.ts` —— `zh` 词典指标区（`cacheWrite: '缓存写',` 之后）追加：

```ts
  gitBranch: '分支',
  gitChanges: '变更',
  gitStatus: 'git 状态',
```

`en` 词典对应区（`cacheWrite: 'Cache write',` 之后）追加：

```ts
  gitBranch: 'Branch',
  gitChanges: 'Changes',
  gitStatus: 'Git status',
```

⑤ `src/client/layouts.tsx` —— import 追加：

```ts
import { formatGitChanges, formatGitSummary } from '../core/format.ts'
```

`VIS_FLAG` 追加：

```ts
  gitBranch: 'gitBranchVisible',
  gitChanges: 'gitChangesVisible',
  gitStatus: 'gitStatusVisible',
```

`cellValues` 的 `switch` 追加（`case 'cacheWrite'` 之后）：

```ts
    case 'gitBranch': return [{ labelKey: 'gitBranch', value: view.gitBranch ?? '—' }]
    case 'gitChanges': return [{ labelKey: 'gitChanges', value: formatGitChanges(view.gitChanges) }]
    case 'gitStatus': return [{ labelKey: 'gitStatus', value: formatGitSummary(view.gitBranch, view.gitChanges) }]
```

⑥ `src/client/fields.tsx` —— `VIS_FLAG` 追加同样三项：

```ts
  gitBranch: 'gitBranchVisible',
  gitChanges: 'gitChangesVisible',
  gitStatus: 'gitStatusVisible',
```

⑦ `src/client/OverlayRoot.tsx` —— import 追加：

```ts
import { IDLE_GIT } from './gitStatus.ts'
```

`useDashboardView` 内两处：

（a）在 cfgSafe 的 `useSyncExternalStore` 之后追加 git 订阅与目标驱动：

```ts
  // git 指标流：uSES 订阅推送快照（不依赖刷新节拍）；目标（当前会话/启用态/
  // 间隔）变化经 setTarget 重建 EventSource。三项 git 指标全隐藏时不建流。
  const gitVisible = cfgSafe.gitBranchVisible || cfgSafe.gitChangesVisible || cfgSafe.gitStatusVisible
  useSyncExternalStore(
    useCallback((cb: () => void) => services.git.subscribe(cb), [services]),
    () => services.git.getSnapshot(),
    () => IDLE_GIT,
  )
  useEffect(() => {
    services.git.setTarget(list.current, cfgSafe.enabled && gitVisible, cfgSafe.refreshMs)
  }, [services, list.current, cfgSafe.enabled, gitVisible, cfgSafe.refreshMs])
```

（b）把 `const view = buildView(...)` 与 `latestViewRef.current = view` 改为合并 git 快照：

```ts
  const gitSnap = services.git.getSnapshot()
  const view: DashView = {
    ...buildView(
      visibleRows(allRows, archivedIds),
      { inPerSec: rates.inPerSec, outPerSec: Math.max(rates.outPerSec, estOutPerSec) },
      nowMs,
      descendantRunning,
      todayUsage,
    ),
    gitBranch: gitSnap.repo ? gitSnap.branch : null,
    gitChanges: gitSnap.repo
      ? { files: gitSnap.files, additions: gitSnap.additions, deletions: gitSnap.deletions }
      : null,
  }
  latestViewRef.current = view
```

- [ ] **Step 4: 跑测试确认通过并全量回归**

Run: `node scripts/build.mjs && node --test --experimental-strip-types`
Expected: 全绿（含 locales 键集守护、config、layouts、jsdom smoke）

- [ ] **Step 5: 提交**

```bash
git add src/core/stats.ts src/client/services.ts src/client/index.tsx src/client/locales.ts src/client/layouts.tsx src/client/fields.tsx src/client/OverlayRoot.tsx test/layouts.test.mjs
git commit -m "feat(client): 分支/变更/git 状态三指标渲染集成"
```

---

### Task 8: 文档、版本与验收

**Files:**
- Modify: `README.md`、`README.zh.md`（指标表、口径说明、配置表、安全注记）
- Modify: `CHANGELOG.md`（0.3.0 条目）
- Modify: `package.json`（version 0.3.0、keywords 追加）

**Interfaces:**
- Consumes: 全部前序任务

- [ ] **Step 1: README.md 更新**

① 「What it shows」表格追加三行：

```markdown
| Branch | Current git branch of the session's working directory (detached HEAD shows `HEAD`). |
| Changes | Working-tree changes vs HEAD: changed file count (untracked included) and `+added -removed` line counts from `git diff HEAD` (untracked files are not line-counted). |
| Git status | Branch and Changes combined in one cell, e.g. `main · 3 · +42 -7`; shows just the branch name when the tree is clean. |
```

② 表格下追加一段说明：

```markdown
Git metrics follow the **current session's** working directory and stream over an SSE endpoint the plugin mounts at `/mini-dashboard/events` (same `webServer.register` mechanism as the in-box client-hmr channel). The endpoint accepts session ids only — never paths — and unknown ids answer 404; when the endpoint or git is unavailable the cells show a dash. Polling follows the panel's refresh interval.
```

③ 「Configuration」表格「Visible metrics」行默认值改为 `all shown`（不变），无需改动；在表格末尾追加一行：

```markdown
| Git metrics | shown | Branch / Changes / combined Git status, each individually toggleable in Visible metrics |
```

- [ ] **Step 2: README.zh.md 同步**

对应中文表格三行与说明段（与英文语义一致，措辞按现有 zh 风格）。

- [ ] **Step 3: CHANGELOG.md 追加**

```markdown
## 0.3.0

- 新增三个 git 指标：「分支」（当前会话分支）、「变更」（工作区变更文件数与 +/− 行数，含未跟踪文件）、「git 状态」（前两者组合显示）
- 宿主半区经 `webServer.register` 挂载 `/mini-dashboard/events` SSE 端点推送 git 状态：只接受会话 id、按 cwd 复用轮询器、结果变化才推帧；git/端点不可用时显示 —
- 新指标默认可见，可在 ⚙ 显示项中单独关闭或拖拽排序
```

- [ ] **Step 4: package.json**

`version` 改为 `"0.3.0"`；`keywords` 数组追加 `"git-branch"`, `"git-status"`, `"git分支"`, `"工作区变更"`。

- [ ] **Step 5: 构建与全量测试**

Run: `node scripts/build.mjs && node scripts/check-build.mjs && node --test --experimental-strip-types`
Expected: build ok + 全部测试绿

- [ ] **Step 6: 真机验收**

```bash
dsh plugin --profile web add /home/focksor/workSpace/dsh-plugin-mini-dashboard
```

重启 `dsh web` 后逐项核对：

1. 当前面板显示当前会话分支与变更数；与本机 `git status --porcelain=v1 --branch | head -1`、`git diff HEAD --numstat | awk` 汇总一致
2. 切换到另一会话（不同目录/非 git 目录）：面板随之更新或显示 —；切回恢复
3. ⚙ 显示项出现「分支 / 变更 / git 状态」，关闭全部三项后无 SSE 连接（浏览器 Network 面板确认）
4. 修改工作区文件（产生变更）→ 数值在下一个刷新拍内更新；`git commit` 后回到干净值
5. 语言切换：三格标签即时切换为 Branch / Changes / Git status
6. 空仓库 / detached HEAD 各验一处显示形态

- [ ] **Step 7: 提交**

```bash
git add README.md README.zh.md CHANGELOG.md package.json
git commit -m "chore: 0.3.0 —— git 指标文档与版本"
```

---

## Self-Review 记录

- **规格覆盖**：SSE 端点（Task 4/5）、cwd 解析与 TTL（Task 4）、轮询器引用计数与帧差分（Task 5）、三个指标 id/默认可见/尾部追加（Task 2）、干净/变更/detached/空仓库/非仓库显示形态（Task 1/3/7）、显隐关闭零请求（Task 6 setTarget + Task 7 effect）、fail-soft 全链路（各任务）、文档版本（Task 8）—— 无缺口。
- **占位符扫描**：无 TBD/TODO；所有代码步骤给出完整代码。
- **类型一致性**：`GitStatusView`（Task 1）→ `frameOf/readGitStatus`（Task 4）→ `GitEventFrame`（Task 4，客户端 Task 6 仅做形状校验不 import 宿主运行时）；`GitStatusStore/IDLE_GIT`（Task 6）→ `ClientServices.git`（Task 7）；`formatGitChanges/formatGitSummary`（Task 3）→ `cellValues`（Task 7）；VIS_FLAG 两处同步修改（Task 7 ⑤⑥）。
