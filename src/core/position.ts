/**
 * 悬浮窗几何纯函数：跨窗口的悬浮窗位置以绝对像素持久化在全局 settings
 * （~/.dsh/settings.yaml），而每个 dsh web 窗口的视口尺寸各不相同。
 * 大窗口拖到右下的坐标，恢复到更小的窗口会整窗落在视口外 —— 用户看到
 * 「多个 dsh web 只有一个显示悬浮窗」。这里把「恢复/吸收/窗口变化」时的
 * 坐标统一夹回当前视口内，保证任何窗口都至少能看到完整面板。
 */

/** 视觉安全边距（与拖拽吸附的最小贴边距离一致）。 */
export const FLOAT_VIEWPORT_MARGIN = 8

/** 配置弹层与悬浮窗本体的展开间距（与 GearPopover 的 right/left 偏移一致）。 */
export const POPOVER_GAP = 14

/** 拉伸路径既有语义：宽度下限 200、高度下限 120；上限随当前视口收放。 */
const WIDTH_MIN = 200
const HEIGHT_MIN = 120

function clampLoHi(n: number, lo: number, hi: number): number {
  return Math.min(Math.max(n, lo), hi)
}

export interface FloatPosLike {
  x: number
  y: number
}

export interface FloatSizeLike {
  /** 面板宽（px）。 */
  w: number
  /** 面板高；null 表示随内容自适应（按 fallbackH 参与夹取估算）。 */
  h: number | null
  /** 自适应高度的估算值（default 160）。 */
  fallbackH?: number
}

export interface ViewportLike {
  w: number
  h: number
}

/** 把恢复的左上坐标夹进当前视口；面板比视口还大时贴住左上角边距处。 */
export function clampPosToViewport(
  pos: FloatPosLike,
  size: FloatSizeLike,
  viewport: ViewportLike,
): FloatPosLike {
  const m = FLOAT_VIEWPORT_MARGIN
  const h = size.h ?? Math.max(size.fallbackH ?? 0, HEIGHT_MIN)
  const maxX = Math.max(viewport.w - size.w - m, m)
  const maxY = Math.max(viewport.h - h - m, m)
  return {
    x: clampLoHi(pos.x, m, maxX),
    y: clampLoHi(pos.y, m, maxY),
  }
}

/**
 * 把持久化的尺寸收进当前视口（数值规则与拉伸路径完全一致：
 * w ∈ [200, max(vw-40,240)]，h ∈ [120, max(vh-40,160)]）。
 */
export function clampFloatSize(
  size: { w: number; h: number | null },
  viewport: ViewportLike,
): { w: number; h: number | null } {
  const w = clampLoHi(Math.round(size.w), WIDTH_MIN, Math.max(viewport.w - 40, 240))
  const h = size.h === null || size.h < HEIGHT_MIN
    ? null
    : clampLoHi(Math.round(size.h), HEIGHT_MIN, Math.max(viewport.h - 40, 160))
  return { w, h }
}

/** 配置弹层相对悬浮窗的展开侧；overlap 表示两侧都放不下、允许覆盖本体夹回视口。 */
export type PopoverSide = 'left' | 'right' | 'overlap'

/**
 * 配置弹层的横向落点（视口坐标系）：设计约定默认从悬浮窗左侧展开（不遮挡
 * 本体调整效果）。左侧放不下整个弹层时翻到右侧 —— 否则贴近视口左缘（拖拽
 * 下限 x=4 / 吸附 x=8）时面板整体落在视口外，用户完全看不到配置页。
 * 两侧都放不下（悬浮窗拉得极宽）时取剩余空间更大的一侧并把弹层夹回视口，
 * 允许覆盖本体：宁可遮挡也比整窗不可见好。返回弹层左缘的目标 x 与归类。
 */
export function pickPopoverX(
  viewportW: number,
  floatLeft: number,
  floatRight: number,
  panelW: number,
): { x: number; side: PopoverSide } {
  const m = FLOAT_VIEWPORT_MARGIN
  const gap = POPOVER_GAP
  // 与 clampPosToViewport 相同的反转保护：面板比视口还宽时贴住左边距处
  const maxX = Math.max(viewportW - panelW - m, m)
  const clampX = (x: number): number => clampLoHi(x, m, maxX)

  const idealLeftX = floatLeft - gap - panelW
  if (idealLeftX >= m) return { x: idealLeftX, side: 'left' }

  const idealRightX = floatRight + gap
  if (idealRightX + panelW <= viewportW - m) return { x: idealRightX, side: 'right' }

  const freeLeft = floatLeft - m
  const freeRight = viewportW - m - floatRight
  const preferRight = freeRight > freeLeft
  return {
    x: clampX(preferRight ? idealRightX : idealLeftX),
    side: 'overlap',
  }
}
