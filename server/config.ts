import { z } from 'zod'

/**
 * Typed environment. Secrets never reach the browser: nothing here is prefixed VITE_.
 * See .env.example for every variable and docs/DEPLOYMENT.md for production values.
 */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(8787),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_SSL: z.enum(['true', 'false']).default('false'),
  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  SESSION_TTL_HOURS: z.coerce.number().positive().default(12),
  PUBLIC_ORIGIN: z.string().url().optional(),
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
  RESUME_STORAGE_PROVIDER: z.enum(['local', 'db', 's3', 'google_drive']).default('local'), // google_drive: staged in PostgreSQL, then moved to the connected Drive
  RESUME_STORAGE_DIR: z.string().default('storage/resumes'),
  RESUME_MAX_MB: z.coerce.number().positive().max(10).default(10),
  JD_MAX_MB: z.coerce.number().positive().max(25).default(10),       // uploaded job descriptions (PDF/DOCX) for AI extraction
  RESUME_STORAGE_BUCKET: z.string().optional(),
  RESUME_STORAGE_REGION: z.string().optional(),
  RESUME_STORAGE_ENDPOINT: z.string().optional(),
  RESUME_STORAGE_ACCESS_KEY: z.string().optional(),
  RESUME_STORAGE_SECRET_KEY: z.string().optional(),
  EMAIL_PROVIDER: z.enum(['none', 'resend']).default('none'),
  EMAIL_PROVIDER_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
  ADMIN_NOTIFY_EMAIL: z.string().optional(),
  STATIC_DIR: z.string().default('dist'),
  // --- recruitment automation ---
  QUEUE_WORKER: z.enum(['true', 'false']).default('true'),
  AI_PROVIDER: z.enum(['auto', 'anthropic', 'ollama', 'openai_compatible', 'none']).default('auto'),
  ANTHROPIC_API_KEY: z.string().optional(),
  AI_BASE_URL: z.string().url().optional(),   // OpenAI-compatible endpoint, e.g. http://127.0.0.1:11434/v1 (Ollama) or https://router.huggingface.co/v1
  AI_API_KEY: z.string().optional(),          // bearer token for AI_BASE_URL (Hugging Face token; Ollama ignores it)
  AI_MODEL: z.string().optional(),            // defaults to claude-opus-5-5 for Anthropic; required for openai_compatible
  AI_EMBED_MODEL: z.string().optional(),      // embeddings for semantic matching (Ollama: bge-m3; OpenAI-compatible: e.g. BAAI/bge-m3)
  AI_LIGHT_MODEL: z.string().optional(),      // small model for classification / normalisation (e.g. qwen2.5:1.5b)
  // --- candidate sourcing (Scraping module). Credentials stay here, never in the database or the browser ---
  SOURCING_FEED_URL: z.string().url().optional(),      // licensed provider implementing docs/SOURCING.md contract
  SOURCING_FEED_TOKEN: z.string().optional(),
  SOURCING_FEED_NAME: z.string().optional(),
  SOURCING_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(90), // external profiles not shortlisted are deleted after this
  LINKEDIN_TALENT_CLIENT_ID: z.string().optional(),
  LINKEDIN_TALENT_CLIENT_SECRET: z.string().optional(),
  NAUKRI_API_KEY: z.string().optional(),
  AI_TIMEOUT_MS: z.coerce.number().int().positive().default(300_000),
  AI_CONTEXT_TOKENS: z.coerce.number().int().min(2048).default(16_384), // Ollama num_ctx; also sizes the prompt budget for local models
  AI_SCREENING: z.enum(['auto', 'off']).default('auto'),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_REDIRECT_URI: z.string().url().optional(),
  TOKEN_ENCRYPTION_KEY: z.string().optional(),
  // --- Talent Data Bank ---
  GOOGLE_DRIVE_FOLDER_ID: z.string().optional(),   // optional pre-created root folder; otherwise "GCC Talent Data Bank" is created on connect
  GOOGLE_SHARED_DRIVE_ID: z.string().optional(),   // Google Workspace shared drive to use instead of My Drive
  CLAMAV_HOST: z.string().optional(),              // clamd host for INSTREAM scanning; unset → scans are recorded as skipped
  CLAMAV_PORT: z.coerce.number().int().positive().default(3310),
  RESUME_RETENTION_DAYS: z.coerce.number().int().min(30).max(3650).default(730), // default retention for talent-bank profiles (consent-based)
  AI_VISION_MODEL: z.string().optional(),          // local vision model for OCR of scanned resumes (e.g. qwen3-vl:4b); unset → scanned PDFs are flagged needs_ocr
  COMPANY_NAME: z.string().default('Dyau'),
  // db: administrators manage integration settings in the dashboard (stored encrypted; dashboard > environment). env: environment only, dashboard read-only.
  INTEGRATION_SETTINGS: z.enum(['db', 'env']).default('db'),
})

export type Config = z.infer<typeof schema>
/** Every accepted configuration key (dashboard-managed integration fields must be a subset). */
export const configKeys = Object.keys(schema.shape)

/** OLLAMA_* names are accepted as aliases of the AI_* keys; blank values in an env file count as unset. */
export function normaliseEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...env }
  const pick = (...keys: string[]) => keys.map((k) => env[k]).find((v) => v && v.trim())
  e.AI_BASE_URL = pick('AI_BASE_URL', 'OLLAMA_BASE_URL')
  e.AI_MODEL = pick('AI_MODEL', 'OLLAMA_CHAT_MODEL')
  e.AI_EMBED_MODEL = pick('AI_EMBED_MODEL', 'OLLAMA_EMBED_MODEL')
  e.AI_LIGHT_MODEL = pick('AI_LIGHT_MODEL', 'OLLAMA_LIGHT_MODEL')
  for (const k of ['AI_API_KEY', 'ANTHROPIC_API_KEY', 'PUBLIC_ORIGIN', 'GOOGLE_REDIRECT_URI', 'EMAIL_FROM', 'ADMIN_NOTIFY_EMAIL', 'SOURCING_FEED_URL', 'SOURCING_FEED_TOKEN', 'SOURCING_FEED_NAME', 'LINKEDIN_TALENT_CLIENT_ID', 'LINKEDIN_TALENT_CLIENT_SECRET', 'NAUKRI_API_KEY', 'GOOGLE_DRIVE_FOLDER_ID', 'GOOGLE_SHARED_DRIVE_ID', 'CLAMAV_HOST', 'AI_VISION_MODEL']) if (e[k] !== undefined && !e[k]!.trim()) delete e[k]
  return e
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(normaliseEnv(env))
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
    throw new Error(`Invalid environment: ${issues}`)
  }
  const c = parsed.data
  if (c.RESUME_STORAGE_PROVIDER === 's3' && !(c.RESUME_STORAGE_BUCKET && c.RESUME_STORAGE_ACCESS_KEY && c.RESUME_STORAGE_SECRET_KEY)) {
    throw new Error('RESUME_STORAGE_PROVIDER=s3 requires RESUME_STORAGE_BUCKET, RESUME_STORAGE_ACCESS_KEY and RESUME_STORAGE_SECRET_KEY')
  }
  return c
}
