import type { Config } from '../config.js'

/**
 * Connection options for pg. Managed providers (DigitalOcean, Heroku, Render) append `?sslmode=require`
 * to DATABASE_URL; pg-connection-string treats that as verify-full and it overrides any explicit `ssl`
 * option, which fails against provider CAs. The query parameter is removed here so DATABASE_SSL (or a
 * non-disabled sslmode) decides, with the provider's certificate accepted as the documented setup.
 */
export function connectionOptions(config: Pick<Config, 'DATABASE_URL' | 'DATABASE_SSL'>): { connectionString: string; ssl: { rejectUnauthorized: false } | undefined } {
  const url = new URL(config.DATABASE_URL)
  const sslmode = url.searchParams.get('sslmode')
  url.searchParams.delete('sslmode')
  const wantsSsl = config.DATABASE_SSL === 'true' || (sslmode !== null && sslmode !== 'disable')
  return { connectionString: url.toString(), ssl: wantsSsl ? { rejectUnauthorized: false } : undefined }
}
