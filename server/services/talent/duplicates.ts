import type { Db, Queryable } from '../../db/pool.js'
import { withTransaction } from '../../db/pool.js'
import { badRequest, notFound } from '../../lib/errors.js'
import { logActivity } from '../activity.js'

/**
 * Duplicate handling. Detection flags pairs (see submissions.ts); nothing is merged automatically. A merge moves every
 * related row to the primary record, fills the primary's empty fields from the duplicate, keeps the duplicate as an
 * archived pointer (`merged_into`) and stores a snapshot so the merge can be undone.
 */
const ID_TABLES = ['applications', 'resumes', 'candidate_submissions', 'processing_events', 'candidate_notes', 'candidate_status_history', 'candidate_field_history', 'import_items', 'sourced_profiles', 'candidate_experience', 'candidate_education', 'candidate_certifications', 'placements', 'attribution_history'] as const
const BIGINT_ID_TABLES = new Set(['processing_events', 'candidate_status_history', 'candidate_field_history', 'attribution_history'])
const FILLABLE = ['phone', 'headline', 'location', 'city', 'country', 'current_designation', 'current_company', 'total_experience_years', 'preferred_location', 'notice_period', 'professional_summary', 'linkedin'] as const

type Snapshot = {
  candidate: Record<string, unknown>
  moved: Partial<Record<(typeof ID_TABLES)[number], string[]>>
  skills: string[]; tags: string[]; pools: string[]
  filled: string[]
  demotedResumes: string[]
  duplicateRowIds: string[]
  /** primary's ownership fields before the merge, present only when the duplicate's earlier first touch replaced them */
  attribution?: { sourced_by: string | null; sourced_at: string | null; acquisition_channel: string | null; referral_link_id: string | null }
}

export async function listDuplicates(db: Queryable, f: { status?: string; limit: number; offset: number }) {
  const where = f.status ? 'WHERE d.status = $1' : ''
  const params = f.status ? [f.status] : []
  const total = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM candidate_duplicates d ${where}`, params)
  const rows = await db.query(
    `SELECT d.id, d.reasons, d.status, d.created_at, d.resolved_at, u.name AS resolved_by,
            json_build_object('id', a.id, 'reference', a.reference, 'full_name', a.full_name, 'email', a.email, 'phone', a.phone, 'current_designation', a.current_designation, 'location', a.location, 'created_at', a.created_at, 'merged_into', a.merged_into,
                              'resumes', (SELECT count(*) FROM resumes r WHERE r.candidate_id = a.id), 'applications', (SELECT count(*) FROM applications x WHERE x.candidate_id = a.id)) AS a,
            json_build_object('id', b.id, 'reference', b.reference, 'full_name', b.full_name, 'email', b.email, 'phone', b.phone, 'current_designation', b.current_designation, 'location', b.location, 'created_at', b.created_at, 'merged_into', b.merged_into,
                              'resumes', (SELECT count(*) FROM resumes r WHERE r.candidate_id = b.id), 'applications', (SELECT count(*) FROM applications x WHERE x.candidate_id = b.id)) AS b
     FROM candidate_duplicates d JOIN candidates a ON a.id = d.candidate_id JOIN candidates b ON b.id = d.duplicate_id LEFT JOIN admin_users u ON u.id = d.resolved_by
     ${where} ORDER BY d.status = 'pending' DESC, d.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, f.limit, f.offset],
  )
  return { items: rows.rows, total: Number(total.rows[0].n) }
}

export async function dismissDuplicate(db: Queryable, id: string, adminId: string) {
  const r = await db.query(`UPDATE candidate_duplicates SET status = 'dismissed', resolved_by = $2, resolved_at = now() WHERE id = $1 AND status = 'pending' RETURNING candidate_id, duplicate_id`, [id, adminId])
  if (!r.rows[0]) throw notFound('Duplicate pair not found or already resolved')
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'talent.duplicate_dismissed', entityType: 'candidate_duplicate', entityId: id, details: r.rows[0] as Record<string, unknown> })
}

/** Merges `duplicateId` into `primaryId`. Returns the merge id (for undo). */
/**
 * Ownership survives a merge: the earliest first touch wins (BUSINESS_RULES R2.1). When the duplicate was sourced earlier,
 * its channel / time / recruiter move to the primary and the change is written to attribution_history as kind "merge".
 * The snapshot keeps the primary's previous values so undo can restore them.
 */
