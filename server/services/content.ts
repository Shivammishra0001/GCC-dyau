import { z } from 'zod'
import type { Queryable } from '../db/pool.js'
import { notFound } from '../lib/errors.js'
import { slugify } from '../lib/ids.js'
import { logActivity } from './activity.js'

/** Public, non-secret site settings editable from the admin. Keys are fixed so the frontend can type them. */
export const siteSettings = z.object({
  contactEmail: z.string().trim().email().or(z.literal('')).default(''),
  phoneDisplay: z.string().trim().max(40).default(''),
  addressLines: z.array(z.string().trim().max(120)).max(5).default([]),
  mapLat: z.number().optional().nullable(),
  mapLon: z.number().optional().nullable(),
  mapLabel: z.string().trim().max(120).default(''),
  linkedin: z.string().trim().url().or(z.literal('')).default(''),
  instagram: z.string().trim().url().or(z.literal('')).default(''),
  siteUrl: z.string().trim().url().or(z.literal('')).default(''),
  heroEyebrow: z.string().trim().max(80).optional(),
  heroHeadline: z.string().trim().max(160).optional(),
  heroBody: z.string().trim().max(600).optional(),
  announcement: z.string().trim().max(200).default(''),
})
export type SiteSettings = z.infer<typeof siteSettings>

export async function getSettings(db: Queryable): Promise<SiteSettings> {
  const r = await db.query<{ value: unknown }>(`SELECT value FROM website_content WHERE key = 'site.settings'`)
  return siteSettings.parse(r.rows[0]?.value ?? {})
}

export async function saveSettings(db: Queryable, value: SiteSettings, adminId: string) {
  await db.query(
    `INSERT INTO website_content (key, value, updated_by) VALUES ('site.settings', $1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [JSON.stringify(value), adminId],
  )
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'content.settings_saved', entityType: 'website_content' })
  return value
}

/* ---- generic publishable collections: testimonials, case_studies, articles ---- */

export const testimonialInput = z.object({
  quote: z.string().trim().min(5).max(2000),
  author: z.string().trim().min(1).max(120),
  role: z.string().trim().max(120).optional().nullable(),
  company: z.string().trim().max(120).optional().nullable(),
  status: z.enum(['draft', 'published', 'archived']).default('draft'),
  sortOrder: z.number().int().default(0),
})
export const caseStudyInput = z.object({
  title: z.string().trim().min(3).max(200),
  summary: z.string().trim().min(5).max(600),
  body: z.string().max(50000).default(''),
  sector: z.string().trim().max(120).optional().nullable(),
  status: z.enum(['draft', 'published', 'archived']).default('draft'),
})
export const articleInput = z.object({
  title: z.string().trim().min(3).max(200),
  summary: z.string().trim().min(5).max(600),
  body: z.string().max(100000).default(''),
  author: z.string().trim().max(120).optional().nullable(),
  status: z.enum(['draft', 'published', 'archived']).default('draft'),
})

type Collection = 'testimonials' | 'case_studies' | 'articles'

export async function listCollection(db: Queryable, c: Collection, publishedOnly = false) {
  const order = c === 'testimonials' ? 'sort_order ASC, created_at DESC' : 'COALESCE(published_at, created_at) DESC'
  const r = await db.query(`SELECT * FROM ${c} ${publishedOnly ? "WHERE status = 'published'" : ''} ORDER BY ${order} LIMIT 500`)
  return r.rows
}

export async function getPublished(db: Queryable, c: 'case_studies' | 'articles', slug: string) {
  const r = await db.query(`SELECT * FROM ${c} WHERE slug = $1 AND status = 'published'`, [slug])
  return r.rows[0]
}

async function uniqueSlug(db: Queryable, c: 'case_studies' | 'articles', title: string, excludeId?: string) {
  const base = slugify(title) || 'item'
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? base : `${base}-${i + 1}`
    const r = await db.query(`SELECT 1 FROM ${c} WHERE slug = $1 AND ($2::uuid IS NULL OR id <> $2)`, [candidate, excludeId ?? null])
    if (!r.rows.length) return candidate
  }
  return `${base}-${Date.now()}`
}

export async function saveTestimonial(db: Queryable, input: z.infer<typeof testimonialInput>, adminId: string, id?: string) {
  const r = id
    ? await db.query('UPDATE testimonials SET quote=$2, author=$3, role=$4, company=$5, status=$6::publish_status, sort_order=$7 WHERE id=$1 RETURNING *', [id, input.quote, input.author, input.role ?? null, input.company ?? null, input.status, input.sortOrder])
    : await db.query('INSERT INTO testimonials (quote, author, role, company, status, sort_order) VALUES ($1,$2,$3,$4,$5::publish_status,$6) RETURNING *', [input.quote, input.author, input.role ?? null, input.company ?? null, input.status, input.sortOrder])
  if (!r.rows[0]) throw notFound('Testimonial not found')
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: id ? 'testimonial.updated' : 'testimonial.created', entityType: 'testimonial', entityId: r.rows[0].id })
  return r.rows[0]
}

export async function saveCaseStudy(db: Queryable, input: z.infer<typeof caseStudyInput>, adminId: string, id?: string) {
  const slug = await uniqueSlug(db, 'case_studies', input.title, id)
  const pub = input.status === 'published' ? 'COALESCE(published_at, now())' : 'published_at'
  const r = id
    ? await db.query(`UPDATE case_studies SET slug=$2, title=$3, summary=$4, body=$5, sector=$6, status=$7::publish_status, published_at=${pub} WHERE id=$1 RETURNING *`, [id, slug, input.title, input.summary, input.body, input.sector ?? null, input.status])
    : await db.query(`INSERT INTO case_studies (slug, title, summary, body, sector, status, published_at) VALUES ($1,$2,$3,$4,$5,$6::publish_status, CASE WHEN $6::publish_status = 'published' THEN now() END) RETURNING *`, [slug, input.title, input.summary, input.body, input.sector ?? null, input.status])
  if (!r.rows[0]) throw notFound('Case study not found')
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: id ? 'case_study.updated' : 'case_study.created', entityType: 'case_study', entityId: r.rows[0].id })
  return r.rows[0]
}

export async function saveArticle(db: Queryable, input: z.infer<typeof articleInput>, adminId: string, id?: string) {
  const slug = await uniqueSlug(db, 'articles', input.title, id)
  const pub = input.status === 'published' ? 'COALESCE(published_at, now())' : 'published_at'
  const r = id
    ? await db.query(`UPDATE articles SET slug=$2, title=$3, summary=$4, body=$5, author=$6, status=$7::publish_status, published_at=${pub} WHERE id=$1 RETURNING *`, [id, slug, input.title, input.summary, input.body, input.author ?? null, input.status])
    : await db.query(`INSERT INTO articles (slug, title, summary, body, author, status, published_at) VALUES ($1,$2,$3,$4,$5,$6::publish_status, CASE WHEN $6::publish_status = 'published' THEN now() END) RETURNING *`, [slug, input.title, input.summary, input.body, input.author ?? null, input.status])
  if (!r.rows[0]) throw notFound('Article not found')
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: id ? 'article.updated' : 'article.created', entityType: 'article', entityId: r.rows[0].id })
  return r.rows[0]
}

export async function deleteFromCollection(db: Queryable, c: Collection, id: string, adminId: string) {
  const r = await db.query(`DELETE FROM ${c} WHERE id = $1`, [id])
  if (!r.rowCount) throw notFound('Not found')
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: `${c}.deleted`, entityType: c, entityId: id })
}
