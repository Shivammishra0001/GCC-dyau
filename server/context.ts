import type { Config } from './config.js'
import type { Db } from './db/pool.js'
import type { SettingsManager } from './services/integrations/settings.js'
import type { ResumeStorage } from './storage/index.js'

/** Dependencies shared by every route module (built once in app.ts; swapped in tests). */
export type AppContext = {
  /** Effective configuration: environment merged with dashboard-managed integration settings. Mutated in place by SettingsManager so every route and worker sees changes without a restart. */
  config: Config
  db: Db
  /** Rebuilt by SettingsManager when storage settings change. */
  storage: ResumeStorage
  /** Absent in unit tests → integrations are environment-only. */
  settings?: SettingsManager
}
