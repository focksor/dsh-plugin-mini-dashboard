/** 紧凑数字：517 → "517"，12_234 → "12.2K"，1_234_567 → "1.2M"。 */
export function formatTokens(n: number): string {
  if (!Number.isFinite(n)) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(Math.round(n))
}

/** 速率：12.34 → "12.3t/s"（unit 原样拼接、保留空格；空串/纯空白/非字符串回退 "12.3/s"），0 → "0t/s"。 */
export function formatRate(perSec: number, unit?: string): string {
  const suffix = typeof unit === 'string' && unit.trim() !== '' ? `${unit}/s` : '/s'
  if (!Number.isFinite(perSec) || perSec <= 0) return `0${suffix}`
  if (perSec >= 100) return `${Math.round(perSec)}${suffix}`
  return `${perSec.toFixed(1)}${suffix}`
}

/** git 指标「变更」值：干净 → '0'；有变更 → 'N · +A -D'；不可用 → '—'。 */
export function formatGitChanges(
  c: { files: number; additions: number; deletions: number } | null | undefined,
): string {
  if (c === null || c === undefined) return '—'
  if (c.files === 0) return '0'
  return `${c.files} · +${c.additions} -${c.deletions}`
}

/** git 指标「git 状态」组合值：分支缺失 → '—'；干净/变更不可用 → 分支名；有变更 → 'branch · N · +A -D'。 */
export function formatGitSummary(
  branch: string | null | undefined,
  c: { files: number; additions: number; deletions: number } | null | undefined,
): string {
  if (branch === null || branch === undefined || branch === '') return '—'
  if (c === null || c === undefined) return branch
  const changes = formatGitChanges(c)
  return changes === '0' ? branch : `${branch} · ${changes}`
}
