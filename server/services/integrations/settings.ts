import { loadConfig, normaliseEnv, type Config } from '../../config.js'
import type { Queryable } from '../../db/pool.js'
import { makeCipher } from '../../lib/crypto.js'
import { badRequest, conflict } from '../../lib/errors.js'
import { createStorage, type ResumeStorage } from '../../storage/index.js'
import { INTEGRATIONS, integrationById, SECRET_KEYS, type CheckResult, type FieldDef, type IntegrationStatus } from './registry.js'

/**
 * Dashboard-managed integration settings.
 *
 * Precedence: dashboard (database, encrypted) > server environment > built-in default. The merged result is validated
 * with the same zod schema as the environment (server/config.ts) and written into the shared `ctx.config` object in
 * place, so every route and the background worker use the new values immediately. Other processes (extra replicas,
 * a dedicated worker) poll a version counter and reload within `watch` interval. `INTEGRATION_SETTINGS=env` locks
 * the dashboard: overrides are ignored and the UI is read-only.
 *
 * Secrets: encrypted at rest (AES-256-GCM) and decrypted only into this process's memory; the API never returns a
 * secret, only whether it is set and where the effective value comes from.
 */
export type SettingRow = { key: string; value_enc: string; is_secret: boolean; updated_by: string | null; updated_at: Date | string }
export type StatusRow = { integration: string; status: IntegrationStatus; detail: string | null; checks: CheckResult['checks']; checked_at: Date | string; checked_by: string | null }
export interface SettingsStore {
  loadAll(): Promise<SettingRow[]>
  upsert(key: string, valueEnc: string, isSecret: boolean, adminId: string | null): Promise<void>
  remove(keys: string[]): Promise<void>
  bump(): Promise<number>
  version(): Promise<number>
  saveStatus(integration: string, result: CheckResult, adminId: string | null): Promise<void>
  loadStatuses(): Promise<StatusRow[]>
  actorEmail?(adminId: string): Promise<string | null>
}

export class PgSettingsStore implements SettingsStore {
  private db: Queryable
  constructor(db: Queryable) { this.db = db }
  async loadAll() { return (await this.db.query<SettingRow>('SELECT key, value_enc, is_secret, updated_by, updated_at FROM integration_settings')).rows }
  async upsert(key: string, valueEnc: string, isSecret: boolean, adminId: string | null) {
    await this.db.query('INSERT INTO integration_settings (key, value_enc, is_secret, updated_by, updated_at) VALUES ($1,$2,$3,$4,now()) ON CONFLICT (key) DO UPDATE SET value_enc = EXCLUDED.value_enc, is_secret = EXCLUDED.is_secret, updated_by = EXCLUDED.updated_by, updated_at = now()', [key, valueEnc, isSecret, adminId])
  }
  async remove(keys: string[]) { if (keys.length) await this.db.query('DELETE FROM integration_settings WHERE key = ANY($1)', [keys]) }
  async bump() { return Number((await this.db.query<{ version: string }>('UPDATE integration_settings_meta SET version = version + 1, updated_at = now() WHERE id = 1 RETURNING version')).rows[0]?.version ?? 0) }
  async version() { return Number((await this.db.query<{ version: string }>('SELECT version FROM integration_settings_meta WHERE id = 1')).rows[0]?.version ?? 0) }
  async saveStatus(integration: string, r: CheckResult, adminId: string | null) {
    await this.db.query('INSERT INTO integration_status (integration, status, detail, checks, checked_at, checked_by) VALUES ($1,$2,$3,$4,now(),$5) ON CONFLICT (integration) DO UPDATE SET status = EXCLUDED.status, detail = EXCLUDED.detail, checks = EXCLUDED.checks, checked_at = now(), checked_by = EXCLUDED.checked_by', [integration, r.status, r.detail, JSON.stringify(r.checks), adminId])
  }
  async loadStatuses() { return (await this.db.query<StatusRow>('SELECT integration, status, detail, checks, checked_at, checked_by FROM integration_status')).rows }
  async actorEmail(adminId: string) { return (await this.db.query<{ email: string }>('SELECT email FROM admin_users WHERE id = $1', [adminId])).rows[0]?.email ?? null }
}

/** In-memory store for unit tests. */
export class MemorySettingsStore implements SettingsStore {
  rows = new Map<string, SettingRow>()
  statuses = new Map<string, StatusRow>()
  v = 0
  async loadAll() { return [...this.rows.values()] }
  async upsert(key: string, value_enc: string, is_secret: boolean, updated_by: string | null) { this.rows.set(key, { key, value_enc, is_secret, updated_by, updated_at: new Date() }) }
  async remove(keys: string[]) { for (const k of keys) this.rows.delete(k) }
  async bump() { return ++this.v }
  async version() { return this.v }
  async saveStatus(integration: string, r: CheckResult, checked_by: string | null) { this.statuses.set(integration, { integration, status: r.status, detail: r.detail, checks: r.checks, checked_at: new Date(), checked_by }) }
  async loadStatuses() { return [...this.statuses.values()] }
}

