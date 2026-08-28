import { installSettingsSection } from '@deepseek-ai/dsh-settings'
import { Config, NS } from './config.ts'
import { dailyUsageProjectionDefinition, type ProjectionRegistryFace } from './host/daily-usage-projection.ts'

export const name = 'dsh-plugin-mini-dashboard'

/**
 * 宿主半区职责：
 * 1. 注册 `mini-dashboard` settings 命名空间 —— 配置出现在内置「设置」对话框、
 *    持久化到 ~/.dsh/settings.yaml 并热生效；浏览器半区通过 settingsScope bind
 *    读写同一份配置。插件自身不消费宿主侧配置值。
 * 2. 注册 `dailyUsage` 会话投影单元 —— 提供方实报用量按 30 分钟槽位折算，
 *    客户端据此把「今日」从「今天活跃会话的全生命周期总量」修正为真正的当日
 *    用量（组合里有 sessionProjections 才注册；注册随插件 fiber 释放而移除）。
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
  })
}
