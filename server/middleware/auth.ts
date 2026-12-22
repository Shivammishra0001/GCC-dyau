import type { NextFunction, Request, Response } from 'express'
import { forbidden, unauthorized } from '../lib/errors.js'

declare module 'express-session' {
  interface SessionData {
    adminId?: string
    loginAt?: number
  }
}

/** Every /api/admin route (except login/reset) passes through here. */
export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.session?.adminId) return next(unauthorized())
  next()
}

/**
 * CSRF defence for cookie-authenticated, state-changing requests:
 * 1) a custom header that simple cross-site forms cannot set, and
 * 2) an Origin/Referer check against the request host (or PUBLIC_ORIGIN).
 * Cookies are also SameSite=Lax, so cross-site POSTs never carry the session.
 */
export function csrfGuard(allowedOrigin?: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next()
    if (req.get('x-requested-with') !== 'fetch') return next(forbidden('Missing request header'))
    const origin = req.get('origin') ?? (req.get('referer') ? new URL(req.get('referer')!).origin : undefined)
    if (!origin) return next()
    const host = req.get('host')
    const ok = (allowedOrigin && origin === allowedOrigin) || (host && new URL(origin).host === host)
    if (!ok) return next(forbidden('Cross-origin request rejected'))
    next()
  }
}
