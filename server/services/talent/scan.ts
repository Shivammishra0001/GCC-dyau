import { Socket } from 'node:net'
import type { Config } from '../../config.js'

/**
 * Virus scan through a ClamAV daemon (clamd INSTREAM protocol) when CLAMAV_HOST is configured. Without a daemon the
 * stage is recorded as `skipped`, never as `clean`. The file itself is never written to disk here.
 */
export type ScanOutcome = { status: 'clean' | 'infected' | 'skipped' | 'failed'; detail: string | null }

export const scannerConfigured = (c: Pick<Config, 'CLAMAV_HOST'>) => Boolean(c.CLAMAV_HOST)

const CHUNK = 64 * 1024

export function parseClamdReply(reply: string): ScanOutcome {
  const text = reply.replace(/\0/g, '').trim()
  if (/\bOK$/.test(text)) return { status: 'clean', detail: null }
  const found = text.match(/:\s*(.+?)\s+FOUND$/)
  if (found) return { status: 'infected', detail: found[1] }
  return { status: 'failed', detail: text.slice(0, 200) || 'empty reply from clamd' }
}

export function scanBuffer(c: Pick<Config, 'CLAMAV_HOST' | 'CLAMAV_PORT'>, buffer: Buffer, timeoutMs = 30_000): Promise<ScanOutcome> {
  if (!c.CLAMAV_HOST) return Promise.resolve({ status: 'skipped', detail: 'No virus scanner configured (CLAMAV_HOST).' })
  return new Promise((resolve) => {
    const sock = new Socket()
    let reply = ''
    let done = false
    const finish = (o: ScanOutcome) => { if (done) return; done = true; sock.destroy(); resolve(o) }
    sock.setTimeout(timeoutMs, () => finish({ status: 'failed', detail: 'clamd timed out' }))
    sock.on('error', (e) => finish({ status: 'failed', detail: `clamd connection failed: ${e.message}` }))
    sock.on('data', (d) => { reply += d.toString('utf8') })
    sock.on('close', () => finish(parseClamdReply(reply)))
    sock.connect(c.CLAMAV_PORT, c.CLAMAV_HOST!, () => {
      sock.write('zINSTREAM\0')
      for (let off = 0; off < buffer.length; off += CHUNK) {
        const part = buffer.subarray(off, Math.min(off + CHUNK, buffer.length))
        const len = Buffer.alloc(4)
        len.writeUInt32BE(part.length, 0)
        sock.write(len)
        sock.write(part)
      }
      sock.write(Buffer.alloc(4)) // zero-length chunk terminates the stream
    })
  })
}
