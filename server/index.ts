import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { runMigrations } from './db/migrate.js'
import { createPool } from './db/pool.js'
import { PgSettingsStore, SettingsManager } from './services/integrations/settings.js'
import { createStorage } from './storage/index.js'
import { createWorker } from './worker.js'

const config = loadConfig()
const db = createPool(config)
await runMigrations(db, (m) => console.log('[migrate]', m))
const ctx: import('./context.js').AppContext = { config, db, storage: createStorage(config) }
// dashboard-managed integration settings: applied on top of the environment before anything serves traffic
ctx.settings = new SettingsManager(ctx, process.env, new PgSettingsStore(db))
await ctx.settings.init()
ctx.settings.watch()
console.log(`[settings] integrations: ${ctx.settings.mode === 'db' ? 'dashboard-managed (dashboard > environment)' : 'environment only'}`)
const app = createApp(ctx)
if (config.QUEUE_WORKER === 'true') createWorker(ctx, (m) => console.log('[worker]', m)).start()
app.listen(config.PORT, () => console.log(`[api] listening on http://localhost:${config.PORT} (${config.NODE_ENV}, storage=${config.RESUME_STORAGE_PROVIDER})`))
