import { z } from 'zod'
import type { Db, Queryable } from '../../db/pool.js'
import { withTransaction } from '../../db/pool.js'
import { badRequest, conflict, notFound } from '../../lib/errors.js'
import { fromMinor, toMinor } from '../../lib/money.js'
import { patchSchema } from '../../lib/zod.js'
import { logActivity } from '../activity.js'
import { ENGAGEMENT_TYPES } from '../attribution/attribution.js'
import { scopeClause } from '../org.js'

/**
 * Contracts, effective-dated rate cards and purchase orders (brief §10–11, BUSINESS_RULES R3/R6).
 * Historical commercial terms are never overwritten: an amendment is a new contract row; a new rate card closes the
 * previous one with `effective_to`. Everything is anchored to a GCC legal entity, which carries the user scope.
 */
export const CONTRACT_KINDS = ['msa', 'sow', 'amendment', 'nda', 'other'] as const
export const CONTRACT_STATUSES = ['draft', 'active', 'expired', 'terminated', 'renewed'] as const
export const BILLING_CYCLES = ['weekly', 'fortnightly', 'monthly', 'milestone', 'on_placement'] as const
export const RATE_UNITS = ['hour', 'day', 'month', 'milestone', 'placement'] as const
export const PO_STATUSES = ['open', 'exhausted', 'closed', 'cancelled'] as const
const opt = (n: number) => z.string().trim().max(n).nullish()
const date = z.string().date()
const iso3 = z.string().trim().length(3).transform((s) => s.toUpperCase())
/** decimal amount as typed ("1250.50"); converted to minor units with the row's currency */
const amount = z.union([z.string().trim().regex(/^\d+(\.\d+)?$/), z.number().nonnegative()])

const contractBase = z.object({
  clientId: z.string().uuid(),
  clientEntityId: z.string().uuid().nullish(),
  legalEntityId: z.string().uuid(),
  parentId: z.string().uuid().nullish(),
  kind: z.enum(CONTRACT_KINDS),
  title: z.string().trim().min(2).max(200),
  externalReference: opt(80),
  status: z.enum(CONTRACT_STATUSES).default('draft'),
  engagementType: z.enum(ENGAGEMENT_TYPES).nullish(),
  startDate: date.nullish(),
  endDate: date.nullish(),
  autoRenew: z.boolean().default(false),
  renewalNoticeDays: z.number().int().min(0).max(365).default(60),
  currency: iso3,
  paymentTermsDays: z.number().int().min(0).max(365).nullish(),
  billingCycle: z.enum(BILLING_CYCLES).nullish(),
  timesheetRequired: z.boolean().default(true),
  leaveBillable: z.boolean().default(false),
  overtimePolicy: opt(400),
  placementFeePercent: z.number().min(0).max(100).nullish(),
  placementFee: amount.nullish(),
  guaranteeDays: z.number().int().min(0).max(730).nullish(),
  commercialTerms: opt(8000),
  notes: opt(4000),
})
const datesInOrder = (c: { startDate?: string | null; endDate?: string | null }) => !c.startDate || !c.endDate || c.endDate >= c.startDate
export const contractInput = contractBase.refine(datesInOrder, { message: 'End date must not be before the start date', path: ['endDate'] })
export const contractPatch = patchSchema(contractBase)
export type ContractInput = z.infer<typeof contractBase>

export const rateCardInput = z.object({
  name: z.string().trim().min(2).max(120),
  effectiveFrom: date,
  currency: iso3.optional(),
  notes: opt(2000),
  lines: z.array(z.object({
    roleTitle: z.string().trim().min(2).max(120),
    level: opt(60),
    location: opt(120),
    unit: z.enum(RATE_UNITS),
    billRate: amount,
    costRate: amount.nullish(),
    overtimeMultiplier: z.number().min(1).max(5).nullish(),
    notes: opt(400),
  })).min(1).max(200),
})
export type RateCardInput = z.infer<typeof rateCardInput>

export const purchaseOrderInput = z.object({
  clientId: z.string().uuid(),
  contractId: z.string().uuid().nullish(),
  poNumber: z.string().trim().min(1).max(80),
  amount,
  currency: iso3,
  startDate: date.nullish(),
  endDate: date.nullish(),
  status: z.enum(PO_STATUSES).default('open'),
  alertThresholdPercent: z.number().int().min(1).max(100).default(80),
  notes: opt(2000),
})
export type PurchaseOrderInput = z.infer<typeof purchaseOrderInput>

