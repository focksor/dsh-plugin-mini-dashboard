import React from 'react'
import type { ClientServices } from './services.ts'
import { ConfigForm } from './configForm.tsx'

export interface SettingsPageProps {
  services: ClientServices
}

/** 内置「设置」对话框中的 mini dashboard 页面；与浮层写同一命名空间。 */
export function SettingsPage({ services }: SettingsPageProps): React.ReactElement {
  // 表单本体与悬浮窗 ⚙ 弹层共享 ConfigForm（含配置/写失败订阅），此处只负责
  // 设置页内容列的宽度契约：充满宿主 .options 列、无 maxWidth 截短。
  return (
    <div className="dsh-mdb-settings" style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
      <ConfigForm services={services} />
    </div>
  )
}
