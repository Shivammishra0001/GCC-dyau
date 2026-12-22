import type { Queryable } from '../db/pool.js'

export type ActorType = 'admin' | 'candidate' | 'system' | 'visitor'

export async function logActivity(
  db: Queryable,
  entry: { actorType: ActorType; actorId?: string | null; action: string; entityType?: string; entityId?: string | null; details?: unknown; ip?: string | null },
) {
  await db.query(
    `INSERT INTO activity_logs (actor_type, actor_id, action, entity_type, entity_id, details, ip) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [entry.actorType, entry.actorId ?? null, entry.action, entry.entityType ?? null, entry.entityId ?? null, entry.details === undefined ? null : JSON.stringify(entry.details), entry.ip ?? null],
  )
}

export async function listActivity(db: Queryable, opts: { limit: number; offset: number; entityType?: string }) {
  const where = opts.entityType ? 'WHERE entity_type = $3' : ''
  const params: unknown[] = [opts.limit, opts.offset]
  if (opts.entityType) params.push(opts.entityType)
  const rows = await db.query(
    `SELECT a.*, u.email AS actor_email FROM activity_logs a LEFT JOIN admin_users u ON u.id = a.actor_id AND a.actor_type = 'admin' ${where} ORDER BY a.created_at DESC LIMIT $1 OFFSET $2`,
    params,
  )
  const total = await db.query<{ count: string }>(`SELECT count(*) FROM activity_logs ${opts.entityType ? 'WHERE entity_type = $1' : ''}`, opts.entityType ? [opts.entityType] : [])
  return { items: rows.rows, total: Number(total.rows[0].count) }
}
