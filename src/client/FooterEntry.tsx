import React from 'react'
import { useDashboardView } from './OverlayRoot.tsx'
import { RailLayout } from './layouts.tsx'
import type { ClientServices } from './services.ts'

export interface FooterEntryProps {
  wide: boolean
  services: ClientServices
}

/**
 * sidebar.footer.action 占位（折叠态专用）：
 * 展开态渲染 null——仪表盘本体已是 shell.overlay 悬浮窗，侧边栏不留任何常驻元素；
 * 折叠态且开启 collapsedEnabled 时显示单列迷你视图。
 */
export function FooterEntry({ wide, services }: FooterEntryProps): React.ReactElement | null {
  if (wide) return null
  return <RailBranch services={services} />
}

function RailBranch({ services }: { services: ClientServices }): React.ReactElement | null {
  const { view, cfgSafe } = useDashboardView(services)
  if (!cfgSafe.enabled || !cfgSafe.collapsedEnabled) return null
  return (
    <div
      className="dsh-mdb-rail-wrap"
      style={{ display: 'flex', justifyContent: 'center', color: 'inherit', fontSize: 9, minWidth: 36, padding: '4px 2px' }}
    >
      <RailLayout view={view} cfg={cfgSafe} t={services.t} />
    </div>
  )
}
