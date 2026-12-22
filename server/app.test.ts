import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { createPool } from './db/pool.js'
import { createStorage } from './storage/index.js'

/** Integration tests against the real local database (DATABASE_URL from the environment). */
const config = loadConfig({ ...process.env, NODE_ENV: 'test', SESSION_SECRET: process.env.SESSION_SECRET ?? 'test-secret-test-secret-test-secret-1234' })
const db = createPool(config)
const app = createApp({ config, db, storage: createStorage(config) })

describe('API security', () => {
  it('health reports database connectivity', async () => {
    const r = await request(app).get('/api/health')
    expect(r.status).toBe(200)
    expect(r.body.ok).toBe(true)
  })
  it('blocks admin routes without a session', async () => {
    for (const p of ['/api/admin/dashboard', '/api/admin/jobs', '/api/admin/candidates', '/api/admin/applications', '/api/admin/analytics', '/api/admin/activity', '/api/admin/content/settings']) {
      const r = await request(app).get(p).set('x-requested-with', 'fetch')
      expect(r.status, p).toBe(401)
    }
  })
  it('rejects state-changing admin calls without the CSRF header', async () => {
    const r = await request(app).post('/api/admin/auth/login').send({ email: 'a@b.co', password: 'x' })
    expect(r.status).toBe(403)
  })
  it('rejects cross-origin admin calls', async () => {
    const r = await request(app).post('/api/admin/auth/login').set('x-requested-with', 'fetch').set('origin', 'https://evil.example').send({ email: 'a@b.co', password: 'x' })
    expect(r.status).toBe(403)
  })
  it('validates public application input', async () => {
    const r = await request(app).post('/api/jobs/00000000-0000-0000-0000-000000000000/apply').field('fullName', 'A').field('email', 'bad')
    expect(r.status).toBe(400)
    expect(r.body.error).toBe('Validation failed')
  })
  it('returns 404 for unpublished jobs', async () => {
    const r = await request(app).get('/api/jobs/does-not-exist')
    expect(r.status).toBe(404)
  })
  it('sets security headers', async () => {
    const r = await request(app).get('/api/health')
    expect(r.headers['content-security-policy']).toContain("default-src 'self'")
    expect(r.headers['x-content-type-options']).toBe('nosniff')
    expect(r.headers['x-powered-by']).toBeUndefined()
  })
  it('records analytics events with anonymous cookies only', async () => {
    const r = await request(app).post('/api/events').send({ event: 'page_view', path: '/test-suite' })
    expect(r.status).toBe(204)
    const cookies = (r.headers['set-cookie'] as unknown as string[]) ?? []
    expect(cookies.some((c) => c.startsWith('dy_vid=') && /HttpOnly/i.test(c))).toBe(true)
  })
})
