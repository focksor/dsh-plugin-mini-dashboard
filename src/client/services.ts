import type { MiniDashboardConfig } from '../config.ts'
import type { RowLike, StreamPartialFace } from '../core/stats.ts'
import type { GitStatusStore } from './gitStatus.ts'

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
  /**
   * 全量列表重拉（宿主 sessions.refresh，单飞行）。冷会话 dailyUsage 缓存行
   * 回填是异步的：首拉列表时未回填的行仍缺该投影，客户端据此以有限节奏触发
   * 重拉把写回的行收进快照。服务缺失/无此方法时静默跳过。
   */
  refresh?: () => unknown
}

/** workspaces.list 快照的最小读取面（真实来源：ctx.get('workspaces').list，
 *  宿主 WorkspaceRuntime 投影）。归档集合来自 workspace registry；缺失/空都按
 *  「无归档」处理。web UI 侧边栏用同一集合隐藏会话行（sessionVisible）。 */
export interface WorkspacesListStateFace {
  archivedSessionIds?: readonly string[]
}

export interface WorkspacesListObservable {
  getSnapshot(): WorkspacesListStateFace
  subscribe(fn: () => void): () => void
}

export interface WorkspacesFace {
  list: WorkspacesListObservable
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
  /** 归档集合来源（活跃/今日/token 与侧边栏可见口径对齐的关键）；缺失时按无归档统计。 */
  workspaces: WorkspacesFace | undefined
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
  /** git 指标流存储：当前会话 SSE 快照（uSES 契约：引用稳定）。 */
  readonly git: GitStatusStore
  t(key: string): string
  /** 订阅宿主 locale 快照变化（语言切换/词表注册时触发）；无宿主 locale 服务时为 noop。 */
  subscribeLocale(cb: () => void): () => void
  /** locale 快照修订号：语言切换即递增，两次切换间恒定（可作 uSES 值）。 */
  getLocaleRevision(): number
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
