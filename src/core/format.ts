/** 紧凑数字：517 → "517"，12_234 → "12.2K"，1_234_567 → "1.2M"。 */
export function formatTokens(n: number): string {
  if (!Number.isFinite(n)) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(Math.round(n))
}

/** 速率：12.34 → "12.3t/s"（unit 有效时拼 num+unit/s；空/纯空白/非字符串回退 "12.3/s"），0 → "0t/s"。 */
export function formatRate(perSec: number, unit?: string): string {
  const u = typeof unit === 'string' ? unit.trim() : ''
  const suffix = `${u}/s`
  if (!Number.isFinite(perSec) || perSec <= 0) return `0${suffix}`
  if (perSec >= 100) return `${Math.round(perSec)}${suffix}`
  return `${perSec.toFixed(1)}${suffix}`
}
