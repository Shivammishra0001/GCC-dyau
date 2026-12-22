import type { NextFunction, Request, Response } from 'express'
import type { ZodType } from 'zod'
import { badRequest, HttpError } from './errors.js'

type Handler = (req: Request, res: Response, next: NextFunction) => Promise<unknown> | unknown

/** Wrap async handlers so rejections reach the error middleware. */
export const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  Promise.resolve(fn(req, res, next)).catch(next)
}

/** Validate req.body / req.query / req.params with zod; replaces the raw value with the parsed one. */
export function validate<T>(schema: ZodType<T>, source: 'body' | 'query' | 'params' = 'body') {
  return (req: Request, _res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(req[source])
    if (!parsed.success) {
      const details = parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
      return next(badRequest('Validation failed', details))
    }
    // Express 5 exposes req.query as a prototype getter; define an own property so the parsed value sticks.
    if (source === 'query') Object.defineProperty(req, 'query', { value: parsed.data, writable: true, configurable: true, enumerable: true })
    else (req as unknown as Record<string, unknown>)[source] = parsed.data
    next()
  }
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, details: err.details })
  }
  const anyErr = err as { type?: string; code?: string; message?: string; status?: number }
  if (anyErr?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'File too large' })
  if ((err as { name?: string })?.name === 'MulterError') return res.status(400).json({ error: anyErr.message ?? 'Invalid upload' })
  if (anyErr?.type === 'entity.too.large') return res.status(413).json({ error: 'Payload too large' })
  if (anyErr?.status && anyErr.status < 500) return res.status(anyErr.status).json({ error: anyErr.message ?? 'Bad request' })
  console.error('[api] unhandled', err)
  res.status(500).json({ error: 'Internal server error' })
}

export function clientIp(req: Request): string | null {
  const ip = req.ip ?? null
  return ip && ip !== '::1' ? ip.replace(/^::ffff:/, '') : ip
}
