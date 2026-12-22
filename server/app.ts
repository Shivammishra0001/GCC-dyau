import path from 'node:path'
import cookieParser from 'cookie-parser'
import express from 'express'
import session from 'express-session'
import connectPgSimple from 'connect-pg-simple'
import helmet from 'helmet'
import type { AppContext } from './context.js'
import { errorHandler } from './lib/http.js'
import { csrfGuard } from './middleware/auth.js'
import { apiLimiter } from './middleware/rateLimit.js'
import { attachRole } from './services/rbac.js'
import { adminRoutes } from './routes/admin/index.js'
import { publicRoutes } from './routes/public.js'

const PgSession = connectPgSimple(session)

/** Express app factory: API under /api, then the built SPA with history fallback. */
export function createApp(ctx: AppContext) {
  const { config } = ctx
  const app = express()
  app.disable('x-powered-by')
  if (config.TRUST_PROXY === 'true') app.set('trust proxy', 1)

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        frameSrc: ["'self'", 'https://www.openstreetmap.org'],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        upgradeInsecureRequests: config.NODE_ENV === 'production' ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    hsts: config.NODE_ENV === 'production' ? { maxAge: 15552000, includeSubDomains: true } : false,
  }))

  app.use('/api', apiLimiter)
  app.use('/api', express.json({ limit: '200kb' }))
  app.use('/api', express.urlencoded({ extended: false, limit: '200kb' }))
  app.use('/api', cookieParser())

  app.use('/api/admin', session({
    name: 'dy_admin',
    store: new PgSession({ pool: ctx.db, tableName: 'admin_sessions', createTableIfMissing: false, pruneSessionInterval: 900 }),
    secret: config.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      secure: config.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/admin',
      maxAge: config.SESSION_TTL_HOURS * 3600 * 1000,
    },
  }))
  app.use('/api/admin', csrfGuard(config.PUBLIC_ORIGIN))
  app.use('/api/admin', attachRole(ctx.db))
  app.use('/api/admin', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next() })

  app.use('/api', publicRoutes(ctx))
  app.use('/api/admin', adminRoutes(ctx))
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }))
  app.use('/api', errorHandler)

  // Production: serve the Vite build. In development Vite serves the SPA and proxies /api here.
  if (config.NODE_ENV === 'production') {
    const dist = path.resolve(config.STATIC_DIR)
    app.use(express.static(dist, { index: false, maxAge: '1h', setHeaders: (res, p) => { if (p.includes(`${path.sep}assets${path.sep}`)) res.set('Cache-Control', 'public, max-age=31536000, immutable') } }))
    app.get('/{*any}', (_req, res) => res.sendFile(path.join(dist, 'index.html')))
  }
  return app
}
