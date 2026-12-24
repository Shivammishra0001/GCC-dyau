import { z } from 'zod'
import type { Queryable } from '../../db/pool.js'
import { badRequest, conflict, notFound } from '../../lib/errors.js'
import { patchSchema } from '../../lib/zod.js'
import { logActivity } from '../activity.js'
import { ENGAGEMENT_TYPES } from '../attribution/attribution.js'
import { scopeClause } from '../org.js'

/** Project master records (brief §13). Assignments of employees arrive with Phase 4; this is the record they attach to. */
export const PROJECT_STATUSES = ['planned', 'active', 'on_hold', 'completed', 'cancelled'] as const
const opt = (n: number) => z.string().trim().max(n).nullish()
const date = z.string().date()

const projectBase = z.object({
  name: z.string().trim().min(2).max(160),
  clientId: z.string().uuid(),
  clientEntityId: z.string().uuid().nullish(),
  legalEntityId: z.string().uuid(),
  contractId: z.string().uuid().nullish(),
  purchaseOrderId: z.string().uuid().nullish(),
  projectManagerId: z.string().uuid().nullish(),
  region: opt(60),
  country: z.string().trim().length(2).transform((s) => s.toUpperCase()).nullish(),
  state: opt(80),
  city: opt(80),
  workLocation: opt(200),
  workMode: z.enum(['on_site', 'remote', 'hybrid']).nullish(),
  engagementType: z.enum(ENGAGEMENT_TYPES),
  currency: z.string().trim().length(3).transform((s) => s.toUpperCase()),
  holidayCalendar: opt(40),
  startDate: date.nullish(),
  endDate: date.nullish(),
  status: z.enum(PROJECT_STATUSES).default('planned'),
  notes: opt(4000),
})
export const projectInput = projectBase.refine((p) => !p.startDate || !p.endDate || p.endDate >= p.startDate, { message: 'End date must not be before the start date', path: ['endDate'] })
export const projectPatch = patchSchema(projectBase)
export type ProjectInput = z.infer<typeof projectBase>

const cols = `p.*, c.name AS client_name, c.reference AS client_reference, ce.name AS client_entity_name, le.code AS legal_entity_code, le.name AS legal_entity_name,
  x.reference AS contract_reference, x.title AS contract_title, o.po_number, pm.name AS project_manager_name,
  (SELECT count(*) FROM jobs j WHERE j.project_id = p.id AND j.status = 'published')::int AS open_requirements`
const from = `FROM projects p JOIN clients c ON c.id = p.client_id LEFT JOIN client_entities ce ON ce.id = p.client_entity_id JOIN legal_entities le ON le.id = p.legal_entity_id
  LEFT JOIN contracts x ON x.id = p.contract_id LEFT JOIN purchase_orders o ON o.id = p.purchase_order_id LEFT JOIN admin_users pm ON pm.id = p.project_manager_id`

export async function listProjects(db: Queryable, f: { q?: string; clientId?: string; status?: string; managerId?: string; page: number; limit: number }, scope?: string[]) {
  const params: unknown[] = []
  const where = [scopeClause('p.legal_entity_id', scope, params)]
  if (f.q) { params.push(`%${f.q}%`); where.push(`(p.name ILIKE $${params.length} OR p.reference ILIKE $${params.length} OR c.name ILIKE $${params.length})`) }
  if (f.clientId) { params.push(f.clientId); where.push(`p.client_id = $${params.length}`) }
  if (f.status) { params.push(f.status); where.push(`p.status = $${params.length}`) }
  if (f.managerId) { params.push(f.managerId); where.push(`p.project_manager_id = $${params.length}`) }
  const w = `WHERE ${where.join(' AND ')}`
  const total = await db.query<{ count: string }>(`SELECT count(*) ${from} ${w}`, params)
  params.push(f.limit, (f.page - 1) * f.limit)
  const rows = await db.query(`SELECT ${cols} ${from} ${w} ORDER BY p.status IN ('active','planned') DESC, p.start_date DESC NULLS LAST, p.name LIMIT $${params.length - 1} OFFSET $${params.length}`, params)
  return { items: rows.rows, total: Number(total.rows[0].count) }
}

export async function getProject(db: Queryable, id: string, scope?: string[]) {
  const params: unknown[] = [id]
  const r = await db.query(`SELECT ${cols} ${from} WHERE p.id = $1 AND ${scopeClause('p.legal_entity_id', scope, params)}`, params)
  if (!r.rows[0]) throw notFound('Project not found')
  return r.rows[0]
}

