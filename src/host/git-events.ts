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
  // 参数属性（constructor(private readonly run)）为 strip-only 模式不支持的
  // 语法，改为显式字段声明（与 SpeedWindow 同款）。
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
 * 返回整体处置器（路由注销 + 活连接逐个 end + 轮询器全停，幂等可重入）；
 * 调用方应经 ctx.effect 归属插件 fiber。
 */
export function mountGitEvents(deps: GitEventsDeps): () => void {
  const run = deps.runner ?? execGit
  const resolveCwd = createCwdResolver(deps.sessions, deps.persistence, deps.now ?? Date.now)
  const pollers = new GitPollers(run)
  // 活连接登记：处置器逐连接 end() 收尾，心跳/退订仍归既有 close 清理路径（closed 幂等）。
  const live = new Set<ResLike>()
  let disposed = false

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
          // 处置后才解析完成的滞后请求：不再建立 SSE，直接收尾（防卸载后残留心跳/订阅）。
          if (disposed) {
            try {
              resLike.end()
            } catch {
              // 响应已不可写：忽略
            }
            return
          }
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
          live.add(resLike)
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
            live.delete(resLike)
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
    if (disposed) return
    disposed = true
    disposeRoute()
    // 插件卸载即逐连接 end()——socket 关闭触发既有 close 清理（心跳/退订）。
    for (const res of Array.from(live)) {
      try {
        res.end()
      } catch {
        // 单连接收尾失败不阻断其余；close 侧仍有兜底
      }
    }
    live.clear()
    pollers.disposeAll()
  }
}
