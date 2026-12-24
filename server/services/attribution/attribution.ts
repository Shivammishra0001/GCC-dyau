import { z } from 'zod'
import type { Db, Queryable } from '../../db/pool.js'
import { withTransaction } from '../../db/pool.js'
import { badRequest, conflict, notFound } from '../../lib/errors.js'
import { randomToken } from '../../lib/ids.js'
import { logActivity } from '../activity.js'

/**
 * Candidate ownership (BUSINESS_RULES R2). The first touch on a candidate fixes the acquisition channel, the time and,
 * when a recruiter brought the person in (upload, referral link, credited import), the original sourcing recruiter.
 * Routine updates never change these; only an audited correction does. Reassignment changes the *current* recruiter.
 */
export const CHANNELS = ['website', 'job_application', 'referral', 'recruiter_upload', 'import', 'enquiry', 'sourcing', 'legacy'] as const
export type Channel = (typeof CHANNELS)[number] | `sourcing:${string}`
export type FirstTouch = { channel: Channel; sourcedBy?: string | null; referralLinkId?: string | null }

export const ENGAGEMENT_TYPES = ['permanent', 'contract_staffing', 'staff_augmentation', 'hourly', 'daily', 'fixed_monthly', 'managed_services', 'milestone'] as const
export const PLACEMENT_STATUSES = ['confirmed', 'started', 'guarantee', 'completed', 'cancelled'] as const

/** Records the first touch if the candidate has none yet. Returns true when this call set it. */
export async function recordFirstTouch(db: Queryable, candidateId: string, t: FirstTouch): Promise<boolean> {
  const r = await db.query<{ id: string }>(
    `UPDATE candidates SET acquisition_channel = $2, sourced_at = now(), sourced_by = $3, referral_link_id = $4
     WHERE id = $1 AND sourced_at IS NULL RETURNING id`,
    [candidateId, t.channel, t.sourcedBy ?? null, t.referralLinkId ?? null])
  if (!r.rows[0]) return false
  await db.query('INSERT INTO attribution_history (candidate_id, field, kind, from_value, to_value, reason, changed_by) VALUES ($1, $2, $3, NULL, $4, $5, $6)',
    [candidateId, 'sourced_by', 'system', t.sourcedBy ?? null, `first touch via ${t.channel}`, t.sourcedBy ?? null])
  return true
}

