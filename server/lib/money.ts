/**
 * Money is stored as integer minor units (paise, fils, cents) with an ISO-4217 currency. These helpers are the only
 * place that knows how many decimals a currency has — GCC currencies differ (KWD/BHD/OMR use three).
 */
const DECIMALS: Record<string, number> = { BHD: 3, KWD: 3, OMR: 3, IQD: 3, JOD: 3, LYD: 3, TND: 3, JPY: 0, KRW: 0, VND: 0, CLP: 0, ISK: 0 }
export const currencyDecimals = (currency: string) => DECIMALS[currency.toUpperCase()] ?? 2

/** "1,250.50" / 1250.5 → 125050 (for a 2-decimal currency). Rejects more decimals than the currency has. */
export function toMinor(amount: string | number, currency: string): number {
  const text = String(amount).replace(/[,\s]/g, '')
  if (!/^-?\d+(\.\d+)?$/.test(text)) throw new Error(`Invalid amount "${amount}"`)
  const [whole, frac = ''] = text.split('.')
  const d = currencyDecimals(currency)
  if (frac.length > d) throw new Error(`${currency.toUpperCase()} allows ${d} decimal place${d === 1 ? '' : 's'}`)
  const negative = whole.startsWith('-')
  const minor = Number(whole.replace('-', '')) * 10 ** d + Number((frac + '0'.repeat(d)).slice(0, d) || 0)
  if (!Number.isSafeInteger(minor)) throw new Error('Amount is too large')
  return negative ? -minor : minor
}

/** 125050 → "1250.50" (plain decimal string, no grouping — for inputs and APIs). */
export function fromMinor(minor: number | string | bigint, currency: string): string {
  const d = currencyDecimals(currency)
  const n = BigInt(minor)
  const negative = n < 0n
  const abs = negative ? -n : n
  const s = abs.toString().padStart(d + 1, '0')
  const out = d === 0 ? s : `${s.slice(0, -d)}.${s.slice(-d)}`
  return negative ? `-${out}` : out
}

/** 125050 → "INR 1,250.50" for display. */
export function formatMoney(minor: number | string | bigint, currency: string, locale = 'en-IN'): string {
  const d = currencyDecimals(currency)
  const value = Number(fromMinor(minor, currency))
  return `${currency.toUpperCase()} ${new Intl.NumberFormat(locale, { minimumFractionDigits: d, maximumFractionDigits: d }).format(value)}`
}
