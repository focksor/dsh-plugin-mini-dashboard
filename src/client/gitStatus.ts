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
