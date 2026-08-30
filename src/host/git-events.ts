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
