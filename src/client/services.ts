import type { MiniDashboardConfig } from '../config.ts'

/** 会话列表快照的最小读取面（真实来源：ctx.get('sessions').list）。 */
export interface SessionsListFace {
  getSnapshot(): {
    ids: readonly string[]
    byId: Record<string, Record<string, unknown>>
    current?: string
  }
  subscribe(fn: () => void): () => void
}

/** settingsScope.bind 返回的命名空间 scope 的最小使用面。 */
export interface ConfigScopeFace {
  getSnapshot(): { status: string; value?: Partial<MiniDashboardConfig> }
  subscribe(fn: () => void): () => void
  set(field: string, value: unknown): Promise<void>
}

/** Panel 及浮层消费的全部服务；由客户端入口从 ctx 装配。 */
export interface ClientServices {
  sessions: SessionsListFace | undefined
  /** 解析后的完整配置：scope 就绪时合并用户值，否则 schema 默认值。 */
  getConfig(): MiniDashboardConfig
  /** 写一个扁平字段到 settings 命名空间；不可写时静默忽略。 */
  setConfig(field: string, value: unknown): void
  /** settings 命名空间是否可写（决定浮层控件可用性）。 */
  configWritable: boolean
  t(key: string): string
  /** cordis timer 包装：返回 disposer。 */
  interval(fn: () => void, ms: number): () => void
}