async function checkLinks(db: Queryable, i: ProjectInput, scope?: string[]) {
  const le = await db.query<{ is_active: boolean }>('SELECT is_active FROM legal_entities WHERE id = $1', [i.legalEntityId])
  if (!le.rows[0] || (scope?.length && !scope.includes(i.legalEntityId))) throw notFound('Legal entity not found')
  if (!le.rows[0].is_active) throw badRequest('That legal entity is inactive.')
  if (!(await db.query('SELECT 1 FROM clients WHERE id = $1', [i.clientId])).rows[0]) throw notFound('Client not found')
  if (i.clientEntityId && !(await db.query('SELECT 1 FROM client_entities WHERE id = $1 AND client_id = $2', [i.clientEntityId, i.clientId])).rows[0]) throw badRequest('That client entity belongs to a different client.')
  if (i.contractId && !(await db.query('SELECT 1 FROM contracts WHERE id = $1 AND client_id = $2', [i.contractId, i.clientId])).rows[0]) throw badRequest('That contract belongs to a different client.')
  if (i.purchaseOrderId && !(await db.query('SELECT 1 FROM purchase_orders WHERE id = $1 AND client_id = $2', [i.purchaseOrderId, i.clientId])).rows[0]) throw badRequest('That purchase order belongs to a different client.')
}

const values = (i: ProjectInput) => [i.name, i.clientId, i.clientEntityId ?? null, i.legalEntityId, i.contractId ?? null, i.purchaseOrderId ?? null, i.projectManagerId ?? null, i.region ?? null, i.country ?? null, i.state ?? null, i.city ?? null, i.workLocation ?? null, i.workMode ?? null, i.engagementType, i.currency, i.holidayCalendar ?? null, i.startDate ?? null, i.endDate ?? null, i.status, i.notes ?? null]

export async function createProject(db: Queryable, i: ProjectInput, adminId: string, scope?: string[]) {
  await checkLinks(db, i, scope)
  const dup = await db.query('SELECT 1 FROM projects WHERE client_id = $1 AND lower(name) = lower($2) AND status NOT IN (\'completed\',\'cancelled\')', [i.clientId, i.name])
  if (dup.rows[0]) throw conflict(`This client already has an open project named "${i.name}".`)
  const r = await db.query<{ id: string }>(
    `INSERT INTO projects (name, client_id, client_entity_id, legal_entity_id, contract_id, purchase_order_id, project_manager_id, region, country, state, city, work_location, work_mode, engagement_type, currency, holiday_calendar, start_date, end_date, status, notes, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING id`, [...values(i), adminId])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'project.created', entityType: 'project', entityId: r.rows[0].id, details: { name: i.name, clientId: i.clientId, engagementType: i.engagementType } })
  return getProject(db, r.rows[0].id, scope)
}

export async function updateProject(db: Queryable, id: string, patch: Partial<ProjectInput>, adminId: string, scope?: string[]) {
  const cur = await getProject(db, id, scope) as Record<string, unknown>
  const current: ProjectInput = {
    name: cur.name as string, clientId: cur.client_id as string, clientEntityId: cur.client_entity_id as string | null, legalEntityId: cur.legal_entity_id as string, contractId: cur.contract_id as string | null, purchaseOrderId: cur.purchase_order_id as string | null,
    projectManagerId: cur.project_manager_id as string | null, region: cur.region as string | null, country: cur.country as string | null, state: cur.state as string | null, city: cur.city as string | null, workLocation: cur.work_location as string | null,
    workMode: cur.work_mode as ProjectInput['workMode'], engagementType: cur.engagement_type as ProjectInput['engagementType'], currency: cur.currency as string, holidayCalendar: cur.holiday_calendar as string | null,
    startDate: dateStr(cur.start_date), endDate: dateStr(cur.end_date), status: cur.status as ProjectInput['status'], notes: cur.notes as string | null,
  }
  const next = projectInput.parse({ ...current, ...patch })
  await checkLinks(db, next, scope)
  await db.query(
    `UPDATE projects SET name=$2, client_id=$3, client_entity_id=$4, legal_entity_id=$5, contract_id=$6, purchase_order_id=$7, project_manager_id=$8, region=$9, country=$10, state=$11, city=$12, work_location=$13, work_mode=$14, engagement_type=$15, currency=$16, holiday_calendar=$17, start_date=$18, end_date=$19, status=$20, notes=$21, updated_at=now() WHERE id=$1`,
    [id, ...values(next)])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'project.updated', entityType: 'project', entityId: id, details: { changed: Object.keys(patch) } })
  return getProject(db, id, scope)
}
const dateStr = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10))

export async function projectOptions(db: Queryable, scope?: string[]) {
  const params: unknown[] = []
  return (await db.query<{ id: string; name: string; reference: string; client_id: string; status: string }>(`SELECT id, name, reference, client_id, status FROM projects p WHERE status IN ('planned','active','on_hold') AND ${scopeClause('p.legal_entity_id', scope, params)} ORDER BY name`, params)).rows
}