export type FieldView = FieldDef & { source: 'dashboard' | 'environment' | 'default'; set: boolean; value: string | null }
export type IntegrationView = {
  id: string; name: string; description: string; docs: string; fields: FieldView[]
  status: IntegrationStatus; detail: string | null; checks: CheckResult['checks']; checkedAt: string | null
  lastChangedAt: string | null; lastChangedBy: string | null
}
export type SettingsMode = 'db' | 'env'
type Host = { config: Config; db: Queryable; storage: ResumeStorage }

// any of these changing rebuilds the storage object (Google Drive storage also depends on the OAuth client and folder settings)
const STORAGE_KEYS = ['RESUME_STORAGE_PROVIDER', 'RESUME_STORAGE_DIR', 'RESUME_STORAGE_BUCKET', 'RESUME_STORAGE_REGION', 'RESUME_STORAGE_ENDPOINT', 'RESUME_STORAGE_ACCESS_KEY', 'RESUME_STORAGE_SECRET_KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_DRIVE_FOLDER_ID', 'GOOGLE_SHARED_DRIVE_ID']

export class SettingsManager {
  readonly mode: SettingsMode
  private host: Host
  private baseEnv: NodeJS.ProcessEnv
  private store: SettingsStore
  private cipher: ReturnType<typeof makeCipher>
  private fetchImpl: typeof fetch
  private overrides: Record<string, string> = {}
  private meta: Record<string, { by: string | null; at: string }> = {}
  private version = 0
  private timer: NodeJS.Timeout | null = null
  readonly dedicatedKey: boolean

  constructor(host: Host, baseEnv: NodeJS.ProcessEnv, store: SettingsStore, opts: { fetchImpl?: typeof fetch } = {}) {
    this.host = host
    this.baseEnv = normaliseEnv(baseEnv)
    this.store = store
    this.fetchImpl = opts.fetchImpl ?? fetch
    const base = loadConfig(baseEnv)
    this.mode = base.INTEGRATION_SETTINGS
    this.dedicatedKey = Boolean(base.TOKEN_ENCRYPTION_KEY)
    this.cipher = makeCipher(base.TOKEN_ENCRYPTION_KEY ?? base.SESSION_SECRET)
  }

  /** Loads overrides from the store and applies them (no-op in env mode). Safe to call again to reload. */
  async init() {
    const rows = await this.store.loadAll()
    const next: Record<string, string> = {}
    const meta: typeof this.meta = {}
    for (const r of rows) {
      try { next[r.key] = this.cipher.decrypt(r.value_enc) } catch { console.error(`[settings] cannot decrypt ${r.key}; was TOKEN_ENCRYPTION_KEY / SESSION_SECRET changed? Ignoring it.`); continue }
      meta[r.key] = { by: r.updated_by, at: new Date(r.updated_at).toISOString() }
    }
    this.version = await this.store.version()
    if (this.mode === 'env') { this.overrides = {}; this.meta = meta; this.apply({}); return }
    try { this.apply(next) } catch (e) { console.error(`[settings] stored settings are invalid, running on the environment only: ${(e as Error).message}`); this.apply({}); return }
    this.overrides = next
    this.meta = meta
  }

  /** Polls the version counter so other processes pick up dashboard changes without a restart. */
  watch(intervalMs = 30_000) {
    if (this.timer) return
    this.timer = setInterval(() => { void this.store.version().then(async (v) => { if (v !== this.version) await this.init() }).catch(() => {}) }, intervalMs)
    this.timer.unref()
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null }

  effectiveConfig(overrides: Record<string, string>) { return loadConfig({ ...this.baseEnv, ...overrides }) }

  private apply(overrides: Record<string, string>) {
    const cfg = this.effectiveConfig(overrides)
    const storageChanged = STORAGE_KEYS.some((k) => (this.host.config as unknown as Record<string, unknown>)[k] !== (cfg as unknown as Record<string, unknown>)[k])
    const target = this.host.config as unknown as Record<string, unknown>
    for (const k of Object.keys(target)) delete target[k]
    Object.assign(target, cfg)
    if (storageChanged) this.host.storage = createStorage(cfg)
  }

  sourceOf(key: string): FieldView['source'] { if (key in this.overrides) return 'dashboard'; return this.baseEnv[key] ? 'environment' : 'default' }

