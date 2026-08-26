import { installSettingsSection } from '@deepseek-ai/dsh-settings'
import { Config, NS } from './config.ts'

export const name = 'dsh-mini-dashboard'

/**
 * 宿主半区唯一职责：注册 `mini-dashboard` settings 命名空间。
 * 这让配置出现在内置「设置」对话框、持久化到 ~/.dsh/settings.yaml 并热生效；
 * 浏览器半区通过 settingsScope bind 读写同一份配置。插件自身不消费宿主侧配置值。
 * 组合里没有 settings 服务时静默跳过（客户端随后走 schema 默认值）。
 */
export function apply(ctx: unknown): void {
  const c = ctx as { inject?: unknown }
  if (typeof c?.inject !== 'function') return
  installSettingsSection(c as never, NS as never, Config, {}, {
    setSource: () => {},
    onChange: () => {},
  })
}