async function mergeAttribution(tx: Queryable, primary: Record<string, unknown>, dup: Record<string, unknown>, adminId: string) {
  const pAt = primary.sourced_at ? new Date(primary.sourced_at as string).getTime() : null
  const dAt = dup.sourced_at ? new Date(dup.sourced_at as string).getTime() : null
  if (dAt == null || (pAt != null && pAt <= dAt)) return false
  await tx.query('UPDATE candidates SET sourced_by = $2, sourced_at = $3, acquisition_channel = $4, referral_link_id = $5 WHERE id = $1',
    [primary.id, dup.sourced_by ?? null, dup.sourced_at, dup.acquisition_channel ?? null, dup.referral_link_id ?? null])
  await tx.query('INSERT INTO attribution_history (candidate_id, field, kind, from_value, to_value, reason, changed_by) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [primary.id, 'sourced_by', 'merge', (primary.sourced_by as string | null) ?? null, (dup.sourced_by as string | null) ?? null, `earlier first touch (${dup.acquisition_channel ?? 'unknown'}) from merged record ${dup.reference ?? dup.id}`, adminId])
  return true
}

export async function mergeCandidates(pool: Db, primaryId: string, duplicateId: string, adminId: string) {
  if (primaryId === duplicateId) throw badRequest('A candidate cannot be merged into itself')
  const mergeId = await withTransaction(pool, async (tx) => {
    const rows = (await tx.query('SELECT * FROM candidates WHERE id = ANY($1::uuid[]) FOR UPDATE', [[primaryId, duplicateId]])).rows as Record<string, unknown>[]
    const primary = rows.find((r) => r.id === primaryId)
    const dup = rows.find((r) => r.id === duplicateId)
    if (!primary || !dup) throw notFound('Candidate not found')
    if (primary.merged_into) throw badRequest('The primary record has itself been merged; choose the surviving record')
    if (dup.merged_into) throw badRequest('That record has already been merged')

    const snap: Snapshot = { candidate: dup, moved: {}, skills: [], tags: [], pools: [], filled: [], demotedResumes: [], duplicateRowIds: [] }
    // 0. one current CV per person (unique partial index): if the primary already has one, the duplicate's become older versions before they move
    const primaryHasCurrent = (await tx.query('SELECT 1 FROM resumes WHERE candidate_id = $1 AND is_current', [primaryId])).rows.length > 0
    if (primaryHasCurrent) {
      const demoted = await tx.query<{ id: string }>('UPDATE resumes SET is_current = false WHERE candidate_id = $1 AND is_current RETURNING id::text AS id', [duplicateId])
      snap.demotedResumes = demoted.rows.map((r) => r.id)
    }
    // 1. rows keyed by id: remember which ones moved so undo can move exactly those back
    for (const t of ID_TABLES) {
      const moved = await tx.query<{ id: string }>(`UPDATE ${t} SET candidate_id = $1 WHERE candidate_id = $2 RETURNING id::text AS id`, [primaryId, duplicateId])
      if (moved.rows.length) snap.moved[t] = moved.rows.map((r) => r.id)
    }
    // versions stay unique per person after the move
    if (snap.moved.resumes?.length) await tx.query(`UPDATE resumes r SET version = sub.rn FROM (SELECT id, row_number() OVER (ORDER BY uploaded_at, version) AS rn FROM resumes WHERE candidate_id = $1) sub WHERE r.id = sub.id`, [primaryId])
    // 2. composite-key rows: copy where absent, then delete the duplicate's
    const skills = await tx.query<{ skill: string }>(`INSERT INTO candidate_skills (candidate_id, skill, original, kind, source, confidence) SELECT $1, skill, original, kind, source, confidence FROM candidate_skills WHERE candidate_id = $2 ON CONFLICT (candidate_id, skill) DO NOTHING RETURNING skill`, [primaryId, duplicateId])
    snap.skills = skills.rows.map((r) => r.skill)
    await tx.query('DELETE FROM candidate_skills WHERE candidate_id = $1', [duplicateId])
    const tags = await tx.query<{ tag: string }>(`INSERT INTO candidate_tags (candidate_id, tag, added_by) SELECT $1, tag, added_by FROM candidate_tags WHERE candidate_id = $2 ON CONFLICT DO NOTHING RETURNING tag`, [primaryId, duplicateId])
    snap.tags = tags.rows.map((r) => r.tag)
    await tx.query('DELETE FROM candidate_tags WHERE candidate_id = $1', [duplicateId])
    const pools = await tx.query<{ pool_id: string }>(`INSERT INTO talent_pool_members (pool_id, candidate_id, added_by) SELECT pool_id, $1, added_by FROM talent_pool_members WHERE candidate_id = $2 ON CONFLICT DO NOTHING RETURNING pool_id::text AS pool_id`, [primaryId, duplicateId])
    snap.pools = pools.rows.map((r) => r.pool_id)
    await tx.query('DELETE FROM talent_pool_members WHERE candidate_id = $1', [duplicateId])
    // 3. fill the primary's empty fields from the duplicate (never overwrite); recorded in field history
    for (const k of FILLABLE) {
      if ((primary[k] == null || primary[k] === '') && dup[k] != null && dup[k] !== '') {
        await tx.query(`UPDATE candidates SET ${k} = $2 WHERE id = $1`, [primaryId, dup[k]])
        await tx.query('INSERT INTO candidate_field_history (candidate_id, field, old_value, new_value, reason, changed_by) VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6)', [primaryId, k, JSON.stringify(null), JSON.stringify(dup[k]), `merged from ${dup.reference ?? duplicateId}`, adminId])
        snap.filled.push(k)
      }
    }
    await tx.query(`UPDATE candidates SET skills = ARRAY(SELECT skill FROM candidate_skills WHERE candidate_id = $1 ORDER BY skill), updated_at = now() WHERE id = $1`, [primaryId])
    if (await mergeAttribution(tx, primary, dup, adminId)) snap.attribution = { sourced_by: (primary.sourced_by as string | null) ?? null, sourced_at: primary.sourced_at ? new Date(primary.sourced_at as string).toISOString() : null, acquisition_channel: (primary.acquisition_channel as string | null) ?? null, referral_link_id: (primary.referral_link_id as string | null) ?? null }
    // 4. the duplicate becomes an archived pointer; pending duplicate rows between the pair are resolved, others re-pointed
    await tx.query(`UPDATE candidates SET merged_into = $2, archived_at = now(), candidate_status = 'archived', updated_at = now() WHERE id = $1`, [duplicateId, primaryId])
    const pair = await tx.query<{ id: string }>(`UPDATE candidate_duplicates SET status = 'merged', resolved_by = $3, resolved_at = now() WHERE status = 'pending' AND ((candidate_id = $1 AND duplicate_id = $2) OR (candidate_id = $2 AND duplicate_id = $1)) RETURNING id::text AS id`, [primaryId, duplicateId, adminId])
    snap.duplicateRowIds = pair.rows.map((r) => r.id)
    await tx.query(`DELETE FROM candidate_duplicates WHERE status = 'pending' AND (candidate_id = $1 OR duplicate_id = $1)`, [duplicateId])
    const m = await tx.query<{ id: string }>('INSERT INTO candidate_merges (primary_id, merged_id, snapshot, merged_by) VALUES ($1, $2, $3::jsonb, $4) RETURNING id', [primaryId, duplicateId, JSON.stringify(snap), adminId])
    await tx.query('INSERT INTO candidate_status_history (candidate_id, from_status, to_status, note, changed_by) VALUES ($1, $2, $3, $4, $5)', [duplicateId, dup.candidate_status, 'archived', `merged into ${primary.reference ?? primaryId}`, adminId])
    return m.rows[0].id
  })
  await logActivity(pool, { actorType: 'admin', actorId: adminId, action: 'talent.merged', entityType: 'candidate', entityId: primaryId, details: { mergeId, mergedId: duplicateId } })
  return mergeId
}

/** Reverses a merge using the stored snapshot. Rows created after the merge stay with the primary. */
export async function undoMerge(pool: Db, mergeId: string, adminId: string) {
  const out = await withTransaction(pool, async (tx) => {
    const m = (await tx.query<{ primary_id: string; merged_id: string; snapshot: Snapshot; undone_at: string | null }>('SELECT primary_id, merged_id, snapshot, undone_at FROM candidate_merges WHERE id = $1 FOR UPDATE', [mergeId])).rows[0]
    if (!m) throw notFound('Merge not found')
    if (m.undone_at) throw badRequest('This merge was already undone')
    const exists = (await tx.query('SELECT 1 FROM candidates WHERE id = $1', [m.merged_id])).rows.length > 0
    if (!exists) throw badRequest('The merged record no longer exists, so the merge cannot be undone')
    const s = m.snapshot
    for (const t of ID_TABLES) { const ids = s.moved[t]; if (ids?.length) await tx.query(`UPDATE ${t} SET candidate_id = $1 WHERE id = ANY($2::${BIGINT_ID_TABLES.has(t) ? 'bigint' : 'uuid'}[]) AND candidate_id = $3`, [m.merged_id, ids, m.primary_id]) }
    if (s.demotedResumes.length) await tx.query('UPDATE resumes SET is_current = true WHERE id = ANY($1::uuid[])', [s.demotedResumes])
    if (s.skills.length) await tx.query(`INSERT INTO candidate_skills (candidate_id, skill, original, kind, source, confidence) SELECT $1, skill, original, kind, source, confidence FROM candidate_skills WHERE candidate_id = $2 AND skill = ANY($3::text[]) ON CONFLICT DO NOTHING`, [m.merged_id, m.primary_id, s.skills])
    if (s.skills.length) await tx.query('DELETE FROM candidate_skills WHERE candidate_id = $1 AND skill = ANY($2::text[])', [m.primary_id, s.skills])
    if (s.tags.length) { await tx.query(`INSERT INTO candidate_tags (candidate_id, tag) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`, [m.merged_id, s.tags]); await tx.query('DELETE FROM candidate_tags WHERE candidate_id = $1 AND tag = ANY($2::text[])', [m.primary_id, s.tags]) }
    if (s.pools.length) { await tx.query(`INSERT INTO talent_pool_members (pool_id, candidate_id) SELECT unnest($2::uuid[]), $1 ON CONFLICT DO NOTHING`, [m.merged_id, s.pools]); await tx.query('DELETE FROM talent_pool_members WHERE candidate_id = $1 AND pool_id = ANY($2::uuid[])', [m.primary_id, s.pools]) }
    for (const k of s.filled) {
      await tx.query(`UPDATE candidates SET ${k} = NULL WHERE id = $1`, [m.primary_id])
      await tx.query('INSERT INTO candidate_field_history (candidate_id, field, old_value, new_value, reason, changed_by) VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6)', [m.primary_id, k, JSON.stringify(s.candidate[k] ?? null), JSON.stringify(null), 'merge undone', adminId])
    }
    if (s.attribution) {
      await tx.query('UPDATE candidates SET sourced_by = $2, sourced_at = $3, acquisition_channel = $4, referral_link_id = $5 WHERE id = $1', [m.primary_id, s.attribution.sourced_by, s.attribution.sourced_at, s.attribution.acquisition_channel, s.attribution.referral_link_id])
      await tx.query('INSERT INTO attribution_history (candidate_id, field, kind, from_value, to_value, reason, changed_by) VALUES ($1, $2, $3, $4, $5, $6, $7)', [m.primary_id, 'sourced_by', 'merge', null, s.attribution.sourced_by, 'merge undone: previous ownership restored', adminId])
    }
    for (const id of [m.primary_id, m.merged_id]) await tx.query(`UPDATE candidates SET skills = ARRAY(SELECT skill FROM candidate_skills WHERE candidate_id = $1 ORDER BY skill), updated_at = now() WHERE id = $1`, [id])
    await tx.query(`UPDATE candidates SET merged_into = NULL, archived_at = NULL, candidate_status = $2, updated_at = now() WHERE id = $1`, [m.merged_id, (s.candidate.candidate_status as string) ?? 'new'])
    if (s.duplicateRowIds.length) await tx.query(`UPDATE candidate_duplicates SET status = 'pending', resolved_by = NULL, resolved_at = NULL WHERE id = ANY($1::uuid[])`, [s.duplicateRowIds])
    await tx.query('UPDATE candidate_merges SET undone_at = now(), undone_by = $2 WHERE id = $1', [mergeId, adminId])
    await tx.query('INSERT INTO candidate_status_history (candidate_id, from_status, to_status, note, changed_by) VALUES ($1, $2, $3, $4, $5)', [m.merged_id, 'archived', (s.candidate.candidate_status as string) ?? 'new', 'merge undone', adminId])
    return { primaryId: m.primary_id, mergedId: m.merged_id }
  })
  await logActivity(pool, { actorType: 'admin', actorId: adminId, action: 'talent.merge_undone', entityType: 'candidate', entityId: out.primaryId, details: { mergeId, mergedId: out.mergedId } })
  return out
}

export async function listMerges(db: Queryable, limit = 50) {
  return (await db.query(
    `SELECT m.id, m.primary_id, m.merged_id, m.created_at, m.undone_at, u.name AS merged_by, p.full_name AS primary_name, p.reference AS primary_reference, m.snapshot->'candidate'->>'full_name' AS merged_name, m.snapshot->'candidate'->>'reference' AS merged_reference
     FROM candidate_merges m JOIN candidates p ON p.id = m.primary_id LEFT JOIN admin_users u ON u.id = m.merged_by ORDER BY m.created_at DESC LIMIT $1`, [limit])).rows
}
