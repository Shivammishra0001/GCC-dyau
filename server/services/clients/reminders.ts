import type { Queryable } from '../../db/pool.js'
import { formatMoney } from '../../lib/money.js'
import { notify } from '../notifications.js'

/**
 * Daily commercial reminders (brief §10 "contract renewal reminders", §13 "alerts for expiring contracts, project
 * assignments and purchase orders"). Idempotent: one notification per entity and milestone, recorded in
 * `commercial_reminders`, so the job can run any number of times a day.
 */
const MILESTONES = [60, 30, 7] as const

async function once(db: Queryable, entityType: string, entityId: string, milestone: string, n: { title: string; body: string; link: string }) {
  const r = await db.query('INSERT INTO commercial_reminders (entity_type, entity_id, milestone) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING 1', [entityType, entityId, milestone])
  if (!r.rows[0]) return false
  await notify(db, { type: 'commercial', ...n })
  return true
}

export async function runCommercialReminders(db: Queryable, today = new Date()) {
  const day = today.toISOString().slice(0, 10)
  let sent = 0
  // contracts: at notice period (per contract), then 30 and 7 days, then on expiry; auto-renew contracts only get the notice reminder
  const contracts = await db.query<{ id: string; reference: string; title: string; client_name: string; end_date: string; renewal_notice_days: number; auto_renew: boolean; days: number }>(
    `SELECT x.id, x.reference, x.title, c.name AS client_name, x.end_date::text, x.renewal_notice_days, x.auto_renew, (x.end_date - $1::date)::int AS days
       FROM contracts x JOIN clients c ON c.id = x.client_id WHERE x.status = 'active' AND x.end_date IS NOT NULL AND x.end_date <= $1::date + interval '366 days'`, [day])
  for (const x of contracts.rows) {
    const link = `/admin/clients/${x.id}`
    if (x.days <= x.renewal_notice_days && x.days > 0 && await once(db, 'contract', x.id, 'notice', { title: `Contract ${x.reference} ends in ${x.days} days`, body: `${x.title} · ${x.client_name} · ${x.auto_renew ? 'auto-renews unless notice is given' : 'renewal or closure needed'} · ends ${x.end_date}`, link })) sent++
    if (!x.auto_renew) for (const m of MILESTONES) if (x.days <= m && x.days > 0 && m < x.renewal_notice_days && await once(db, 'contract', x.id, `expiring_${m}`, { title: `Contract ${x.reference} ends in ${x.days} days`, body: `${x.title} · ${x.client_name} · ends ${x.end_date}`, link })) sent++
    if (x.days <= 0 && await once(db, 'contract', x.id, 'expired', { title: `Contract ${x.reference} has reached its end date`, body: `${x.title} · ${x.client_name} · ended ${x.end_date}. Mark it expired, renewed or terminated.`, link })) sent++
  }
  // purchase orders: consumption threshold and expiry
  const pos = await db.query<{ id: string; po_number: string; client_name: string; client_id: string; amount_minor: string; consumed_minor: string; currency: string; alert_threshold_percent: number; end_date: string | null; days: number | null }>(
    `SELECT o.id, o.po_number, c.name AS client_name, o.client_id, o.amount_minor::text, o.consumed_minor::text, o.currency, o.alert_threshold_percent, o.end_date::text, (o.end_date - $1::date)::int AS days
       FROM purchase_orders o JOIN clients c ON c.id = o.client_id WHERE o.status = 'open'`, [day])
  for (const o of pos.rows) {
    const link = `/admin/clients/${o.client_id}`
    const pct = Number(o.amount_minor) > 0 ? Math.floor((Number(o.consumed_minor) * 100) / Number(o.amount_minor)) : 0
    if (pct >= o.alert_threshold_percent && await once(db, 'purchase_order', o.id, 'po_threshold', { title: `PO ${o.po_number} is ${pct}% consumed`, body: `${o.client_name} · ${formatMoney(o.consumed_minor, o.currency)} of ${formatMoney(o.amount_minor, o.currency)}`, link })) sent++
    if (o.days != null) {
      for (const m of MILESTONES) if (o.days <= m && o.days > 0 && await once(db, 'purchase_order', o.id, `expiring_${m}`, { title: `PO ${o.po_number} ends in ${o.days} days`, body: `${o.client_name} · ends ${o.end_date}`, link })) sent++
      if (o.days <= 0 && await once(db, 'purchase_order', o.id, 'expired', { title: `PO ${o.po_number} has reached its end date`, body: `${o.client_name} · ended ${o.end_date}`, link })) sent++
    }
  }
  // projects
  const projects = await db.query<{ id: string; reference: string; name: string; client_name: string; end_date: string; days: number }>(
    `SELECT p.id, p.reference, p.name, c.name AS client_name, p.end_date::text, (p.end_date - $1::date)::int AS days FROM projects p JOIN clients c ON c.id = p.client_id WHERE p.status = 'active' AND p.end_date IS NOT NULL AND p.end_date <= $1::date + interval '61 days'`, [day])
  for (const p of projects.rows) {
    const link = `/admin/projects`
    for (const m of MILESTONES) if (p.days <= m && p.days > 0 && await once(db, 'project', p.id, `expiring_${m}`, { title: `Project ${p.reference} ends in ${p.days} days`, body: `${p.name} · ${p.client_name} · ends ${p.end_date}`, link })) sent++
    if (p.days <= 0 && await once(db, 'project', p.id, 'expired', { title: `Project ${p.reference} has reached its end date`, body: `${p.name} · ${p.client_name} · ended ${p.end_date}. Close it or extend the end date.`, link })) sent++
  }
  return { sent, checked: { contracts: contracts.rows.length, purchaseOrders: pos.rows.length, projects: projects.rows.length } }
}

