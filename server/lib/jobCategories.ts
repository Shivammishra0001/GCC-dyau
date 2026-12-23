/**
 * Canonical public job categories. They mirror the expertise sectors on the site (src/content/expertise.ts) so the
 * Find a Job page can always present the full set — including sectors with no live role yet — and filter by one.
 * Aliases absorb the free-text values already stored on jobs (e.g. "Technology") so nothing published has to change.
 */
export type JobCategory = { name: string; aliases: string[] }

export const JOB_CATEGORIES: readonly JobCategory[] = [
  { name: 'Technology & Digital', aliases: ['Technology', 'IT', 'Digital', 'Technology and Digital'] },
  { name: 'Banking & Financial Services', aliases: ['Financial Services', 'Banking', 'BFSI', 'Banking and Financial Services'] },
  { name: 'Engineering & Infrastructure', aliases: ['Engineering', 'Infrastructure', 'Engineering and Infrastructure'] },
  { name: 'Healthcare & Life Sciences', aliases: ['Healthcare', 'Life Sciences', 'Healthcare and Life Sciences'] },
  { name: 'Consumer, Retail & Services', aliases: ['Consumer', 'Retail', 'Consumer Retail and Services'] },
  { name: 'Corporate Functions', aliases: ['HR', 'Human Resources', 'Corporate'] },
]

const norm = (s: string) => s.trim().toLowerCase()

/** The canonical category a stored or requested value belongs to, or null when it is outside the list. */
export function canonicalCategory(value: string): JobCategory | null {
  const v = norm(value)
  return JOB_CATEGORIES.find((c) => norm(c.name) === v || c.aliases.some((a) => norm(a) === v)) ?? null
}

/** Every lower-cased value that should match a category filter: the canonical name plus its aliases, or the value itself. */
export function expandCategory(value: string): string[] {
  const c = canonicalCategory(value)
  return c ? [c.name, ...c.aliases].map(norm) : [norm(value)]
}

/**
 * Fold raw per-value counts into the canonical list (zero counts included, list order kept), then append any live
 * value that falls outside the list so an unexpected category is still visible rather than silently hidden.
 */
export function foldCategoryCounts(raw: { category: string; count: number }[]): { category: string; count: number }[] {
  const folded = JOB_CATEGORIES.map((c) => ({
    category: c.name,
    count: raw.filter((r) => canonicalCategory(r.category)?.name === c.name).reduce((n, r) => n + r.count, 0),
  }))
  const extra = raw.filter((r) => !canonicalCategory(r.category))
  return [...folded, ...extra]
}
