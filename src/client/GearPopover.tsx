import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ClientServices } from './services.ts'
import { pickPopoverX } from '../core/position.ts'
import { ConfigForm } from './configForm.tsx'

export interface GearPopoverProps {
  services: ClientServices
  onClose: () => void
}

/**
 * 悬浮窗侧边的配置面板：默认写在悬浮窗左侧展开，不遮挡本体调整效果。
 * 表单本体与「设置」页共享 ConfigForm（以设置页字段结构为准）；此组件只负责
 * 弹层外壳 —— 遮罩关闭与视口定位。悬浮窗贴近视口左缘时左侧放不下整个面板，
 * 挂载后在绘制前测量实际宽度，通过 pickPopoverX 决定翻到右侧或夹回视口
 * （见 position.ts），用 translateX 平移到位（offsetLeft/offsetWidth 不含
 * transform，重复测量不会叠加偏移）。
 */
export function GearPopover({ services, onClose }: GearPopoverProps): React.ReactElement {
  const popRef = useRef<HTMLDivElement | null>(null)
  /** 面板基线位置（旧 left 展开样式）到目标落点的横向平移量；0/未知时不写。 */
  const [shiftX, setShiftX] = useState<number | null>(null)
  const placeIfOffscreen = useCallback((): void => {
    const el = popRef.current
    if (el === null) return
    const parent = el.parentElement
    if (parent === null) return
    const vw = window.innerWidth
    // offsetWidth/layout box：jsdom 等无布局环境测得 0 时保持原状不修正
    const w = el.offsetWidth
    if (!(w > 0) || !(vw > 0)) return
    const pr = parent.getBoundingClientRect()
    // 绝对定位的偏移量以父元素 padding box 为参照；border 左宽即两坐标系差
    let borderLeft = 0
    try {
      borderLeft = Number.parseFloat(window.getComputedStyle(parent).borderLeftWidth) || 0
    } catch {
      borderLeft = 0
    }
    // 弹层当前未平移时的视口左缘 = padding box 原点 + CSS 偏移（不含 transform）
    const baseLeft = pr.left + borderLeft + el.offsetLeft
    const target = pickPopoverX(vw, pr.left, pr.right, w)
    const dx = Math.round(target.x - baseLeft)
    if (!Number.isFinite(dx)) return
    setShiftX((prev) => (prev !== null && prev === dx ? prev : dx))
  }, [])
  useLayoutEffect(() => {
    placeIfOffscreen()
  }, [placeIfOffscreen])
  useEffect(() => {
    window.addEventListener('resize', placeIfOffscreen)
    return () => window.removeEventListener('resize', placeIfOffscreen)
  }, [placeIfOffscreen])

  return (
    <>
      <div
        style={{ position: 'fixed', inset: 0, zIndex: 51 }}
        onClick={onClose}
        data-testid="dsh-mdb-backdrop"
      />
      <div
        ref={popRef}
        className="dsh-mdb-popover"
        style={{
          position: 'absolute',
          right: 'calc(100% + 14px)',
          top: -6,
          zIndex: 60,
          ...(shiftX !== null && shiftX !== 0 ? { transform: `translateX(${shiftX}px)` } : {}),
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          width: 'fit-content',
          minWidth: 290,
          maxWidth: 'min(64vw, 460px)',
          maxHeight: `min(70vh, 520px)`,
          overflowY: 'auto',
          padding: 10,
          borderRadius: 10,
          border: '1px solid color-mix(in srgb, CanvasText 18%, transparent)',
          background: 'color-mix(in srgb, CanvasText 5%, Canvas)',
          color: 'CanvasText',
          boxShadow: '0 10px 28px rgba(0,0,0,0.3)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <ConfigForm services={services} />
      </div>
    </>
  )
}
