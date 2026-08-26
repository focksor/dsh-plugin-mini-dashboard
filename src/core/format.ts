/** 紧凑数字：517 → "517"，12_234 → "12.2K"，1_234_567 → "1.2M"。 */
export function formatTokens(n: number): string {
  if (!Number.isFinite(n)) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(Math.round(n))
}

/** 速率：12.34 → "12.3/s"，0 → "0/s"。 */
export function formatRate(perSec: number): string {
  if (!Number.isFinite(perSec) || perSec <= 0) return '0/s'
  if (perSec >= 100) return `${Math.round(perSec)}/s`
  return `${perSec.toFixed(1)}/s`
}
