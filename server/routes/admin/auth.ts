import { Router } from 'express'
import { z } from 'zod'
import type { AppContext } from '../../context.js'
import { clientIp, validate, wrap } from '../../lib/http.js'
import { requireAdmin } from '../../middleware/auth.js'
import { loginLimiter } from '../../middleware/rateLimit.js'
import { logActivity } from '../../services/activity.js'
import { authenticate, changePassword, consumeResetToken, createResetToken, findAdminByEmail, getAdmin, verifyPassword } from '../../services/auth.js'
import { sendEmail } from '../../services/notifications.js'
import { portalOnly, workspaceFor, type Role } from '../../services/rbac.js'

const password = z.string().min(8, 'Use at least 8 characters').max(200)

export function adminAuthRoutes(ctx: AppContext) {
  const r = Router()

  r.post('/login', loginLimiter, validate(z.object({ email: z.string().trim().email(), password: z.string().min(1).max(200) })), wrap(async (req, res) => {
    const { email, password } = req.body as { email: string; password: string }
    const user = await authenticate(ctx.db, email, password, clientIp(req))
    // employee / client portals arrive in later phases; until then such accounts get a clear refusal, not an empty admin shell
    if (portalOnly(user.roles as Role[])) return res.status(403).json({ error: 'This account has no workspace yet. Employee and client portals are not enabled on this system.' })
    await new Promise<void>((resolve, reject) => req.session.regenerate((e) => (e ? reject(e) : resolve())))
    req.session.adminId = user.id
    req.session.loginAt = Date.now()
    await logActivity(ctx.db, { actorType: 'admin', actorId: user.id, action: 'auth.login', ip: clientIp(req) })
    res.json({ user, workspace: workspaceFor(user.roles as Role[]) })
  }))

  r.post('/logout', wrap(async (req, res) => {
    const id = req.session?.adminId
    await new Promise<void>((resolve) => req.session.destroy(() => resolve()))
    res.clearCookie('dy_admin')
    if (id) await logActivity(ctx.db, { actorType: 'admin', actorId: id, action: 'auth.logout' })
    res.status(204).end()
  }))

  r.get('/me', requireAdmin, wrap(async (req, res) => {
    const user = await getAdmin(ctx.db, req.session.adminId!)
    if (!user || !user.is_active) {
      req.session.destroy(() => {})
      return res.status(401).json({ error: 'Session expired' })
    }
    res.json({ user, workspace: workspaceFor(user.roles as Role[]) })
  }))

  r.post('/change-password', requireAdmin, validate(z.object({ currentPassword: z.string().min(1), newPassword: password })), wrap(async (req, res) => {
    const { currentPassword, newPassword } = req.body as { currentPassword: string; newPassword: string }
    const me = await getAdmin(ctx.db, req.session.adminId!)
    const full = me ? await findAdminByEmail(ctx.db, me.email) : undefined
    if (!full || !(await verifyPassword(currentPassword, full.password_hash))) return res.status(400).json({ error: 'Current password is incorrect.' })
    await changePassword(ctx.db, full.id, newPassword)
    await logActivity(ctx.db, { actorType: 'admin', actorId: full.id, action: 'auth.password_changed' })
    res.json({ ok: true })
  }))

  /** Always responds 200 so the endpoint cannot be used to enumerate accounts. */
  r.post('/forgot-password', loginLimiter, validate(z.object({ email: z.string().trim().email() })), wrap(async (req, res) => {
    const user = await findAdminByEmail(ctx.db, (req.body as { email: string }).email)
    if (user && user.is_active) {
      const token = await createResetToken(ctx.db, user.id)
      const base = ctx.config.PUBLIC_ORIGIN ?? `${req.protocol}://${req.get('host')}`
      await sendEmail(ctx.config, { to: user.email, subject: 'Reset your Dyau admin password', text: `Use this link within 30 minutes to set a new password:\n${base}/admin/reset-password?token=${token}\n\nIf you did not request this, ignore this email.` })
      await logActivity(ctx.db, { actorType: 'admin', actorId: user.id, action: 'auth.reset_requested', ip: clientIp(req) })
    }
    res.json({ ok: true })
  }))

  r.post('/reset-password', loginLimiter, validate(z.object({ token: z.string().min(10), newPassword: password })), wrap(async (req, res) => {
    const { token, newPassword } = req.body as { token: string; newPassword: string }
    const id = await consumeResetToken(ctx.db, token, newPassword)
    await logActivity(ctx.db, { actorType: 'admin', actorId: id, action: 'auth.password_reset', ip: clientIp(req) })
    res.json({ ok: true })
  }))

  return r
}
