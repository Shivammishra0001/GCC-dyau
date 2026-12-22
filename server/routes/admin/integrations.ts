import { Router } from 'express'
import { z } from 'zod'
import type { AppContext } from '../../context.js'
import { conflict } from '../../lib/errors.js'
import { validate, wrap } from '../../lib/http.js'
import { logActivity } from '../../services/activity.js'
import { sendViaProvider } from '../../services/email.js'
import { requirePermission } from '../../services/rbac.js'

const idParam = z.object({ id: z.string().regex(/^[a-z_]+$/) })
const saveBody = z.object({ values: z.record(z.string().regex(/^[A-Z0-9_]+$/), z.string().max(4000).nullable()) })

/**
 * Dashboard-managed integration settings (super_admin / admin). Secrets are write-only: the API reports `set` and the
 * effective source of each value, never the value of a secret. Every change is audited with the key names only.
 */
export function integrationRoutes(ctx: AppContext) {
  const r = Router()
  const me = (req: { session: { adminId?: string } }) => req.session.adminId!
  const manager = () => { if (!ctx.settings) throw conflict('Integration settings are not available in this process.'); return ctx.settings }

  r.get('/integrations/catalog', requirePermission('applications.view'), wrap(async (_req, res) => res.json(ctx.settings ? await ctx.settings.describe() : { mode: 'env', dedicatedKey: Boolean(ctx.config.TOKEN_ENCRYPTION_KEY), integrations: [] })))
  r.put('/integrations/:id', requirePermission('integrations.manage'), validate(idParam, 'params'), validate(saveBody), wrap(async (req, res) => {
    const id = req.params.id as string
    const { changed, result } = await manager().save(id, (req.body as z.infer<typeof saveBody>).values, me(req))
    if (changed.length) await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'integrations.settings_updated', entityType: 'integration', details: { integration: id, keys: changed, status: result.status } })
    res.json({ changed, result, catalog: await manager().describe() })
  }))
  r.post('/integrations/:id/reset', requirePermission('integrations.manage'), validate(idParam, 'params'), wrap(async (req, res) => {
    const id = req.params.id as string
    const { changed, result } = await manager().reset(id, me(req))
    if (changed.length) await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'integrations.settings_reset', entityType: 'integration', details: { integration: id, keys: changed, status: result.status } })
    res.json({ changed, result, catalog: await manager().describe() })
  }))
  r.post('/integrations/:id/test', requirePermission('integrations.manage'), validate(idParam, 'params'), wrap(async (req, res) => {
    const result = await manager().check(req.params.id as string, me(req))
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'integrations.checked', entityType: 'integration', details: { integration: req.params.id, status: result.status } })
    res.json(result)
  }))
  r.post('/integrations/sync', requirePermission('integrations.manage'), wrap(async (req, res) => {
    const results = await manager().checkAll(me(req))
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'integrations.synced', details: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, v.status])) })
    res.json({ results, catalog: await manager().describe() })
  }))
  // a real message to the signed-in administrator; never claims success without the provider's acceptance
  r.post('/integrations/email/test-send', requirePermission('integrations.manage'), wrap(async (req, res) => {
    const u = (await ctx.db.query<{ email: string; name: string }>('SELECT email, name FROM admin_users WHERE id = $1', [me(req)])).rows[0]
    const out = await sendViaProvider(ctx.config, { to: u.email, subject: `${ctx.config.COMPANY_NAME} — test email from the Integrations page`, text: `Hello ${u.name},\n\nThis message confirms that email delivery is configured correctly.\n\nSent ${new Date().toISOString()}.` })
    await logActivity(ctx.db, { actorType: 'admin', actorId: me(req), action: 'integrations.test_email', details: out.ok ? { to: u.email, id: out.id ?? null } : { to: u.email, error: out.error.slice(0, 200) } })
    if (!out.ok) return res.status(out.status === 0 ? 409 : 502).json({ error: out.status === 0 ? out.error : `Provider answered ${out.status}: ${out.error.slice(0, 300)}` })
    res.json({ ok: true, to: u.email, id: out.id ?? null })
  }))
  return r
}