/** Audited ownership correction (hr_manager / admin). */
export async function correctOwnership(db: Queryable, candidateId: string, input: { sourcedBy: string | null; reason: string }, adminId: string) {
  const cur = await db.query<{ sourced_by: string | null }>('SELECT sourced_by FROM candidates WHERE id = $1 AND merged_into IS NULL', [candidateId])
  if (!cur.rows[0]) throw notFound('Candidate not found')
  if (input.sourcedBy) {
    const u = await db.query('SELECT 1 FROM admin_users WHERE id = $1', [input.sourcedBy])
    if (!u.rows[0]) throw notFound('Recruiter not found')
  }
  if (cur.rows[0].sourced_by === input.sourcedBy) throw conflict('That recruiter is already recorded as the original sourcer.')
  await db.query('UPDATE candidates SET sourced_by = $2, sourced_at = COALESCE(sourced_at, now()), updated_at = now() WHERE id = $1', [candidateId, input.sourcedBy])
  await db.query('INSERT INTO attribution_history (candidate_id, field, kind, from_value, to_value, reason, changed_by) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [candidateId, 'sourced_by', 'correction', cur.rows[0].sourced_by, input.sourcedBy, input.reason, adminId])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'attribution.corrected', entityType: 'candidate', entityId: candidateId, details: { from: cur.rows[0].sourced_by, to: input.sourcedBy, reason: input.reason } })
}

/** Changes the current recruiter (never the original sourcer). */
export async function assignRecruiter(db: Queryable, candidateId: string, recruiterId: string | null, adminId: string, reason?: string) {
  const cur = await db.query<{ assigned_recruiter_id: string | null }>('SELECT assigned_recruiter_id FROM candidates WHERE id = $1 AND merged_into IS NULL', [candidateId])
  if (!cur.rows[0]) throw notFound('Candidate not found')
  if (recruiterId) {
    const u = await db.query('SELECT 1 FROM admin_users WHERE id = $1 AND is_active', [recruiterId])
    if (!u.rows[0]) throw notFound('Recruiter not found or inactive')
  }
  if (cur.rows[0].assigned_recruiter_id === recruiterId) return
  await db.query('UPDATE candidates SET assigned_recruiter_id = $2, updated_at = now() WHERE id = $1', [candidateId, recruiterId])
  await db.query('INSERT INTO attribution_history (candidate_id, field, kind, from_value, to_value, reason, changed_by) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [candidateId, 'assigned_recruiter_id', 'reassignment', cur.rows[0].assigned_recruiter_id, recruiterId, reason ?? null, adminId])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'attribution.reassigned', entityType: 'candidate', entityId: candidateId, details: { from: cur.rows[0].assigned_recruiter_id, to: recruiterId } })
}

export async function attributionFor(db: Queryable, candidateId: string) {
  const [c, history, placements] = await Promise.all([
    db.query(`SELECT c.sourced_by, c.sourced_at, c.acquisition_channel, c.referral_link_id, c.assigned_recruiter_id,
                s.name AS sourced_by_name, s.email AS sourced_by_email, s.is_active AS sourced_by_active,
                a.name AS assigned_name, a.email AS assigned_email, rl.label AS referral_label
              FROM candidates c LEFT JOIN admin_users s ON s.id = c.sourced_by LEFT JOIN admin_users a ON a.id = c.assigned_recruiter_id LEFT JOIN referral_links rl ON rl.id = c.referral_link_id
              WHERE c.id = $1`, [candidateId]),
    db.query(`SELECT h.id, h.field, h.kind, h.from_value, h.to_value, h.reason, h.created_at, u.name AS changed_by_name,
                f.name AS from_name, t.name AS to_name
              FROM attribution_history h LEFT JOIN admin_users u ON u.id = h.changed_by
                LEFT JOIN admin_users f ON f.id::text = h.from_value LEFT JOIN admin_users t ON t.id::text = h.to_value
              WHERE h.candidate_id = $1 ORDER BY h.created_at DESC, h.id DESC`, [candidateId]),
    db.query(`SELECT ${placementCols} FROM placements p ${placementJoins} WHERE p.candidate_id = $1 ORDER BY p.placed_at DESC`, [candidateId]),
  ])
  if (!c.rows[0]) throw notFound('Candidate not found')
  return { ...c.rows[0], history: history.rows, placements: placements.rows }
}

/* ------------------------------------------------------------------ */
/* Referral links                                                      */
/* ------------------------------------------------------------------ */

export async function createReferralLink(db: Queryable, recruiterId: string, label: string, expiresAt?: string | null) {
  const token = randomToken(18)
  const r = await db.query(`INSERT INTO referral_links (token, recruiter_id, label, expires_at) VALUES ($1,$2,$3,$4) RETURNING id, token, label, is_active, uses, expires_at, created_at`, [token, recruiterId, label, expiresAt ?? null])
  await logActivity(db, { actorType: 'admin', actorId: recruiterId, action: 'referral.link_created', entityType: 'referral_link', entityId: r.rows[0].id, details: { label } })
  return r.rows[0]
}

export async function listReferralLinks(db: Queryable, opts: { recruiterId?: string } = {}) {
  const r = await db.query(
    `SELECT rl.id, rl.token, rl.label, rl.is_active, rl.uses, rl.expires_at, rl.created_at, rl.recruiter_id, u.name AS recruiter_name,
       (SELECT count(*) FROM candidates c WHERE c.referral_link_id = rl.id)::int AS candidates
     FROM referral_links rl JOIN admin_users u ON u.id = rl.recruiter_id ${opts.recruiterId ? 'WHERE rl.recruiter_id = $1' : ''} ORDER BY rl.created_at DESC`,
    opts.recruiterId ? [opts.recruiterId] : [])
  return r.rows
}

export async function setReferralLinkActive(db: Queryable, id: string, active: boolean, actorId: string, actorIsAdmin: boolean) {
  const r = await db.query(`UPDATE referral_links SET is_active = $2 WHERE id = $1 ${actorIsAdmin ? '' : 'AND recruiter_id = $3'} RETURNING id`, actorIsAdmin ? [id, active] : [id, active, actorId])
  if (!r.rows[0]) throw notFound('Referral link not found')
}

/** Public: a valid, active, unexpired token → the recruiter it credits. Unknown tokens are ignored (the submission still succeeds). */
export async function resolveReferral(db: Queryable, token: string | undefined | null) {
  if (!token) return null
  const r = await db.query<{ id: string; recruiter_id: string }>(`SELECT id, recruiter_id FROM referral_links WHERE token = $1 AND is_active AND (expires_at IS NULL OR expires_at > now())`, [token])
  return r.rows[0] ?? null
}

export async function bumpReferralUse(db: Queryable, id: string) {
  await db.query('UPDATE referral_links SET uses = uses + 1 WHERE id = $1', [id])
}

/* ------------------------------------------------------------------ */
/* Placements                                                          */
/* ------------------------------------------------------------------ */

const placementCols = `p.id, p.reference, p.candidate_id, p.application_id, p.job_id, p.engagement_type, p.status, p.placed_at, p.start_date, p.end_date,
  p.sourcing_recruiter_id, p.closing_recruiter_id, p.credit_split, p.is_rehire, p.notes, p.created_at, p.updated_at,
  c.full_name AS candidate_name, c.reference AS candidate_reference, j.title AS job_title, j.company_name,
  sr.name AS sourcing_recruiter_name, cr.name AS closing_recruiter_name`
const placementJoins = `JOIN candidates c ON c.id = p.candidate_id LEFT JOIN jobs j ON j.id = p.job_id
  LEFT JOIN admin_users sr ON sr.id = p.sourcing_recruiter_id LEFT JOIN admin_users cr ON cr.id = p.closing_recruiter_id`

export const creditSplit = z.object({ sourcing: z.number().int().min(0).max(100), closing: z.number().int().min(0).max(100) }).refine((s) => s.sourcing + s.closing === 100, 'Sourcing and closing credit must add up to 100')
export const placementInput = z.object({
  candidateId: z.string().uuid(),
  applicationId: z.string().uuid().nullish(),
  jobId: z.string().uuid().nullish(),
  engagementType: z.enum(ENGAGEMENT_TYPES).default('permanent'),
  startDate: z.string().date().nullish(),
  closingRecruiterId: z.string().uuid().nullish(),
  creditSplit: creditSplit.default({ sourcing: 50, closing: 50 }),
  notes: z.string().trim().max(2000).nullish(),
})
export const placementPatch = z.object({
  engagementType: z.enum(ENGAGEMENT_TYPES).optional(),
  status: z.enum(PLACEMENT_STATUSES).optional(),
  startDate: z.string().date().nullish(),
  endDate: z.string().date().nullish(),
  closingRecruiterId: z.string().uuid().nullish(),
  sourcingRecruiterId: z.string().uuid().nullish(),
  creditSplit: creditSplit.optional(),
  notes: z.string().trim().max(2000).nullish(),
  reason: z.string().trim().max(400).optional(),
})

/** R2.4: a placement freezes the sourcing credit (candidates.sourced_by at that moment) next to the closing recruiter. */
export async function createPlacement(db: Queryable, i: z.infer<typeof placementInput>, adminId: string) {
  const c = await db.query<{ sourced_by: string | null; assigned_recruiter_id: string | null; prior: string }>(
    `SELECT sourced_by, assigned_recruiter_id, (SELECT count(*) FROM placements WHERE candidate_id = $1 AND status <> 'cancelled')::text AS prior FROM candidates WHERE id = $1 AND merged_into IS NULL`, [i.candidateId])
  if (!c.rows[0]) throw notFound('Candidate not found')
  if (i.applicationId) {
    const live = await db.query('SELECT 1 FROM placements WHERE application_id = $1 AND status <> $2', [i.applicationId, 'cancelled'])
    if (live.rows[0]) throw conflict('This application already has a live placement.')
  }
  const closing = i.closingRecruiterId ?? c.rows[0].assigned_recruiter_id ?? adminId
  const r = await db.query<{ id: string }>(
    `INSERT INTO placements (candidate_id, application_id, job_id, engagement_type, start_date, sourcing_recruiter_id, closing_recruiter_id, credit_split, is_rehire, notes, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11) RETURNING id`,
    [i.candidateId, i.applicationId ?? null, i.jobId ?? null, i.engagementType, i.startDate ?? null, c.rows[0].sourced_by, closing, JSON.stringify(i.creditSplit), Number(c.rows[0].prior) > 0, i.notes ?? null, adminId])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'placement.created', entityType: 'placement', entityId: r.rows[0].id, details: { candidateId: i.candidateId, applicationId: i.applicationId ?? null, sourcing: c.rows[0].sourced_by, closing } })
  return getPlacement(db, r.rows[0].id)
}

