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
