import { installSettingsSection } from '@deepseek-ai/dsh-settings'
import { Config, NS } from './config.ts'
import { dailyUsageProjectionDefinition, type ProjectionRegistryFace } from './host/daily-usage-projection.ts'
import {
  backfillDailyUsageProjection,
  type BackfillCacheFace,
  type BackfillLoggerFace,
  type BackfillPersistenceFace,
  type BackfillSessionsFace,
} from './host/daily-usage-backfill.ts'

export const name = 'dsh-plugin-mini-dashboard'

/**
 * 宿主半区职责：
 * 1. 注册 `mini-dashboard` settings 命名空间 —— 配置出现在内置「设置」对话框、
 *    持久化到 ~/.dsh/settings.yaml 并热生效；浏览器半区通过 settingsScope bind
 *    读写同一份配置。插件自身不消费宿主侧配置值。
 * 2. 注册 `dailyUsage` 会话投影单元 —— 提供方实报用量按 30 分钟槽位折算，
 *    客户端据此把「今日」从「今天活跃会话的全生命周期总量」修正为真正的当日
 *    用量（组合里有 sessionProjections 才注册；注册随插件 fiber 释放而移除）。
 * 3. 冷会话缓存回填 —— 投影缓存只存「注册后被驱动过」的会话的行，插件安装 /
 *    宿主重启前转冷的会话在 session.list 的零 I/O 路径上没有 dailyUsage，今日
 *    口径会静默少算。注册成功后沿宿主 cold-read 阶梯（coldSnapshot）把保留窗
 *    内冷会话的折算补到日志末端并写回缓存；缺缓存服务的组合静默跳过。
 *
 * 组合里没有 settings 服务时 settings 半区静默等待（inject 语义），没有
 * sessionProjections 时投影半区保持挂起，互不影响。
 */
export function apply(ctx: unknown): void {
  const c = ctx as { inject?: unknown }
  if (typeof c?.inject !== 'function') return
  const inject = c.inject as (deps: string[], callback: (inner: unknown) => void) => void
  installSettingsSection(c as never, NS as never, Config, {}, {
    setSource: () => {},
    onChange: () => {},
  })
  // 投影注册是 fiber effect：插件卸载（fiber dispose）即移除 dailyUsage key，
  // 客户端随后读不到该投影 → 自动回退 legacy 口径（updatedAt 过滤 × 全量桶）。
  inject(['sessionProjections'], (inner) => {
    const registry = inner as { sessionProjections?: ProjectionRegistryFace }
    registry.sessionProjections?.register(dailyUsageProjectionDefinition)
    scheduleDailyUsageBackfill(inner)
  })
}

/**
 * 冷会话回填接线：必须在本单元注册成功之后声明（嵌套 inject 的回调只折算
 * 当时已注册的单元，先注册保证 dailyUsage 行一定被折算）；缓存/持久化/会话
 * 运行时任一缺失的组合不回填，保持静默。回填异步执行、整体 fail-soft，
 * 不阻塞插件加载。
 */
function scheduleDailyUsageBackfill(inner: unknown): void {
  const scope = inner as {
    inject?: (deps: string[], callback: (svc: Record<string, unknown>) => void) => void
  }
  if (typeof scope?.inject !== 'function') return
  scope.inject(['sessionProjectionCache', 'sessionPersistence', 'sessions'], (svc) => {
    const cache = svc.sessionProjectionCache as BackfillCacheFace | undefined
    const persistence = svc.sessionPersistence as BackfillPersistenceFace | undefined
    const sessions = svc.sessions as BackfillSessionsFace | undefined
    if (
      cache === undefined ||
      typeof cache.cachedSnapshot !== 'function' ||
      typeof cache.coldSnapshot !== 'function' ||
      persistence === undefined ||
      typeof persistence.list !== 'function' ||
      sessions === undefined ||
      typeof sessions.get !== 'function'
    ) {
      return
    }
    // ctx.logger 属 inject 守卫面：未声明依赖时读取会抛，故 try/catch 降级为无日志。
    let logger: BackfillLoggerFace | undefined
    try {
      const candidate = (svc as { logger?: unknown }).logger as BackfillLoggerFace | undefined
      if (candidate !== undefined && typeof candidate.warn === 'function') logger = candidate
    } catch {
      logger = undefined
    }
    void backfillDailyUsageProjection({ cache, persistence, sessions, logger }).catch((error: unknown) => {
      logger?.warn?.(`mini-dashboard: dailyUsage backfill aborted: ${String(error)}`)
    })
  })
}
