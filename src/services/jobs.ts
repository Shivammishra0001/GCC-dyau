import { api } from '../lib/api'
import type { Job } from '../types/content'

/** Public job data comes from the API; only jobs the administrator has published are returned. */
export type PublicJob = Job & {
  slug: string
  employment_type: string
  salary_range?: string | null
  summary?: string | null
  published_at: string | null
  closes_at?: string | null
  status?: string
  // structured fields (filled by the JD extractor or by hand in the admin)
  department?: string | null
  responsibilities?: string | null
  required_skills: string[]
  preferred_skills: string[]
  technologies: string[]
  education: string[]
  certifications: string[]
  languages: string[]
  benefits: string[]
  highlights: string[]
  min_experience_years?: string | number | null
  max_experience_years?: string | number | null
  vacancies?: number | null
  company_name?: string | null
  company_description?: string | null
  company_website?: string | null
  company_location?: string | null
  work_mode?: 'on_site' | 'remote' | 'hybrid' | null
  salary_min?: string | number | null
  salary_max?: string | number | null
  salary_currency?: string | null
  salary_period?: string | null
  salary_notes?: string | null
  urgent?: boolean
  source_document_public?: boolean
}

/** Shape of a job row as the API sends it (admin and public rows share these column names). */
export type ApiJob = Omit<PublicJob, 'posted' | 'category' | 'description' | 'required_skills' | 'preferred_skills' | 'technologies' | 'education' | 'certifications' | 'languages' | 'benefits' | 'highlights'> & {
  category: string | null
  description: string
  required_skills?: string[] | null
  preferred_skills?: string[] | null
  technologies?: string[] | null
  education?: string[] | null
  certifications?: string[] | null
  languages?: string[] | null
  benefits?: string[] | null
  highlights?: string[] | null
}

const arr = (v: string[] | null | undefined) => v ?? []

/** API row → PublicJob. Used by the public page and by the admin "Preview page" for drafts (no published_at yet). */
export const toPublicJob = (j: ApiJob): PublicJob => ({
  ...j,
  category: j.category ?? undefined,
  description: j.description,
  posted: j.published_at ? relative(j.published_at) : 'Not yet published',
  required_skills: arr(j.required_skills),
  preferred_skills: arr(j.preferred_skills),
  technologies: arr(j.technologies),
  education: arr(j.education),
  certifications: arr(j.certifications),
  languages: arr(j.languages),
  benefits: arr(j.benefits),
  highlights: arr(j.highlights),
})

export function relative(iso: string) {
  const d = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000))
  if (d === 0) return 'Today'
  if (d === 1) return 'Yesterday'
  if (d < 7) return `${d} days ago`
  const w = Math.floor(d / 7)
  if (w < 5) return `${w} ${w === 1 ? 'week' : 'weeks'} ago`
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

export type JobListFilter = { q?: string; country?: string; category?: string; page?: number; limit?: number }
export type JobListPage = { items: PublicJob[]; total: number; page: number; limit: number; facets: { countries: string[]; categories: string[]; categoryCounts: { category: string; count: number }[] } }

/**
 * Server-side listing: the API applies the single visibility rule (published, not past its closing date), sorts newest
 * publication first and paginates, so the default listing and a search can never disagree. Throws on failure so the
 * page can show an error state instead of a misleading "no roles".
 */
export async function loadJobs(f: JobListFilter = {}, signal?: AbortSignal): Promise<JobListPage> {
  const p = new URLSearchParams()
  if (f.q) p.set('q', f.q)
  if (f.country) p.set('country', f.country)
  if (f.category) p.set('category', f.category)
  if (f.page && f.page > 1) p.set('page', String(f.page))
  if (f.limit) p.set('limit', String(f.limit))
  const qs = p.toString()
  const r = await api<Omit<JobListPage, 'items'> & { items: ApiJob[] }>(`/api/jobs${qs ? `?${qs}` : ''}`, { signal })
  return { ...r, items: r.items.map(toPublicJob) }
}

export async function loadJob(idOrSlug: string): Promise<PublicJob | null> {
  try {
    return toPublicJob(await api<ApiJob>(`/api/jobs/${encodeURIComponent(idOrSlug)}`))
  } catch {
    return null
  }
}
