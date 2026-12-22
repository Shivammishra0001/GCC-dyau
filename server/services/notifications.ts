import type { Queryable } from '../db/pool.js'
import type { Config } from '../config.js'

export async function notify(db: Queryable, n: { type: string; title: string; body?: string; link?: string }) {
  await db.query('INSERT INTO notifications (type, title, body, link) VALUES ($1,$2,$3,$4)', [n.type, n.title, n.body ?? null, n.link ?? null])
}

export async function listNotifications(db: Queryable, limit = 20) {
  const r = await db.query('SELECT * FROM notifications ORDER BY created_at DESC LIMIT $1', [limit])
  const unread = await db.query<{ count: string }>('SELECT count(*) FROM notifications WHERE read_at IS NULL')
  return { items: r.rows, unread: Number(unread.rows[0].count) }
}

export async function markAllRead(db: Queryable) {
  await db.query('UPDATE notifications SET read_at = now() WHERE read_at IS NULL')
}

/**
 * Email delivery. Only Resend is wired (HTTP API, no SDK). With EMAIL_PROVIDER=none the message
 * is logged to the server console so the workflow is still observable in development.
 */
export async function sendEmail(config: Config, msg: { to: string; subject: string; text: string }) {
  if (config.EMAIL_PROVIDER === 'none' || !config.EMAIL_PROVIDER_API_KEY || !config.EMAIL_FROM) {
    console.log(`[email:not-configured] to=${msg.to} subject="${msg.subject}"\n${msg.text}`)
    return { delivered: false as const }
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.EMAIL_PROVIDER_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: config.EMAIL_FROM, to: [msg.to], subject: msg.subject, text: msg.text }),
  })
  if (!res.ok) {
    console.error('[email] provider error', res.status, await res.text())
    return { delivered: false as const }
  }
  return { delivered: true as const }
}
