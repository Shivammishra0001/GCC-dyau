import { z } from 'zod'
import type { Queryable } from '../../db/pool.js'
import { conflict, notFound } from '../../lib/errors.js'
import { logActivity } from '../activity.js'

/**
 * Client master data (BUSINESS_RULES R3/R6 context): one client, many regional entities and contacts. Clients are not
 * bound to a GCC legal entity — contracts and projects are, and carry the entity scope.
 */
export const CLIENT_STATUSES = ['prospect', 'active', 'on_hold', 'inactive'] as const
export const CONTACT_ROLES = ['authorized', 'billing', 'hiring_manager', 'timesheet_approver', 'executive'] as const
const opt = (n: number) => z.string().trim().max(n).nullish()
const iso2 = z.string().trim().length(2).transform((s) => s.toUpperCase())
const iso3 = z.string().trim().length(3).transform((s) => s.toUpperCase())

export const clientInput = z.object({
  name: z.string().trim().min(2).max(160),
  corporateGroup: opt(160),
  industry: opt(80),
  region: opt(60),
  country: iso2.nullish(),
  state: opt(80),
  city: opt(80),
  billingAddress: opt(400),
  website: z.string().trim().url().max(200).nullish().or(z.literal('')),
  taxId: opt(40),
  registrationNo: opt(60),
  paymentTermsDays: z.number().int().min(0).max(365).default(30),
  currency: iso3.default('INR'),
  status: z.enum(CLIENT_STATUSES).default('active'),
  ownerId: z.string().uuid().nullish(),
  notes: opt(4000),
})
export type ClientInput = z.infer<typeof clientInput>

export const clientEntityInput = z.object({
  name: z.string().trim().min(2).max(160),
  country: iso2.nullish(),
  state: opt(80),
  city: opt(80),
  address: opt(400),
  taxId: opt(40),
  registrationNo: opt(60),
  currency: iso3.nullish(),
  isBillingDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
})
export const clientContactInput = z.object({
  clientEntityId: z.string().uuid().nullish(),
  name: z.string().trim().min(2).max(120),
  title: opt(120),
  email: z.string().trim().email().max(200).nullish().or(z.literal('')),
  phone: opt(40),
  roles: z.array(z.enum(CONTACT_ROLES)).max(5).default([]),
  isPrimary: z.boolean().default(false),
  isActive: z.boolean().default(true),
})

const clientCols = `c.id, c.reference, c.name, c.corporate_group, c.industry, c.region, c.country, c.state, c.city, c.billing_address, c.website, c.tax_id, c.registration_no,
  c.payment_terms_days, c.currency, c.status, c.owner_id, c.employer_enquiry_id, c.notes, c.created_at, c.updated_at, o.name AS owner_name,
  (SELECT count(*) FROM client_entities e WHERE e.client_id = c.id AND e.is_active)::int AS entities,
  (SELECT count(*) FROM client_contacts k WHERE k.client_id = c.id AND k.is_active)::int AS contacts,
  (SELECT count(*) FROM contracts x WHERE x.client_id = c.id AND x.status = 'active')::int AS active_contracts,
  (SELECT count(*) FROM projects p WHERE p.client_id = c.id AND p.status IN ('planned','active'))::int AS open_projects,
  (SELECT count(*) FROM jobs j WHERE j.client_id = c.id AND j.status = 'published')::int AS open_requirements`
const clientFrom = 'FROM clients c LEFT JOIN admin_users o ON o.id = c.owner_id'

