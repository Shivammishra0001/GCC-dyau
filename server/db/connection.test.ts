import { describe, expect, it } from 'vitest'
import { connectionOptions } from './connection.js'

describe('connectionOptions', () => {
  it('removes sslmode from a managed-provider URL and enables SSL', () => {
    const o = connectionOptions({ DATABASE_URL: 'postgresql://u:p@host:25060/dyau?sslmode=require', DATABASE_SSL: 'false' })
    expect(o.connectionString).toBe('postgresql://u:p@host:25060/dyau')
    expect(o.ssl).toEqual({ rejectUnauthorized: false })
  })
  it('keeps a plain local URL without SSL', () => {
    const o = connectionOptions({ DATABASE_URL: 'postgresql://mac@localhost:5432/gcc', DATABASE_SSL: 'false' })
    expect(o.connectionString).toBe('postgresql://mac@localhost:5432/gcc')
    expect(o.ssl).toBeUndefined()
  })
  it('honours DATABASE_SSL=true and other query parameters', () => {
    const o = connectionOptions({ DATABASE_URL: 'postgresql://u:p@host/db?application_name=dyau&sslmode=disable', DATABASE_SSL: 'true' })
    expect(o.connectionString).toBe('postgresql://u:p@host/db?application_name=dyau')
    expect(o.ssl).toEqual({ rejectUnauthorized: false })
  })
})
