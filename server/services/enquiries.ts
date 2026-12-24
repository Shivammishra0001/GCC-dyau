import { z } from 'zod'
import type { Queryable } from '../db/pool.js'
import { withTransaction, type Db } from '../db/pool.js'
import { notFound } from '../lib/errors.js'
import type { ResumeStorage } from '../storage/index.js'
import { logActivity } from './activity.js'
import { upsertCandidate } from './applications.js'
import { notify } from './notifications.js'
import { storeResume } from './resumes.js'

export const contactInput = z.object({
  audience: z.enum(['candidate', 'employer']).default('candidate'),
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(200),
  enquiry: z.string().trim().min(2).max(4000),
  context: z.string().trim().max(200).optional().or(z.literal('')),
  website: z.string().max(0).optional(), // honeypot
})

export const employerInput = z.object({
  name: z.string().trim().min(2).max(120),
  company: z.string().trim().min(1).max(160),
  email: z.string().trim().email().max(200),
  phone: z.string().trim().max(40).optional().or(z.literal('')),
  location: z.string().trim().max(120).optional().or(z.literal('')),
  roles: z.string().trim().min(2).max(500),
  details: z.string().trim().max(4000).optional().or(z.literal('')),
  website: z.string().max(0).optional(),
})

export async function submitContact(pool: Db, storage: ResumeStorage, input: z.infer<typeof contactInput> & { resume?: { buffer: Buffer; originalName: string } | null; ip: string | null }) {
  return withTransaction(pool, async (tx) => {
    let resumeId: string | null = null
    if (input.audience === 'candidate' && input.resume) {
      const candidateId = await upsertCandidate(tx, { email: input.email, fullName: input.fullName, source: 'enquiry', attribution: { channel: 'enquiry' } })
      resumeId = (await storeResume(tx, storage, { candidateId, buffer: input.resume.buffer, originalName: input.resume.originalName })).id
    }
    const r = await tx.query<{ id: string }>(
      'INSERT INTO contact_enquiries (audience, full_name, email, message, context, resume_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [input.audience, input.fullName, input.email.toLowerCase(), input.enquiry, input.context || null, resumeId],
    )
    await logActivity(tx, { actorType: 'visitor', action: 'enquiry.submitted', entityType: 'contact_enquiry', entityId: r.rows[0].id, details: { audience: input.audience }, ip: input.ip })
    await notify(tx, { type: 'enquiry', title: `New ${input.audience} enquiry: ${input.fullName}`, body: input.enquiry.slice(0, 140), link: '/admin/applications?tab=enquiries' })
    return { id: r.rows[0].id }
  })
}

export async function submitEmployer(pool: Db, input: z.infer<typeof employerInput> & { ip: string | null }) {
  return withTransaction(pool, async (tx) => {
    const r = await tx.query<{ id: string }>(
      'INSERT INTO employer_enquiries (name, company, email, phone, location, roles, details) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [input.name, input.company, input.email.toLowerCase(), input.phone || null, input.location || null, input.roles, input.details || null],
    )
    await logActivity(tx, { actorType: 'visitor', action: 'employer_enquiry.submitted', entityType: 'employer_enquiry', entityId: r.rows[0].id, details: { company: input.company }, ip: input.ip })
    await notify(tx, { type: 'employer', title: `Hiring brief from ${input.company}`, body: input.roles.slice(0, 140), link: '/admin/applications?tab=employers' })
    return { id: r.rows[0].id }
  })
}

export async function subscribe(db: Queryable, email: string) {
  await db.query('INSERT INTO newsletter_subscribers (email) VALUES ($1) ON CONFLICT (email) DO UPDATE SET unsubscribed_at = NULL', [email.toLowerCase()])
}

export async function listEnquiries(db: Queryable, kind: 'contact' | 'employer', status?: string) {
  const table = kind === 'contact' ? 'contact_enquiries' : 'employer_enquiries'
  const r = await db.query(`SELECT * FROM ${table} ${status ? 'WHERE status = $1::enquiry_status' : ''} ORDER BY created_at DESC LIMIT 500`, status ? [status] : [])
  return r.rows
}

export async function setEnquiryStatus(db: Queryable, kind: 'contact' | 'employer', id: string, status: 'new' | 'in_progress' | 'closed', adminId: string) {
  const table = kind === 'contact' ? 'contact_enquiries' : 'employer_enquiries'
  const r = await db.query(`UPDATE ${table} SET status = $2::enquiry_status WHERE id = $1 RETURNING *`, [id, status])
  if (!r.rows[0]) throw notFound('Enquiry not found')
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'enquiry.status_changed', entityType: kind === 'contact' ? 'contact_enquiry' : 'employer_enquiry', entityId: id, details: { status } })
  return r.rows[0]
}

export async function listSubscribers(db: Queryable) {
  const r = await db.query('SELECT * FROM newsletter_subscribers ORDER BY created_at DESC LIMIT 1000')
  return r.rows
}