const contractCols = `x.id, x.reference, x.client_id, x.client_entity_id, x.legal_entity_id, x.parent_id, x.kind, x.title, x.external_reference, x.status, x.engagement_type, x.start_date, x.end_date,
  x.auto_renew, x.renewal_notice_days, x.currency, x.payment_terms_days, x.billing_cycle, x.timesheet_required, x.leave_billable, x.overtime_policy, x.placement_fee_percent, x.placement_fee_minor,
  x.guarantee_days, x.commercial_terms, x.notes, x.document_name, x.created_at, x.updated_at,
  c.name AS client_name, c.reference AS client_reference, ce.name AS client_entity_name, le.code AS legal_entity_code, le.name AS legal_entity_name, p.reference AS parent_reference, p.title AS parent_title,
  (SELECT count(*) FROM rate_cards r WHERE r.contract_id = x.id AND r.status = 'active')::int AS active_rate_cards,
  (SELECT count(*) FROM purchase_orders o WHERE o.contract_id = x.id AND o.status = 'open')::int AS open_pos,
  (SELECT count(*) FROM contracts ch WHERE ch.parent_id = x.id)::int AS children`
const contractFrom = `FROM contracts x JOIN clients c ON c.id = x.client_id LEFT JOIN client_entities ce ON ce.id = x.client_entity_id JOIN legal_entities le ON le.id = x.legal_entity_id LEFT JOIN contracts p ON p.id = x.parent_id`

