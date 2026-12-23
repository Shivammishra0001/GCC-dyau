import { Router } from 'express'
import { z } from 'zod'
import type { AppContext } from '../../context.js'
import { validate, wrap } from '../../lib/http.js'
import { logActivity } from '../../services/activity.js'
import { enqueue } from '../../services/queue.js'
import { requirePermission } from '../../services/rbac.js'
import { disconnectDrive, driveAuthUrl, driveHealth, driveStatus, handleDriveCallback, requeueStagedUploads } from '../../services/talent/driveConnection.js'

/**
 * Google Drive connection for the Talent Data Bank (organisation-level; talent.configure = super_admin / admin).
 * The OAuth exchange happens entirely server-side; the browser only ever receives a redirect URL and status views.
 */
export function talentStorageRoutes(ctx: AppContext) {
  const r = Router()
  const me = (req: { session: { adminId?: string } }) => req.session.adminId!

  r.get('/integrations/drive', requirePermission('talent.view'), wrap(async (_req, res) => res.json(await driveStatus(ctx.db, ctx.config))))
  r.get('/integrations/drive/connect', requirePermission('talent.configure'), validate(z.object({ extended: z.enum(['0', '1']).optional() }), 'query'), wrap(async (req, res) => {
    res.json({ url: await driveAuthUrl(ctx.db, ctx.config, me(req), { extended: (req.query as { extended?: string }).extended === '1' }) })
  }))
  r.get('/integrations/drive/callback', wrap(async (req, res) => {
    const q = req.query as { code?: string; state?: string; error?: string }
    if (q.error || !q.code || !q.state) return res.redirect('/admin/integrations?drive=error')
    try {
      const out = await handleDriveCallback(ctx.db, ctx.config, q.code, q.state)
      await logActivity(ctx.db, { actorType: 'admin', actorId: out.adminId, action: 'talent.drive_connected', entityType: 'integration', details: { email: out.email, rootFolder: out.folders.rootId, requeued: out.requeued } })
      res.redirect('/admin/integrations?drive=connected')
    } catch (e) {
      console.error('[drive] callback failed', (e as Error).message)
      res.redirect(`/admin/integrations?drive=error&reason=${encodeURIComponent((e as Error).message.slice(0, 160))}`)
    }
  }))
  r.post('/integrations/drive/health', requirePermission('talent.configure'), wrap(async (req, res) => {
    const out = await driveHealth(ctx.db, ctx.config)
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'talent.drive_health', entityType: 'integration', details: out.ok ? { ok: true } : { ok: false, error: out.error } })
    res.status(out.ok ? 200 : 409).json({ ...out, status: await driveStatus(ctx.db, ctx.config) })
  }))
  r.post('/integrations/drive/retry-uploads', requirePermission('talent.configure'), wrap(async (req, res) => {
    const queued = await requeueStagedUploads(ctx.db)
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'talent.drive_retry_uploads', entityType: 'integration', details: { queued } })
    res.status(202).json({ queued })
  }))
  r.post('/integrations/drive/reconcile', requirePermission('talent.configure'), wrap(async (req, res) => {
    const id = await enqueue(ctx.db, 'storage_reconcile', { triggeredBy: me(req) }, { idempotencyKey: `storage_reconcile:${new Date().toISOString().slice(0, 16)}`, maxAttempts: 1 })
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'talent.drive_reconcile_requested', entityType: 'integration', details: { jobId: id } })
    res.status(202).json({ jobId: id })
  }))
  r.post('/integrations/drive/disconnect', requirePermission('talent.configure'), wrap(async (req, res) => {
    await disconnectDrive(ctx.db, ctx.config)
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'talent.drive_disconnected', entityType: 'integration' })
    res.status(204).end()
  }))
  return r
}