/** Called inside the stage transaction when an application reaches `hired`; idempotent per application. */
export async function ensurePlacementForHire(tx: Queryable, applicationId: string, adminId: string) {
  const a = await tx.query<{ candidate_id: string; job_id: string; assigned_recruiter_id: string | null; employment_type: string }>(
    'SELECT a.candidate_id, a.job_id, a.assigned_recruiter_id, j.employment_type FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = $1', [applicationId])
  if (!a.rows[0]) return null
  const live = await tx.query<{ id: string }>('SELECT id FROM placements WHERE application_id = $1 AND status <> $2', [applicationId, 'cancelled'])
  if (live.rows[0]) return live.rows[0].id
  const engagement = ['contract', 'interim'].includes(a.rows[0].employment_type) ? 'contract_staffing' : 'permanent'
  const p = await createPlacement(tx, { candidateId: a.rows[0].candidate_id, applicationId, jobId: a.rows[0].job_id, engagementType: engagement, closingRecruiterId: a.rows[0].assigned_recruiter_id ?? adminId, creditSplit: { sourcing: 50, closing: 50 } }, adminId)
  return p.id
}

export async function getPlacement(db: Queryable, id: string) {
  const r = await db.query(`SELECT ${placementCols} FROM placements p ${placementJoins} WHERE p.id = $1`, [id])
  if (!r.rows[0]) throw notFound('Placement not found')
  return r.rows[0]
}

