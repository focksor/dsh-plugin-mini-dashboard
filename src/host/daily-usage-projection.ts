/**
 * dailyUsage 投影单元的宿主注册面：zod 状态/视图边界 + 注册定义。
 *
 * 注册走 ctx.inject(['sessionProjections'], …)（src/index.ts）：组合里有投影
 * seam 才注册，回调随服务可用而运行、随插件卸载（fiber 释放）移除 key；
 * 无 seam 的组合不受影响，客户端回退 legacy 口径。
 *
 * 折算本体在 src/core/daily-usage.ts（纯函数）；本文件只提供边界的 zod 形状。
 * 注册表运行时对 stateSchema/viewSchema 只调用 .parse（无 instanceof），
 * 因此这里的 zod 由插件包自带并打进宿主产物，与宿主的 zod 实例无关。
 */

import { z } from 'zod'
import {
  foldDailyUsage,
  type DailyUsageState,
  type DailyUsageView,
  type UsageEventFace,
} from '../core/daily-usage.ts'

/** 注册表对本单元定义的最小结构面（运行时只消费这些成员）。 */
export interface ProjectionRegistryFace {
  register(definition: DailyUsageProjectionDefinition): unknown
}

/** 本单元的定义形状（与宿主 ProjectionDefinition 的运行时成员一一对应）。 */
export interface DailyUsageProjectionDefinition {
  key: 'dailyUsage'
  stateVersion: number
  stateSchema: z.ZodType<DailyUsageState>
  init(): DailyUsageState
  apply(state: DailyUsageState, event: UsageEventFace): DailyUsageState
  wire: {
    viewSchema: z.ZodType<DailyUsageView>
    view(state: DailyUsageState): DailyUsageView
  }
}

const bucketsSchema = z
  .object({
    uncachedInputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    cacheReadTokens: z.number().int().nonnegative(),
    cacheWriteTokens: z.number().int().nonnegative(),
  })
  .strict()

const dailyUsageStateSchema = z
  .object({
    slots: z.record(z.string(), bucketsSchema),
    last: z
      .object({
        turn: z.number().int().nonnegative(),
        step: z.number().int().nonnegative(),
        slot: z.number().int().nonnegative(),
        buckets: bucketsSchema,
      })
      .nullable(),
  })
  .strict()

const dailyUsageViewSchema = z
  .object({
    slots: z.record(z.string(), bucketsSchema),
  })
  .strict()

/** 注册即生效的投影单元：提供方实报用量 × 30 分钟槽位（客户端按本地日求和）。 */
export const dailyUsageProjectionDefinition: DailyUsageProjectionDefinition = {
  key: 'dailyUsage',
  stateVersion: 1,
  stateSchema: dailyUsageStateSchema,
  init: () => ({ slots: {}, last: null }),
  apply: foldDailyUsage,
  wire: {
    viewSchema: dailyUsageViewSchema,
    view: (state) => ({ slots: state.slots }),
  },
}
