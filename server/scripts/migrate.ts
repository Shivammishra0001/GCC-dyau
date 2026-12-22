import { loadConfig } from '../config.js'
import { runMigrations } from '../db/migrate.js'
import { createPool } from '../db/pool.js'

const db = createPool(loadConfig())
const applied = await runMigrations(db, (m) => console.log('[migrate]', m))
console.log(applied.length ? `applied ${applied.length} migration(s)` : 'database is up to date')
await db.end()
