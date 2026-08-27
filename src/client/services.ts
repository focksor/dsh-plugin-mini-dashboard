import type { MiniDashboardConfig } from '../config.ts'
import type { RowLike, StreamPartialFace } from '../core/stats.ts'

/** 会话列表快照的最小读取面（真实来源：ctx.get('sessions').list）。 */
export interface SessionListStateFace {
  ids: readonly string[]
  byId: Record<string, RowLike>
  current?: string
}

export interface SessionsListObservable {
  getSnapshot(): SessionListStateFace
  subscribe(fn: () => void): () => void
}

/** ctx.get('sessions') 的最小使用面。 */
export interface SessionsFace {
  list: SessionsListObservable
}

/** settingsScope.bind 返回的命名空间 scope 的最小使用面。 */
export interface ConfigScopeFace {
  getSnapshot(): { status: string; value?: Partial<MiniDashboardConfig> }
  subscribe(fn: () => void): () => void
  set(field: string, value: unknown): Promise<void>
}

/** Panel 及浮层消费的全部服务；由客户端入口从 ctx 装配。 */
export interface ClientServices {
  sessions: SessionsFace | undefined
  /** 最近一次写配置失败的摘要；null 表示没有失败。供浮层显性展示。 */
  readonly writeErrorBox: { current: string | null }
  /** 订阅写失败事件（与配置值无关，保证失败时也能触发重渲染）。 */
  subscribeWriteErrors(cb: () => void): () => void
  /** 解析后的完整配置；两次变更间返回同一对象引用（可作 React 快照）。 */
  getConfig(): MiniDashboardConfig
  /** 订阅配置变更。 */
  subscribeConfig(cb: () => void): () => void
  /** 写一个扁平字段到 settings 命名空间；不可写时静默忽略。 */
  setConfig(field: string, value: unknown): void
  /** settings 命名空间是否可写（决定浮层控件可用性）。 */
  configWritable: boolean
  t(key: string): string
  /** cordis timer 包装：返回 disposer。 */
  interval(fn: () => void, ms: number): () => void
  /**
   * 读一个会话的实时流 partial（宿主 SessionFace.chat.legacy.partial 的投影）。
   * 会话未打开 / 服务缺失 / 未绑定返回 null；请求内 usage 到达前，这是
   * output 增长的唯一客户端可见信号。
   */
  getLivePartial(sessionId: string | undefined): StreamPartialFace | null
  /** 订阅该会话实时流变化（chunk 到达即触发）；服务缺失时为 noop。 */
  subscribeLive(sessionId: string | undefined, cb: () => void): () => void
}
