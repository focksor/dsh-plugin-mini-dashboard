/**
 * dailyUsage 冷会话缓存回填（宿主半区）。
 *
 * 问题：投影单元只在「会话被驱动过」（attach + 事件流 → turn/end / 节流 / detach
 * 检查点写入）之后才会在持久化投影缓存（sessionProjectionCache）里留下本单元的
 * 行。插件安装或宿主重启之前就已转冷的会话，其缓存记录里没有 dailyUsage 行，而
 * session.list 对冷会话是零日志读取路径（listProjectionsFor → cachedSnapshot →
 * viewCheckpoint，只服务缓存里已存在的可用行）——这些行到达客户端时没有
 * dailyUsage，今日口径对它们计 0，token 总量静默少算。
 *
 * 修复：插件注册投影单元后，沿宿主既定的 cold-read 阶梯
 * （sessionProjectionCache.coldSnapshot：缓存行 + persistence readFrom 尾读 +
 * registry restore + fail-soft 写回）把保留窗内每个未 attach 的持久化会话的
 * dailyUsage 折算到日志末端并写回缓存。写回是逐会话即时的，客户端一次
 * sessions.list 全量重拉即可看到。之后的日常运行由既有检查点路径保持新鲜，
 * 回填只在每次插件加载时执行一次。
 *
 * 选取规则（decideDailyUsageBackfill，纯函数）：
 * - 已 attach 的会话跳过：活跃 cell 由注册表惰性全量折算，列表走实时快照；
 * - 最后活动（max(createdAt, sessionListMetadata.lastPromptAt)）早于槽位保留窗
 *   （USAGE_RETENTION_MS）的会话跳过：其槽位早已被剪枝，不可能贡献「今日」，
 *   保留窗与会话日志的物理大小共同约束回填的读取量；
 * - 其余一律 coldSnapshot：行缺失（版本升级 / 未注册期写入）与行落后（宿主崩溃
 *   截断尾部检查点）都由尾读 + restore 收敛到日志末端，无需区分两种陈旧形态。
 *
 * 全程 fail-soft：单会话失败计数并告警后继续；服务缺失的组合（无
 * sessionProjectionCache / sessionPersistence）由接线方（src/index.ts）静默不回填。
 */

import { USAGE_RETENTION_MS } from '../core/daily-usage.ts'

/** persistence.list 返回的会话头最小读取面（identity 检查所需字段）。 */
export interface BackfillSessionMeta {
  id: string
  createdAt?: unknown
  cwd?: unknown
}

/** sessionProjectionCache 的最小使用面（cachedSnapshot 零 I/O 读 + coldSnapshot 阶梯）。 */
export interface BackfillCacheFace {
  cachedSnapshot(meta: BackfillSessionMeta): { values: Record<string, unknown> } | undefined
  coldSnapshot(id: string, signal?: AbortSignal): Promise<unknown>
}

/** sessionPersistence 的最小使用面。 */
export interface BackfillPersistenceFace {
  list(signal?: AbortSignal): Promise<BackfillSessionMeta[]>
}

/** 宿主 sessions 运行时的最小使用面：get(id) 非 undefined 即已 attach。 */
export interface BackfillSessionsFace {
  get(id: string): unknown
}

export interface BackfillLoggerFace {
  warn(message: string): void
}

export interface BackfillDeps {
  cache: BackfillCacheFace
  persistence: BackfillPersistenceFace
  sessions: BackfillSessionsFace
  logger?: BackfillLoggerFace
  now?: () => number
}

export interface BackfillOptions {
  /** 并发 coldSnapshot 数（默认 2）。 */
  concurrency?: number
  signal?: AbortSignal
}

export interface BackfillSummary {
  scanned: number
  healed: number
  skipped: number
  failed: number
}

export type BackfillDecision =
  | { action: 'skip'; reason: 'attached' | 'outside-retention' }
  | { action: 'heal' }

/** sessionListMetadata 投影视图的最小读取面。 */
interface ListMetadataFace {
  lastPromptAt?: unknown
}

/**
 * 单会话回填决策。snapshot 为 cachedSnapshot 的结果（可能 undefined：无记录或
 * 全行不可用）；lastPromptAt 缺失/非法时以 createdAt 兜底判定新旧。
 */
export function decideDailyUsageBackfill(
  meta: BackfillSessionMeta,
  snapshot: { values: Record<string, unknown> } | undefined,
  attached: boolean,
  retentionCutoffMs: number,
): BackfillDecision {
  if (attached) return { action: 'skip', reason: 'attached' }
  const metaRow = snapshot?.values?.sessionListMetadata as ListMetadataFace | undefined
  const lastPrompt =
    typeof metaRow?.lastPromptAt === 'number' && Number.isFinite(metaRow.lastPromptAt)
      ? metaRow.lastPromptAt
      : 0
  const createdAt =
    typeof meta.createdAt === 'number' && Number.isFinite(meta.createdAt) ? meta.createdAt : 0
  if (Math.max(createdAt, lastPrompt) < retentionCutoffMs) {
    return { action: 'skip', reason: 'outside-retention' }
  }
  return { action: 'heal' }
}

/**
 * 回填整个持久化集合：逐会话决策，need-heal 的走 coldSnapshot 阶梯。
 * persistence.list 失败时整题拒绝（接线方捕获告警）；单会话失败只计数不中断。
 */
export async function backfillDailyUsageProjection(
  deps: BackfillDeps,
  options: BackfillOptions = {},
): Promise<BackfillSummary> {
  const now = deps.now ?? Date.now
  const cutoff = now() - USAGE_RETENTION_MS
  const summary: BackfillSummary = { scanned: 0, healed: 0, skipped: 0, failed: 0 }
  const metas = await deps.persistence.list(options.signal)
  const concurrency = Math.max(1, options.concurrency ?? 2)
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < metas.length) {
      if (options.signal?.aborted) return
      const meta = metas[cursor++]
      summary.scanned++
      try {
        let snapshot: { values: Record<string, unknown> } | undefined
        try {
          snapshot = deps.cache.cachedSnapshot(meta)
        } catch {
          snapshot = undefined
        }
        const attached = deps.sessions.get(meta.id) !== undefined
        const decision = decideDailyUsageBackfill(meta, snapshot, attached, cutoff)
        if (decision.action === 'skip') {
          summary.skipped++
          continue
        }
        await deps.cache.coldSnapshot(meta.id, options.signal)
        summary.healed++
      } catch (error) {
        summary.failed++
        deps.logger?.warn?.(
          `mini-dashboard: dailyUsage backfill cold read for "${meta.id}" failed (cache stays stale): ${String(error)}`,
        )
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, metas.length) }, () => worker()))
  return summary
}
