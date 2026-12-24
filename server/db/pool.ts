import pg from 'pg'
import type { Config } from '../config.js'
import { connectionOptions } from './connection.js'

// DATE columns (effective dates, contract/PO/project dates) stay 'YYYY-MM-DD' strings instead of becoming local-midnight
// JS Dates that shift a day when serialised as UTC.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v)

export type Db = pg.Pool
export type Queryable = pg.Pool | pg.PoolClient

export function createPool(config: Config): pg.Pool {
  return new pg.Pool({
    ...connectionOptions(config),
    max: 10,
    idleTimeoutMillis: 30_000,
  })
}

/** Run `fn` inside a transaction; commits on success, rolls back on throw. */
export async function withTransaction<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}