export async function listClients(db: Queryable, f: { q?: string; status?: string; page: number; limit: number }) {
  const where: string[] = []; const params: unknown[] = []
  if (f.q) { params.push(`%${f.q}%`); where.push(`(c.name ILIKE $${params.length} OR c.reference ILIKE $${params.length} OR c.corporate_group ILIKE $${params.length} OR c.city ILIKE $${params.length})`) }
  if (f.status) { params.push(f.status); where.push(`c.status = $${params.length}`) }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = await db.query<{ count: string }>(`SELECT count(*) FROM clients c ${w}`, params)
  params.push(f.limit, (f.page - 1) * f.limit)
  const rows = await db.query(`SELECT ${clientCols} ${clientFrom} ${w} ORDER BY c.status = 'active' DESC, c.name LIMIT $${params.length - 1} OFFSET $${params.length}`, params)
  return { items: rows.rows, total: Number(total.rows[0].count) }
}

export async function getClient(db: Queryable, id: string) {
  const r = await db.query(`SELECT ${clientCols} ${clientFrom} WHERE c.id = $1`, [id])
  if (!r.rows[0]) throw notFound('Client not found')
  const [entities, contacts] = await Promise.all([
    db.query('SELECT * FROM client_entities WHERE client_id = $1 ORDER BY is_billing_default DESC, name', [id]),
    db.query('SELECT k.*, e.name AS entity_name FROM client_contacts k LEFT JOIN client_entities e ON e.id = k.client_entity_id WHERE k.client_id = $1 ORDER BY k.is_primary DESC, k.name', [id]),
  ])
  return { ...r.rows[0], entities: entities.rows, contacts: contacts.rows }
}

const clientValues = (i: ClientInput) => [i.name, i.corporateGroup ?? null, i.industry ?? null, i.region ?? null, i.country ?? null, i.state ?? null, i.city ?? null, i.billingAddress ?? null, i.website || null, i.taxId ?? null, i.registrationNo ?? null, i.paymentTermsDays, i.currency, i.status, i.ownerId ?? null, i.notes ?? null]

export async function createClient(db: Queryable, i: ClientInput, adminId: string, enquiryId?: string | null) {
  const dup = await db.query('SELECT reference FROM clients WHERE lower(name) = lower($1)', [i.name])
  if (dup.rows[0]) throw conflict(`A client named "${i.name}" already exists (${dup.rows[0].reference}).`)
  const r = await db.query<{ id: string }>(
    `INSERT INTO clients (name, corporate_group, industry, region, country, state, city, billing_address, website, tax_id, registration_no, payment_terms_days, currency, status, owner_id, notes, employer_enquiry_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`, [...clientValues(i), enquiryId ?? null, adminId])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'client.created', entityType: 'client', entityId: r.rows[0].id, details: { name: i.name, fromEnquiry: enquiryId ?? null } })
  return getClient(db, r.rows[0].id)
}

export async function updateClient(db: Queryable, id: string, i: ClientInput, adminId: string) {
  await getClient(db, id)
  const dup = await db.query('SELECT 1 FROM clients WHERE lower(name) = lower($1) AND id <> $2', [i.name, id])
  if (dup.rows[0]) throw conflict(`A client named "${i.name}" already exists.`)
  await db.query(
    `UPDATE clients SET name=$2, corporate_group=$3, industry=$4, region=$5, country=$6, state=$7, city=$8, billing_address=$9, website=$10, tax_id=$11, registration_no=$12, payment_terms_days=$13, currency=$14, status=$15, owner_id=$16, notes=$17, updated_at=now() WHERE id=$1`,
    [id, ...clientValues(i)])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'client.updated', entityType: 'client', entityId: id, details: { name: i.name, status: i.status } })
  return getClient(db, id)
}

