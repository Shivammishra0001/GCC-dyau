import { describe, expect, it } from 'vitest'
import { parseClamdReply, scanBuffer, scannerConfigured } from './scan.js'

describe('ClamAV INSTREAM client', () => {
  it('parses clamd replies', () => {
    expect(parseClamdReply('stream: OK\0')).toEqual({ status: 'clean', detail: null })
    expect(parseClamdReply('stream: Eicar-Test-Signature FOUND\0')).toEqual({ status: 'infected', detail: 'Eicar-Test-Signature' })
    expect(parseClamdReply('INSTREAM size limit exceeded. ERROR\0').status).toBe('failed')
    expect(parseClamdReply('').status).toBe('failed')
  })
  it('records "skipped" (never "clean") when no scanner is configured', async () => {
    expect(scannerConfigured({ CLAMAV_HOST: undefined })).toBe(false)
    const r = await scanBuffer({ CLAMAV_HOST: undefined, CLAMAV_PORT: 3310 }, Buffer.from('x'))
    expect(r.status).toBe('skipped')
  })
  it('reports a connection failure as "failed" rather than throwing', async () => {
    const r = await scanBuffer({ CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: 1 }, Buffer.from('x'), 2000)
    expect(r.status).toBe('failed')
    expect(r.detail).toMatch(/clamd/)
  })
})
