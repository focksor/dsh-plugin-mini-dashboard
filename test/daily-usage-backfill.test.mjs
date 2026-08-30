import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  decideDailyUsageBackfill,
  backfillDailyUsageProjection,
} from '../src/host/daily-usage-backfill.ts'
import { USAGE_RETENTION_MS } from '../src/core/daily-usage.ts'

const NOW = new Date(2026, 7, 26, 15, 0, 0).getTime()
const CUTOFF = NOW - USAGE_RETENTION_MS

const meta = (id, createdAt = NOW - 3600_000) => ({ id, createdAt })

// ===== decideDailyUsageBackfill：选取规则 =====

test('决策：已 attach 跳过（活跃 cell 由注册表全量折算，无需回填）', () => {
  const d = decideDailyUsageBackfill(meta('s1'), undefined, true, CUTOFF)
  assert.deepEqual(d, { action: 'skip', reason: 'attached' })
})

test('决策：保留窗外（createdAt 与 lastPromptAt 均过旧）跳过', () => {
  const old = meta('s2', NOW - USAGE_RETENTION_MS - 1000)
  assert.deepEqual(decideDailyUsageBackfill(old, undefined, false, CUTOFF), {
    action: 'skip',
    reason: 'outside-retention',
  })
  // createdAt 很老但今天仍有提示：lastPromptAt 兜住 → 回填
  const revived = { ...old, }
  const snap = { values: { sessionListMetadata: { lastPromptAt: NOW - 60_000 } } }
  assert.deepEqual(decideDailyUsageBackfill(revived, snap, false, CUTOFF), { action: 'heal' })
})

test('决策：lastPromptAt 缺失/非法时按 createdAt 判定', () => {
  const recent = meta('s3', NOW - 60_000)
  assert.deepEqual(decideDailyUsageBackfill(recent, undefined, false, CUTOFF), { action: 'heal' })
  const bad = { values: { sessionListMetadata: { lastPromptAt: 'yesterday' } } }
  assert.deepEqual(decideDailyUsageBackfill(recent, bad, false, CUTOFF), { action: 'heal' })
  const oldMeta = meta('s4', NOW - USAGE_RETENTION_MS - 1)
  assert.deepEqual(decideDailyUsageBackfill(oldMeta, bad, false, CUTOFF), {
    action: 'skip',
    reason: 'outside-retention',
  })
})

test('决策：保留窗内的一律回填（行缺失与行落后两种陈旧形态都由 coldSnapshot 收敛）', () => {
  const m = meta('s5')
  // 无缓存记录
  assert.deepEqual(decideDailyUsageBackfill(m, undefined, false, CUTOFF), { action: 'heal' })
  // 已有 dailyUsage 行但可能落后（崩溃截断）：仍回填刷新到日志末端
  const snap = { values: { dailyUsage: { slots: {} }, sessionListMetadata: { lastPromptAt: NOW } } }
  assert.deepEqual(decideDailyUsageBackfill(m, snap, false, CUTOFF), { action: 'heal' })
})

// ===== backfillDailyUsageProjection：runner =====

function makeDeps(overrides = {}) {
  const metas = []
  const snapshots = new Map() // id -> snapshot | undefined
  const attached = new Set()
  const coldCalls = []
  let coldBehavior = () => {}
  const warns = []
  let inflight = 0
  let maxInflight = 0
  const deps = {
    cache: {
      cachedSnapshot: (m) => snapshots.get(m.id),
      coldSnapshot: async (id) => {
        coldCalls.push(id)
        inflight++
        maxInflight = Math.max(maxInflight, inflight)
        try {
          await new Promise((resolve) => setTimeout(resolve, 5))
          coldBehavior(id)
        } finally {
          inflight--
        }
      },
    },
    persistence: { list: async () => metas },
    sessions: { get: (id) => (attached.has(id) ? { id } : undefined) },
    logger: { warn: (msg) => warns.push(msg) },
    now: () => NOW,
    ...overrides,
  }
  return {
    deps,
    metas,
    snapshots,
    attached,
    coldCalls,
    warns,
    maxInflight: () => maxInflight,
    setColdBehavior: (fn) => { coldBehavior = fn },
  }
}

test('runner：保留窗内的冷会话逐个回填并计数', async () => {
  const t = makeDeps()
  t.metas.push(meta('a'), meta('old', CUTOFF - 1), meta('b'))
  t.attached.add('b')
  const summary = await backfillDailyUsageProjection(t.deps)
  assert.deepEqual(summary, { scanned: 3, healed: 1, skipped: 2, failed: 0 })
  assert.deepEqual(t.coldCalls, ['a'])
})

test('runner：单会话失败不中断（fail-soft），计数 failed 并告警', async () => {
  const t = makeDeps()
  t.metas.push(meta('x'), meta('y'), meta('z'))
  t.setColdBehavior((id) => {
    if (id === 'y') throw new Error('persistence blew up')
  })
  const summary = await backfillDailyUsageProjection(t.deps)
  assert.deepEqual(summary, { scanned: 3, healed: 2, skipped: 0, failed: 1 })
  assert.equal(t.coldCalls.length, 3)
  assert.equal(t.warns.length, 1)
  assert.match(t.warns[0], /"y"/)
  assert.match(t.warns[0], /persistence blew up/)
})

test('runner：cachedSnapshot 抛错按无记录处理，仍走决策（老会话跳过）', async () => {
  const t = makeDeps()
  t.deps.cache.cachedSnapshot = () => { throw new Error('table gone') }
  t.metas.push(meta('recent'), meta('ancient', CUTOFF - 999_999))
  const summary = await backfillDailyUsageProjection(t.deps)
  assert.deepEqual(summary, { scanned: 2, healed: 1, skipped: 1, failed: 0 })
})

test('runner：并发受 concurrency 约束（1 = 严格串行）', async () => {
  const t = makeDeps()
  for (let i = 0; i < 6; i++) t.metas.push(meta('s' + i))
  const summary = await backfillDailyUsageProjection(t.deps, { concurrency: 1 })
  assert.equal(summary.healed, 6)
  assert.equal(t.maxInflight(), 1)
})

test('runner：默认并发 2', async () => {
  const t = makeDeps()
  for (let i = 0; i < 4; i++) t.metas.push(meta('p' + i))
  await backfillDailyUsageProjection(t.deps)
  assert.equal(t.maxInflight(), 2)
})

test('runner：persistence.list 失败整题拒绝（接线方负责捕获告警）', async () => {
  const t = makeDeps()
  t.deps.persistence.list = async () => { throw new Error('storage offline') }
  await assert.rejects(backfillDailyUsageProjection(t.deps), /storage offline/)
})

test('runner：signal 中止后 worker 停止取新任务', async () => {
  const t = makeDeps()
  for (let i = 0; i < 8; i++) t.metas.push(meta('q' + i))
  const controller = new AbortController()
  t.setColdBehavior(() => { controller.abort() })
  const summary = await backfillDailyUsageProjection(t.deps, { signal: controller.signal })
  assert.ok(summary.healed < 8, `中止后不应继续全量回填：${JSON.stringify(summary)}`)
})