export async function listContracts(db: Queryable, f: { clientId?: string; status?: string; kind?: string; expiringDays?: number; page: number; limit: number }, scope?: string[]) {
  const params: unknown[] = []
  const where = [scopeClause('x.legal_entity_id', scope, params)]
  if (f.clientId) { params.push(f.clientId); where.push(`x.client_id = $${params.length}`) }
  if (f.status) { params.push(f.status); where.push(`x.status = $${params.length}`) }
  if (f.kind) { params.push(f.kind); where.push(`x.kind = $${params.length}`) }
  if (f.expiringDays != null) { params.push(f.expiringDays); where.push(`x.status = 'active' AND x.end_date IS NOT NULL AND x.end_date <= current_date + ($${params.length} || ' days')::interval`) }
  const w = `WHERE ${where.join(' AND ')}`
  const total = await db.query<{ count: string }>(`SELECT count(*) ${contractFrom} ${w}`, params)
  params.push(f.limit, (f.page - 1) * f.limit)
  const rows = await db.query(`SELECT ${contractCols} ${contractFrom} ${w} ORDER BY x.status = 'active' DESC, x.end_date NULLS LAST, x.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params)
  return { items: rows.rows, total: Number(total.rows[0].count) }
}

export async function getContract(db: Queryable, id: string, scope?: string[]) {
  const params: unknown[] = [id]
  const r = await db.query(`SELECT ${contractCols} ${contractFrom} WHERE x.id = $1 AND ${scopeClause('x.legal_entity_id', scope, params)}`, params)
  if (!r.rows[0]) throw notFound('Contract not found')
  const [cards, pos] = await Promise.all([
    db.query('SELECT * FROM rate_cards WHERE contract_id = $1 ORDER BY version DESC', [id]),
    db.query('SELECT * FROM purchase_orders WHERE contract_id = $1 ORDER BY created_at DESC', [id]),
  ])
  const lines = cards.rows.length ? (await db.query('SELECT * FROM rate_card_lines WHERE rate_card_id = ANY($1::uuid[]) ORDER BY position', [cards.rows.map((c) => c.id)])).rows : []
  return { ...r.rows[0], rateCards: cards.rows.map((c) => ({ ...c, lines: lines.filter((l) => l.rate_card_id === c.id) })), purchaseOrders: pos.rows }
}

async function assertScoped(db: Queryable, legalEntityId: string, scope?: string[]) {
  const e = await db.query<{ is_active: boolean }>('SELECT is_active FROM legal_entities WHERE id = $1', [legalEntityId])
  if (!e.rows[0]) throw notFound('Legal entity not found')
  if (!e.rows[0].is_active) throw badRequest('That legal entity is inactive.')
  if (scope?.length && !scope.includes(legalEntityId)) throw notFound('Legal entity not found')
}

const contractValues = (i: ContractInput) => [
  i.clientId, i.clientEntityId ?? null, i.legalEntityId, i.parentId ?? null, i.kind, i.title, i.externalReference ?? null, i.status, i.engagementType ?? null, i.startDate ?? null, i.endDate ?? null,
  i.autoRenew, i.renewalNoticeDays, i.currency, i.paymentTermsDays ?? null, i.billingCycle ?? null, i.timesheetRequired, i.leaveBillable, i.overtimePolicy ?? null,
  i.placementFeePercent ?? null, i.placementFee != null ? toMinor(i.placementFee, i.currency) : null, i.guaranteeDays ?? null, i.commercialTerms ?? null, i.notes ?? null,
]

export async function createContract(db: Queryable, i: ContractInput, adminId: string, scope?: string[]) {
  await assertScoped(db, i.legalEntityId, scope)
  if (i.parentId) {
    const p = await db.query<{ client_id: string }>('SELECT client_id FROM contracts WHERE id = $1', [i.parentId])
    if (!p.rows[0]) throw notFound('Parent contract not found')
    if (p.rows[0].client_id !== i.clientId) throw badRequest('The parent contract belongs to a different client.')
  }
  const r = await db.query<{ id: string }>(
    `INSERT INTO contracts (client_id, client_entity_id, legal_entity_id, parent_id, kind, title, external_reference, status, engagement_type, start_date, end_date, auto_renew, renewal_notice_days, currency, payment_terms_days, billing_cycle, timesheet_required, leave_billable, overtime_policy, placement_fee_percent, placement_fee_minor, guarantee_days, commercial_terms, notes, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25) RETURNING id`, [...contractValues(i), adminId])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'contract.created', entityType: 'contract', entityId: r.rows[0].id, details: { kind: i.kind, title: i.title, clientId: i.clientId } })
  return getContract(db, r.rows[0].id, scope)
}

/**
 * Draft contracts are freely editable. Once active, commercial fields are frozen (R6: history is never rewritten) —
 * record an amendment instead; only status, dates for closure, notes, renewal settings and the document may change.
 */
const FROZEN_WHEN_ACTIVE: (keyof ContractInput)[] = ['currency', 'engagementType', 'paymentTermsDays', 'billingCycle', 'timesheetRequired', 'leaveBillable', 'overtimePolicy', 'placementFeePercent', 'placementFee', 'guaranteeDays', 'commercialTerms', 'clientId', 'legalEntityId', 'kind']
export async function updateContract(db: Queryable, id: string, patch: Partial<ContractInput>, adminId: string, scope?: string[]) {
  const cur = await getContract(db, id, scope) as Record<string, unknown>
  const current = fromRow(cur)
  if (cur.status !== 'draft') {
    const changed = FROZEN_WHEN_ACTIVE.filter((k) => patch[k] !== undefined && JSON.stringify(patch[k]) !== JSON.stringify(current[k]))
    if (changed.length) throw conflict(`This contract is ${cur.status}; ${changed.join(', ')} cannot change. Record an amendment instead.`)
  }
  const next = contractInput.parse({ ...current, ...patch })
  if (next.legalEntityId !== current.legalEntityId) await assertScoped(db, next.legalEntityId, scope)
  await db.query(
    `UPDATE contracts SET client_id=$2, client_entity_id=$3, legal_entity_id=$4, parent_id=$5, kind=$6, title=$7, external_reference=$8, status=$9, engagement_type=$10, start_date=$11, end_date=$12, auto_renew=$13, renewal_notice_days=$14, currency=$15, payment_terms_days=$16, billing_cycle=$17, timesheet_required=$18, leave_billable=$19, overtime_policy=$20, placement_fee_percent=$21, placement_fee_minor=$22, guarantee_days=$23, commercial_terms=$24, notes=$25, updated_at=now() WHERE id=$1`,
    [id, ...contractValues(next)])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'contract.updated', entityType: 'contract', entityId: id, details: { changed: Object.keys(patch) } })
  return getContract(db, id, scope)
}

function fromRow(r: Record<string, unknown>): ContractInput {
  const money = r.placement_fee_minor == null ? null : String(r.placement_fee_minor)
  return {
    clientId: r.client_id as string, clientEntityId: r.client_entity_id as string | null, legalEntityId: r.legal_entity_id as string, parentId: r.parent_id as string | null, kind: r.kind as ContractInput['kind'], title: r.title as string,
    externalReference: r.external_reference as string | null, status: r.status as ContractInput['status'], engagementType: r.engagement_type as ContractInput['engagementType'], startDate: toDate(r.start_date), endDate: toDate(r.end_date),
    autoRenew: Boolean(r.auto_renew), renewalNoticeDays: Number(r.renewal_notice_days), currency: r.currency as string, paymentTermsDays: r.payment_terms_days as number | null, billingCycle: r.billing_cycle as ContractInput['billingCycle'],
    timesheetRequired: Boolean(r.timesheet_required), leaveBillable: Boolean(r.leave_billable), overtimePolicy: r.overtime_policy as string | null, placementFeePercent: r.placement_fee_percent == null ? null : Number(r.placement_fee_percent),
    placementFee: money == null ? null : fromMinor(money, r.currency as string), guaranteeDays: r.guarantee_days as number | null, commercialTerms: r.commercial_terms as string | null, notes: r.notes as string | null,
  }
}
const toDate = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10))

/** New rate card = next version; the previous active card is closed the day before (never edited). */
export async function createRateCard(pool: Db, contractId: string, i: RateCardInput, adminId: string, scope?: string[]) {
  return withTransaction(pool, async (tx) => {
    const c = await getContract(tx, contractId, scope) as { currency: string; status: string }
    if (c.status === 'terminated' || c.status === 'expired') throw conflict(`Rates cannot be added to a ${c.status} contract.`)
    const currency = i.currency ?? c.currency
    const prev = await tx.query<{ id: string; version: number; effective_from: string }>(`SELECT id, version, effective_from FROM rate_cards WHERE contract_id = $1 AND status = 'active' ORDER BY version DESC LIMIT 1 FOR UPDATE`, [contractId])
    const last = await tx.query<{ v: number }>('SELECT COALESCE(max(version), 0)::int AS v FROM rate_cards WHERE contract_id = $1', [contractId])
    if (prev.rows[0] && toDate(prev.rows[0].effective_from)! >= i.effectiveFrom) throw badRequest(`The new card must start after the current card (effective from ${toDate(prev.rows[0].effective_from)}).`)
    const card = await tx.query<{ id: string }>(`INSERT INTO rate_cards (contract_id, name, version, effective_from, currency, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [contractId, i.name, last.rows[0].v + 1, i.effectiveFrom, currency, i.notes ?? null, adminId])
    let pos = 0
    for (const l of i.lines) {
      await tx.query(`INSERT INTO rate_card_lines (rate_card_id, role_title, level, location, unit, bill_rate_minor, cost_rate_minor, overtime_multiplier, notes, position) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [card.rows[0].id, l.roleTitle, l.level ?? null, l.location ?? null, l.unit, toMinor(l.billRate, currency), l.costRate != null ? toMinor(l.costRate, currency) : null, l.overtimeMultiplier ?? null, l.notes ?? null, pos++])
    }
    if (prev.rows[0]) await tx.query(`UPDATE rate_cards SET status = 'superseded', effective_to = ($2::date - interval '1 day')::date WHERE id = $1`, [prev.rows[0].id, i.effectiveFrom])
    await logActivity(tx, { actorType: 'admin', actorId: adminId, action: 'contract.rate_card_created', entityType: 'contract', entityId: contractId, details: { version: last.rows[0].v + 1, effectiveFrom: i.effectiveFrom, lines: i.lines.length, superseded: prev.rows[0]?.id ?? null } })
    return getContract(tx, contractId, scope)
  })
}

/** The rate that applies to a role on a date — used by assignments (Phase 4) and billing (Phase 7). */
export async function effectiveRate(db: Queryable, contractId: string, roleTitle: string, on: string) {
  const r = await db.query(
    `SELECT l.*, r.version, r.effective_from, r.effective_to FROM rate_card_lines l JOIN rate_cards r ON r.id = l.rate_card_id
      WHERE r.contract_id = $1 AND lower(l.role_title) = lower($2) AND r.effective_from <= $3::date AND (r.effective_to IS NULL OR r.effective_to >= $3::date) AND r.status <> 'draft'
      ORDER BY r.version DESC LIMIT 1`, [contractId, roleTitle, on])
  return r.rows[0] ?? null
}

const poCols = `o.*, c.name AS client_name, x.reference AS contract_reference, x.title AS contract_title`
const poFrom = `FROM purchase_orders o JOIN clients c ON c.id = o.client_id LEFT JOIN contracts x ON x.id = o.contract_id`

export async function listPurchaseOrders(db: Queryable, f: { clientId?: string; contractId?: string; status?: string; page: number; limit: number }, scope?: string[]) {
  const params: unknown[] = []
  // POs without a contract are visible to everyone; with a contract they follow the contract's entity scope
  const where = [`(o.contract_id IS NULL OR ${scopeClause('x.legal_entity_id', scope, params)})`]
  if (f.clientId) { params.push(f.clientId); where.push(`o.client_id = $${params.length}`) }
  if (f.contractId) { params.push(f.contractId); where.push(`o.contract_id = $${params.length}`) }
  if (f.status) { params.push(f.status); where.push(`o.status = $${params.length}`) }
  const w = `WHERE ${where.join(' AND ')}`
  const total = await db.query<{ count: string }>(`SELECT count(*) ${poFrom} ${w}`, params)
  params.push(f.limit, (f.page - 1) * f.limit)
  const rows = await db.query(`SELECT ${poCols} ${poFrom} ${w} ORDER BY o.status = 'open' DESC, o.end_date NULLS LAST LIMIT $${params.length - 1} OFFSET $${params.length}`, params)
  return { items: rows.rows, total: Number(total.rows[0].count) }
}

export async function createPurchaseOrder(db: Queryable, i: PurchaseOrderInput, adminId: string, scope?: string[]) {
  if (i.contractId) {
    const c = await getContract(db, i.contractId, scope) as { client_id: string }
    if (c.client_id !== i.clientId) throw badRequest('The contract belongs to a different client.')
  }
  const dup = await db.query('SELECT 1 FROM purchase_orders WHERE client_id = $1 AND po_number = $2', [i.clientId, i.poNumber])
  if (dup.rows[0]) throw conflict(`PO ${i.poNumber} already exists for this client.`)
  const r = await db.query<{ id: string }>(
    `INSERT INTO purchase_orders (client_id, contract_id, po_number, amount_minor, currency, start_date, end_date, status, alert_threshold_percent, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [i.clientId, i.contractId ?? null, i.poNumber, toMinor(i.amount, i.currency), i.currency, i.startDate ?? null, i.endDate ?? null, i.status, i.alertThresholdPercent, i.notes ?? null, adminId])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'purchase_order.created', entityType: 'purchase_order', entityId: r.rows[0].id, details: { poNumber: i.poNumber, amountMinor: toMinor(i.amount, i.currency), currency: i.currency } })
  return (await db.query(`SELECT ${poCols} ${poFrom} WHERE o.id = $1`, [r.rows[0].id])).rows[0]
}

/** Amount and currency are frozen once created (R6.3): only status, dates, threshold and notes change; a bigger budget is a new PO. */
export async function updatePurchaseOrder(db: Queryable, id: string, patch: { status?: typeof PO_STATUSES[number]; startDate?: string | null; endDate?: string | null; alertThresholdPercent?: number; notes?: string | null }, adminId: string, scope?: string[]) {
  const params: unknown[] = [id]
  const cur = await db.query(`SELECT o.id ${poFrom} WHERE o.id = $1 AND (o.contract_id IS NULL OR ${scopeClause('x.legal_entity_id', scope, params)})`, params)
  if (!cur.rows[0]) throw notFound('Purchase order not found')
  await db.query(`UPDATE purchase_orders SET status = COALESCE($2, status), start_date = COALESCE($3, start_date), end_date = COALESCE($4, end_date), alert_threshold_percent = COALESCE($5, alert_threshold_percent), notes = COALESCE($6, notes), updated_at = now() WHERE id = $1`,
    [id, patch.status ?? null, patch.startDate ?? null, patch.endDate ?? null, patch.alertThresholdPercent ?? null, patch.notes ?? null])
  await logActivity(db, { actorType: 'admin', actorId: adminId, action: 'purchase_order.updated', entityType: 'purchase_order', entityId: id, details: patch })
  return (await db.query(`SELECT ${poCols} ${poFrom} WHERE o.id = $1`, [id])).rows[0]
}