export async function listPlacements(db: Queryable, f: { recruiterId?: string; status?: string; limit: number; offset: number }) {
  const where: string[] = []; const params: unknown[] = []
  if (f.recruiterId) { params.push(f.recruiterId); where.push(`(p.sourcing_recruiter_id = $${params.length} OR p.closing_recruiter_id = $${params.length})`) }
  if (f.status) { params.push(f.status); where.push(`p.status = $${params.length}`) }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = await db.query<{ count: string }>(`SELECT count(*) FROM placements p ${w}`, params)
  params.push(f.limit, f.offset)
  const rows = await db.query(`SELECT ${placementCols} FROM placements p ${placementJoins} ${w} ORDER BY p.placed_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params)
  return { items: rows.rows, total: Number(total.rows[0].count) }
}

export async function updatePlacement(pool: Db, id: string, patch: z.infer<typeof placementPatch>, adminId: string) {
  return withTransaction(pool, async (tx) => {
    const cur = await tx.query<{ status: string; sourcing_recruiter_id: string | null; closing_recruiter_id: string | null }>('SELECT status, sourcing_recruiter_id, closing_recruiter_id FROM placements WHERE id = $1 FOR UPDATE', [id])
    if (!cur.rows[0]) throw notFound('Placement not found')
    const creditChange = patch.sourcingRecruiterId !== undefined || patch.closingRecruiterId !== undefined || patch.creditSplit
    if (creditChange && !(patch.reason && patch.reason.length >= 5)) throw badRequest('Changing credit needs a reason (at least 5 characters).')
    await tx.query(
      `UPDATE placements SET engagement_type = COALESCE($2, engagement_type), status = COALESCE($3, status), start_date = COALESCE($4, start_date), end_date = COALESCE($5, end_date),
         closing_recruiter_id = CASE WHEN $6::boolean THEN $7 ELSE closing_recruiter_id END, sourcing_recruiter_id = CASE WHEN $8::boolean THEN $9 ELSE sourcing_recruiter_id END,
         credit_split = COALESCE($10::jsonb, credit_split), notes = COALESCE($11, notes), updated_at = now() WHERE id = $1`,
      [id, patch.engagementType ?? null, patch.status ?? null, patch.startDate ?? null, patch.endDate ?? null,
        patch.closingRecruiterId !== undefined, patch.closingRecruiterId ?? null, patch.sourcingRecruiterId !== undefined, patch.sourcingRecruiterId ?? null,
        patch.creditSplit ? JSON.stringify(patch.creditSplit) : null, patch.notes ?? null])
    await logActivity(tx, { actorType: 'admin', actorId: adminId, action: creditChange ? 'placement.credit_changed' : 'placement.updated', entityType: 'placement', entityId: id, details: { before: cur.rows[0], patch } })
    return getPlacement(tx, id)
  })
}

/** Recruiter-level roll-up used by the HR workspace and, later, incentives (Phase 8). */
export async function recruiterAttributionSummary(db: Queryable, recruiterId: string) {
  const r = await db.query(`SELECT
    (SELECT count(*) FROM candidates WHERE sourced_by = $1 AND merged_into IS NULL)::int AS sourced,
    (SELECT count(*) FROM placements WHERE sourcing_recruiter_id = $1 AND status <> 'cancelled')::int AS sourcing_credits,
    (SELECT count(*) FROM placements WHERE closing_recruiter_id = $1 AND status <> 'cancelled')::int AS closing_credits,
    (SELECT count(*) FROM referral_links WHERE recruiter_id = $1 AND is_active)::int AS active_links`, [recruiterId])
  return r.rows[0]
}
