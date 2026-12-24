import { z } from 'zod'
import type { Queryable } from '../db/pool.js'
import { conflict, notFound } from '../lib/errors.js'
import { logActivity } from './activity.js'

/** GCC's own legal entities (contracting / employing companies). Clients are a separate domain (Phase 3). */
export const legalEntityInput = z.object({
  code: z.string().trim().min(2).max(12).regex(/^[A-Z0-9-]+$/, 'Use capital letters, digits and hyphens, e.g. DY-IN'),
  name: z.string().trim().min(2).max(160),
  country: z.string().trim().length(2).transform((s) => s.toUpperCase()),
  state: z.string().trim().max(80).nullish(),
  city: z.string().trim().max(80).nullish(),
  address: z.string().trim().max(400).nullish(),
  taxId: z.string().trim().max(40).nullish(),
  registrationNo: z.string().trim().max(60).nullish(),
  currency: z.string().trim().length(3).transform((s) => s.toUpperCase()),
  timezone: z.string().trim().min(3).max(60).default('Asia/Kolkata'),
  isActive: z.boolean().default(true),
})
export type LegalEntityInput = z.infer<typeof legalEntityInput>

const cols = 'id, code, name, country, state, city, address, tax_id, registration_no, currency, timezone, is_active, created_at, updated_at'

export async function listLegalEntities(db: Queryable, opts: { includeInactive?: boolean } = {}) {
  const r = await db.query(`SELECT ${cols}, (SELECT count(*) FROM user_entity_scopes s WHERE s.legal_entity_id = e.id)::int AS scoped_users FROM legal_entities e ${opts.includeInactive ? '' : 'WHERE is_active'} ORDER BY code`)
  return r.rows
}

export async function getLegalEntity(db: Queryable, id: string) {
  const r = await db.query(`SELECT ${cols} FROM legal_entities WHERE id = $1`, [id])
  if (!r.rows[0]) throw notFound('Legal entity not found')
  return r.rows[0]
}

export async function createLegalEntity(db: Queryable, i: LegalEntityInput, adminId: string) {
  const dup = await db.query('SELECT 1 FROM legal_entities WHERE code = $1', [i.code])
  if (dup.rows.length) throw conflict(`An entity with code ${i.code} already exists.`)
  const r = await db.query<{ id: string }>(
    `INSERT INTO legal_entities (code, name, country, state, city, address, tax_id, registration_no, currency, timezone, is_active, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [i.code, i.name, i.country, i.state ?? null, i.city ?? null, i.address ?? null, i.taxId ?? null, i.registrationNo ?? null, i.currency, i.timezone, i.isActive, adminId])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'org.entity_created', entityType: 'legal_entity', entityId: r.rows[0].id, details: { code: i.code, name: i.name } })
  return getLegalEntity(db, r.rows[0].id)
}

export async function updateLegalEntity(db: Queryable, id: string, i: Partial<LegalEntityInput>, adminId: string) {
  await getLegalEntity(db, id)
  if (i.code) {
    const dup = await db.query('SELECT 1 FROM legal_entities WHERE code = $1 AND id <> $2', [i.code, id])
    if (dup.rows.length) throw conflict(`An entity with code ${i.code} already exists.`)
  }
  await db.query(
    `UPDATE legal_entities SET code = COALESCE($2, code), name = COALESCE($3, name), country = COALESCE($4, country), state = COALESCE($5, state), city = COALESCE($6, city),
       address = COALESCE($7, address), tax_id = COALESCE($8, tax_id), registration_no = COALESCE($9, registration_no), currency = COALESCE($10, currency), timezone = COALESCE($11, timezone),
       is_active = COALESCE($12, is_active), updated_at = now() WHERE id = $1`,
    [id, i.code ?? null, i.name ?? null, i.country ?? null, i.state ?? null, i.city ?? null, i.address ?? null, i.taxId ?? null, i.registrationNo ?? null, i.currency ?? null, i.timezone ?? null, i.isActive ?? null])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'org.entity_updated', entityType: 'legal_entity', entityId: id, details: i })
  return getLegalEntity(db, id)
}

/** Replace a user's entity scope (empty list = unrestricted). */
export async function setUserScopes(db: Queryable, userId: string, entityIds: string[], adminId: string) {
  const u = await db.query('SELECT 1 FROM admin_users WHERE id = $1', [userId])
  if (!u.rows[0]) throw notFound('Member not found')
  if (entityIds.length) {
    const found = await db.query<{ count: string }>('SELECT count(*) FROM legal_entities WHERE id = ANY($1::uuid[])', [entityIds])
    if (Number(found.rows[0].count) !== new Set(entityIds).size) throw notFound('One of the entities does not exist')
  }
  await db.query('DELETE FROM user_entity_scopes WHERE user_id = $1', [userId])
  for (const e of new Set(entityIds)) await db.query('INSERT INTO user_entity_scopes (user_id, legal_entity_id, granted_by) VALUES ($1,$2,$3)', [userId, e, adminId])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'org.scope_set', entityType: 'admin_user', entityId: userId, details: { entities: entityIds } })
  return entityIds
}

/** SQL fragment helper for later phases: restrict entity-bearing rows to the session scope (empty scope = no restriction). */
export function scopeClause(column: string, scope: string[] | undefined, params: unknown[]): string {
  if (!scope || scope.length === 0) return 'TRUE'
  params.push(scope)
  return `${column} = ANY($${params.length}::uuid[])`
}
