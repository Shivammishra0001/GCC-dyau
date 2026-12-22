import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

/** AES-256-GCM for OAuth tokens at rest; key derived from SESSION_SECRET (or TOKEN_ENCRYPTION_KEY when set). */
export function makeCipher(secret: string) {
  const key = createHash('sha256').update(`token-encryption:${secret}`).digest()
  return {
    encrypt(plain: string) {
      const iv = randomBytes(12)
      const c = createCipheriv('aes-256-gcm', key, iv)
      const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()])
      return `${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${enc.toString('base64url')}`
    },
    decrypt(token: string) {
      const [iv, tag, data] = token.split('.')
      const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'))
      d.setAuthTag(Buffer.from(tag, 'base64url'))
      return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8')
    },
  }
}