  async describe(): Promise<{ mode: SettingsMode; dedicatedKey: boolean; integrations: IntegrationView[] }> {
    const statuses = new Map((await this.store.loadStatuses()).map((s) => [s.integration, s]))
    const cfg = this.host.config as unknown as Record<string, unknown>
    const emails = new Map<string, string | null>()
    const emailOf = async (id: string | null) => { if (!id) return null; if (!emails.has(id)) emails.set(id, this.store.actorEmail ? await this.store.actorEmail(id) : id); return emails.get(id) ?? null }
    const integrations: IntegrationView[] = []
    for (const def of INTEGRATIONS) {
      const fields: FieldView[] = def.fields.map((f) => {
        const v = cfg[f.key]
        const set = v !== undefined && v !== null && String(v) !== ''
        return { ...f, source: this.sourceOf(f.key), set, value: f.kind === 'secret' ? null : set ? String(v) : null }
      })
      const changed = def.fields.map((f) => this.meta[f.key]).filter(Boolean).sort((a, b) => (a.at < b.at ? 1 : -1))[0] ?? null
      const st = statuses.get(def.id)
      integrations.push({ id: def.id, name: def.name, description: def.description, docs: def.docs, fields, status: st?.status ?? 'not_configured', detail: st?.detail ?? null, checks: st?.checks ?? [], checkedAt: st ? new Date(st.checked_at).toISOString() : null, lastChangedAt: changed?.at ?? null, lastChangedBy: changed ? await emailOf(changed.by) : null })
    }
    return { mode: this.mode, dedicatedKey: this.dedicatedKey, integrations }
  }

  /** Validates and persists one integration's values. `null` clears a dashboard value (falls back to the environment); an empty secret keeps the stored one. */
  async save(integrationId: string, values: Record<string, string | null>, adminId: string | null): Promise<{ changed: string[]; result: CheckResult }> {
    if (this.mode === 'env') throw conflict('Integration settings are locked to the server environment (INTEGRATION_SETTINGS=env).')
    const def = integrationById(integrationId)
    if (!def) throw badRequest(`Unknown integration ${integrationId}`)
    const fields = new Map(def.fields.map((f) => [f.key, f]))
    const next = { ...this.overrides }
    const changed: string[] = []
    for (const [k, raw] of Object.entries(values)) {
      const f = fields.get(k)
      if (!f) throw badRequest(`${k} does not belong to ${def.name}.`)
      const v = raw === null ? null : String(raw).trim()
      if (v === null || (v === '' && f.kind !== 'secret')) { if (k in next) { delete next[k]; changed.push(k) } continue }
      if (v === '') continue // secret left untouched
      if (f.kind === 'number' && !/^\d+(\.\d+)?$/.test(v)) throw badRequest(`${f.label} must be a number.`)
      if (f.kind === 'url' && !/^https?:\/\//i.test(v)) throw badRequest(`${f.label} must start with http:// or https://.`)
      if (f.kind === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw badRequest(`${f.label} must be an email address.`)
      if (f.kind === 'select' && !f.options?.some((o) => o.value === v)) throw badRequest(`${f.label}: "${v}" is not an option.`)
      if (v.length > 4000) throw badRequest(`${f.label} is too long.`)
      if (next[k] !== v) { next[k] = v; changed.push(k) }
    }
    try { this.effectiveConfig(next) } catch (e) { throw badRequest((e as Error).message.replace(/^Invalid environment: /, '')) }
    for (const k of changed) {
      if (k in next) await this.store.upsert(k, this.cipher.encrypt(next[k]), SECRET_KEYS.has(k), adminId)
      else await this.store.remove([k])
      this.meta[k] = { by: adminId, at: new Date().toISOString() }
      if (!(k in next)) delete this.meta[k]
    }
    if (changed.length) this.version = await this.store.bump()
    this.apply(next)
    this.overrides = next
    const result = await this.check(integrationId, adminId)
    return { changed, result }
  }

  /** Removes every dashboard value of one integration so the environment applies again. */
  async reset(integrationId: string, adminId: string | null) {
    if (this.mode === 'env') throw conflict('Integration settings are locked to the server environment (INTEGRATION_SETTINGS=env).')
    const def = integrationById(integrationId)
    if (!def) throw badRequest(`Unknown integration ${integrationId}`)
    const keys = def.fields.map((f) => f.key).filter((k) => k in this.overrides)
    const next = { ...this.overrides }
    for (const k of keys) { delete next[k]; delete this.meta[k] }
    await this.store.remove(keys)
    if (keys.length) this.version = await this.store.bump()
    this.apply(next)
    this.overrides = next
    const result = await this.check(integrationId, adminId)
    return { changed: keys, result }
  }

  /** Runs the live connection check and records the result (what the dashboard shows). */
  async check(integrationId: string, adminId: string | null): Promise<CheckResult> {
    const def = integrationById(integrationId)
    if (!def) throw badRequest(`Unknown integration ${integrationId}`)
    let result: CheckResult
    try { result = await def.check({ config: this.host.config, db: this.host.db, fetchImpl: this.fetchImpl }) } catch (e) { result = { status: 'error', detail: (e as Error).message.slice(0, 300), checks: [] } }
    await this.store.saveStatus(def.id, result, adminId)
    return result
  }

  async checkAll(adminId: string | null) {
    const out: Record<string, CheckResult> = {}
    await Promise.all(INTEGRATIONS.map(async (d) => { out[d.id] = await this.check(d.id, adminId) }))
    return out
  }
}
