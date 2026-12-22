/** Display helpers for job records (public page, listing cards and the admin table share them). Nothing here invents a value: every function returns null when the record has no data for it. */
export const typeLabel: Record<string, string> = { permanent: 'Full-time', contract: 'Contract', interim: 'Interim', executive: 'Executive search', part_time: 'Part-time', internship: 'Internship' }
export const workModeLabel: Record<string, string> = { on_site: 'Work from office', remote: 'Remote', hybrid: 'Hybrid' }
const periodLabel: Record<string, string> = { hourly: 'hour', daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }

type SalaryFields = { salary_min?: string | number | null; salary_max?: string | number | null; salary_currency?: string | null; salary_period?: string | null; salary_range?: string | null }
type ExperienceFields = { min_experience_years?: string | number | null; max_experience_years?: string | number | null }

const n = (v: string | number | null | undefined) => (v == null || v === '' ? null : Number(v))

export function money(value: number, currency: string | null | undefined) {
  try {
    return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en', currency ? { style: 'currency', currency, maximumFractionDigits: 0 } : { maximumFractionDigits: 0 }).format(value)
  } catch {
    return `${currency ?? ''} ${value.toLocaleString('en')}`.trim()
  }
}

/** "₹25,000–₹35,000 / month", "From AED 15,000 / month", or the free-text salary line, or null. */
export function formatSalary(j: SalaryFields): string | null {
  if (j.salary_range) return j.salary_range
  const min = n(j.salary_min)
  const max = n(j.salary_max)
  if (min == null && max == null) return null
  const per = j.salary_period && periodLabel[j.salary_period] ? ` / ${periodLabel[j.salary_period]}` : ''
  if (min != null && max != null && min !== max) return `${money(min, j.salary_currency)}–${money(max, j.salary_currency)}${per}`
  if (min != null && max == null) return `From ${money(min, j.salary_currency)}${per}`
  return `${money((min ?? max)!, j.salary_currency)}${per}`
}
export const salaryPeriodLabel = (p: string | null | undefined) => (p && periodLabel[p] ? `Per ${periodLabel[p]}` : null)

/** "Min. 6 months", "3–5 years", "Min. 4 years", or null. */
export function formatExperience(j: ExperienceFields): string | null {
  const min = n(j.min_experience_years)
  const max = n(j.max_experience_years)
  const yrs = (v: number) => (v < 1 ? `${Math.round(v * 12)} months` : v === 1 ? '1 year' : `${Number.isInteger(v) ? v : v.toFixed(1)} years`)
  if (min != null && max != null && max > min) return `${Number.isInteger(min) ? min : min.toFixed(1)}–${yrs(max)}`
  if (min != null) return min === 0 ? 'Freshers welcome' : `Min. ${yrs(min)}`
  if (max != null) return `Up to ${yrs(max)}`
  return null
}

export const formatDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : null)

/** Initials for the company monogram shown where a logo would go (no logo assets are invented). */
export const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('')