/** Turns an employer enquiry (public "Hire talent" form) into a client record — reuse, not re-entry. */
export async function createClientFromEnquiry(db: Queryable, enquiryId: string, adminId: string) {
  const e = (await db.query<{ id: string; company: string; name: string; email: string; phone: string | null; location: string | null; roles: string; details: string | null }>('SELECT * FROM employer_enquiries WHERE id = $1', [enquiryId])).rows[0]
  if (!e) throw notFound('Enquiry not found')
  const existing = await db.query<{ id: string }>('SELECT id FROM clients WHERE employer_enquiry_id = $1 OR lower(name) = lower($2)', [enquiryId, e.company])
  if (existing.rows[0]) throw conflict('A client already exists for this enquiry.')
  const client = await createClient(db, clientInput.parse({ name: e.company, city: e.location ?? undefined, status: 'prospect', notes: [`From enquiry: ${e.roles}`, e.details].filter(Boolean).join('\n') }), adminId, enquiryId)
  await db.query(`INSERT INTO client_contacts (client_id, name, email, phone, roles, is_primary) VALUES ($1,$2,$3,$4,'{authorized}',true)`, [client.id, e.name, e.email, e.phone ?? null])
  await db.query(`UPDATE employer_enquiries SET status = 'in_progress', updated_at = now() WHERE id = $1 AND status = 'new'`, [enquiryId])
  return getClient(db, client.id)
}

export async function upsertClientEntity(db: Queryable, clientId: string, i: z.infer<typeof clientEntityInput>, adminId: string, id?: string) {
  await getClient(db, clientId)
  if (i.isBillingDefault) await db.query('UPDATE client_entities SET is_billing_default = false WHERE client_id = $1', [clientId])
  const vals = [clientId, i.name, i.country ?? null, i.state ?? null, i.city ?? null, i.address ?? null, i.taxId ?? null, i.registrationNo ?? null, i.currency ?? null, i.isBillingDefault, i.isActive]
  const r = id
    ? await db.query<{ id: string }>(`UPDATE client_entities SET name=$2, country=$3, state=$4, city=$5, address=$6, tax_id=$7, registration_no=$8, currency=$9, is_billing_default=$10, is_active=$11, updated_at=now() WHERE client_id=$1 AND id=$12 RETURNING id`, [...vals, id])
    : await db.query<{ id: string }>(`INSERT INTO client_entities (client_id, name, country, state, city, address, tax_id, registration_no, currency, is_billing_default, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, vals)
  if (!r.rows[0]) throw notFound('Client entity not found')
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: id ? 'client.entity_updated' : 'client.entity_created', entityType: 'client', entityId: clientId, details: { entity: i.name } })
  return (await db.query('SELECT * FROM client_entities WHERE id = $1', [r.rows[0].id])).rows[0]
}

export async function upsertClientContact(db: Queryable, clientId: string, i: z.infer<typeof clientContactInput>, adminId: string, id?: string) {
  await getClient(db, clientId)
  if (i.isPrimary) await db.query('UPDATE client_contacts SET is_primary = false WHERE client_id = $1', [clientId])
  const vals = [clientId, i.clientEntityId ?? null, i.name, i.title ?? null, i.email || null, i.phone ?? null, i.roles, i.isPrimary, i.isActive]
  const r = id
    ? await db.query<{ id: string }>(`UPDATE client_contacts SET client_entity_id=$2, name=$3, title=$4, email=$5, phone=$6, roles=$7, is_primary=$8, is_active=$9, updated_at=now() WHERE client_id=$1 AND id=$10 RETURNING id`, [...vals, id])
    : await db.query<{ id: string }>(`INSERT INTO client_contacts (client_id, client_entity_id, name, title, email, phone, roles, is_primary, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, vals)
  if (!r.rows[0]) throw notFound('Contact not found')
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: id ? 'client.contact_updated' : 'client.contact_created', entityType: 'client', entityId: clientId, details: { contact: i.name, roles: i.roles } })
  return (await db.query('SELECT k.*, e.name AS entity_name FROM client_contacts k LEFT JOIN client_entities e ON e.id = k.client_entity_id WHERE k.id = $1', [r.rows[0].id])).rows[0]
}

/** Lightweight options for selects (jobs editor, projects, contracts). */
export async function clientOptions(db: Queryable) {
  return (await db.query<{ id: string; name: string; reference: string; status: string; currency: string }>(`SELECT id, name, reference, status, currency FROM clients WHERE status <> 'inactive' ORDER BY name`)).rows
}