/** What is coming up — shown on the Clients page and the HR overview. */
export async function commercialOutlook(db: Queryable, scope?: string[], days = 60) {
  const params: unknown[] = [days]
  const scopeSql = scope?.length ? (params.push(scope), `AND x.legal_entity_id = ANY($${params.length}::uuid[])`) : ''
  const [contracts, pos, projects] = await Promise.all([
    db.query(`SELECT x.id, x.reference, x.title, x.end_date, x.auto_renew, c.name AS client_name, c.id AS client_id FROM contracts x JOIN clients c ON c.id = x.client_id WHERE x.status = 'active' AND x.end_date IS NOT NULL AND x.end_date <= current_date + ($1 || ' days')::interval ${scopeSql} ORDER BY x.end_date LIMIT 20`, params),
    db.query(`SELECT o.id, o.po_number, o.end_date, o.amount_minor::text, o.consumed_minor::text, o.currency, c.name AS client_name, c.id AS client_id FROM purchase_orders o JOIN clients c ON c.id = o.client_id LEFT JOIN contracts x ON x.id = o.contract_id WHERE o.status = 'open' AND ((o.end_date IS NOT NULL AND o.end_date <= current_date + ($1 || ' days')::interval) OR (o.amount_minor > 0 AND o.consumed_minor * 100 >= o.amount_minor * o.alert_threshold_percent)) ${scope?.length ? `AND (o.contract_id IS NULL OR x.legal_entity_id = ANY($2::uuid[]))` : ''} ORDER BY o.end_date NULLS LAST LIMIT 20`, params),
    db.query(`SELECT p.id, p.reference, p.name, p.end_date, c.name AS client_name FROM projects p JOIN clients c ON c.id = p.client_id WHERE p.status = 'active' AND p.end_date IS NOT NULL AND p.end_date <= current_date + ($1 || ' days')::interval ${scope?.length ? `AND p.legal_entity_id = ANY($2::uuid[])` : ''} ORDER BY p.end_date LIMIT 20`, params),
  ])
  return { contracts: contracts.rows, purchaseOrders: pos.rows, projects: projects.rows }
}
