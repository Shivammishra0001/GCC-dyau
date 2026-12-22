import type { Config } from '../config.js'
import type { Queryable } from '../db/pool.js'
import { enqueue } from './queue.js'

/**
 * Template-driven email with a delivery log. Sending happens in the background worker (send_email job);
 * `status` only becomes `sent` when the provider accepts the message, `delivered` is never claimed
 * without a provider webhook (not wired), and `skipped` records the reason when no provider is configured.
 */
export function render(template: string, vars: Record<string, string | number | null | undefined>) {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, k: string) => String(vars[k] ?? '')).replace(/\n{3,}/g, '\n\n')
}

export async function getTemplate(db: Queryable, key: string) {
  const r = await db.query('SELECT * FROM notification_templates WHERE key = $1', [key])
  return r.rows[0] as { key: string; subject: string; body_text: string; enabled: boolean } | undefined
}

/** Creates a delivery row (idempotent) and queues the send. Returns the delivery id or null when suppressed. */
export async function queueEmail(db: Queryable, msg: { templateKey: string; to: string; vars: Record<string, string | number | null | undefined>; relatedType?: string; relatedId?: string; idempotencyKey: string; runAt?: Date }) {
  const t = await getTemplate(db, msg.templateKey)
  if (!t) throw new Error(`unknown template ${msg.templateKey}`)
  const subject = render(t.subject, msg.vars)
  const body = render(t.body_text, msg.vars)
  const r = await db.query<{ id: string }>(
    `INSERT INTO notification_deliveries (template_key, recipient, subject, body_text, status, related_type, related_id, idempotency_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
    [t.key, msg.to, subject, body, t.enabled ? 'queued' : 'skipped', msg.relatedType ?? null, msg.relatedId ?? null, msg.idempotencyKey],
  )
  const id = r.rows[0]?.id
  if (!id) return null // already queued
  if (!t.enabled) {
    await db.query(`UPDATE notification_deliveries SET error = 'template disabled' WHERE id = $1`, [id])
    return id
  }
  await enqueue(db, 'send_email', { deliveryId: id }, { idempotencyKey: `email:${id}`, runAt: msg.runAt })
  return id
}

/** Worker handler: sends one delivery through the configured provider. Idempotent per delivery row. */
export async function deliverEmail(db: Queryable, config: Config, deliveryId: string) {
  const r = await db.query('SELECT * FROM notification_deliveries WHERE id = $1 FOR UPDATE', [deliveryId])
  const d = r.rows[0] as { id: string; recipient: string; subject: string; body_text: string; status: string; attempts: number } | undefined
  if (!d) return { skipped: 'missing' }
  if (d.status === 'sent' || d.status === 'delivered') return { skipped: 'already sent' }
  if (d.status === 'skipped') return { skipped: 'suppressed' }
  await db.query('UPDATE notification_deliveries SET attempts = attempts + 1 WHERE id = $1', [deliveryId])
  if (config.EMAIL_PROVIDER === 'none' || !config.EMAIL_PROVIDER_API_KEY || !config.EMAIL_FROM) {
    await db.query(`UPDATE notification_deliveries SET status = 'skipped', provider = 'none', error = 'EMAIL_PROVIDER not configured' WHERE id = $1`, [deliveryId])
    console.log(`[email:not-configured] to=${d.recipient} subject="${d.subject}"`)
    return { skipped: 'no provider' }
  }
  const out = await sendViaProvider(config, { to: d.recipient, subject: d.subject, text: d.body_text })
  if (!out.ok) {
    await db.query(`UPDATE notification_deliveries SET status = 'failed', provider = 'resend', error = $2 WHERE id = $1`, [deliveryId, out.error.slice(0, 500)])
    throw new Error(`resend ${out.status}: ${out.error.slice(0, 200)}`)
  }
  await db.query(`UPDATE notification_deliveries SET status = 'sent', provider = 'resend', provider_message_id = $2, sent_at = now(), error = NULL WHERE id = $1`, [deliveryId, out.id ?? null])
  return { sent: true, providerMessageId: out.id }
}

/** One message through the configured provider (Resend). Used by the delivery worker and by the Integrations "send test email" action. */
export async function sendViaProvider(config: Config, m: { to: string; subject: string; text: string }, fetchImpl: typeof fetch = fetch): Promise<{ ok: true; id?: string } | { ok: false; status: number; error: string }> {
  if (config.EMAIL_PROVIDER !== 'resend' || !config.EMAIL_PROVIDER_API_KEY || !config.EMAIL_FROM) return { ok: false, status: 0, error: 'EMAIL_PROVIDER not configured' }
  const res = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.EMAIL_PROVIDER_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: config.EMAIL_FROM, to: [m.to], subject: m.subject, text: m.text }),
  })
  if (!res.ok) return { ok: false, status: res.status, error: await res.text() }
  const json = (await res.json()) as { id?: string }
  return { ok: true, id: json.id }
}

export async function listDeliveries(db: Queryable, f: { status?: string; relatedId?: string; limit: number; offset: number }) {
  const where: string[] = []
  const params: unknown[] = []
  if (f.status) { params.push(f.status); where.push(`status = $${params.length}`) }
  if (f.relatedId) { params.push(f.relatedId); where.push(`related_id = $${params.length}`) }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = await db.query<{ count: string }>(`SELECT count(*) FROM notification_deliveries ${w}`, params)
  params.push(f.limit, f.offset)
  const rows = await db.query(`SELECT id, template_key, channel, recipient, subject, status, provider, provider_message_id, error, related_type, related_id, attempts, created_at, sent_at FROM notification_deliveries ${w} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params)
  return { items: rows.rows, total: Number(total.rows[0].count) }
}

export async function listTemplates(db: Queryable) {
  return (await db.query('SELECT * FROM notification_templates ORDER BY key')).rows
}

export async function saveTemplate(db: Queryable, key: string, t: { subject: string; body_text: string; enabled: boolean }, adminId: string) {
  const r = await db.query('UPDATE notification_templates SET subject = $2, body_text = $3, enabled = $4, updated_by = $5, updated_at = now() WHERE key = $1 RETURNING *', [key, t.subject, t.body_text, t.enabled, adminId])
  return r.rows[0]
}
