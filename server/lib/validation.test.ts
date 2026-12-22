import { describe, expect, it } from 'vitest'
import { sniffResume } from '../services/resumes.js'
import { deviceFromUa, referrerHost } from '../services/analytics.js'
import { slugify } from './ids.js'
import { loadConfig } from '../config.js'

describe('sniffResume', () => {
  it('accepts a real PDF', () => {
    expect(sniffResume(Buffer.from('%PDF-1.7\n…'), 'cv.PDF')).toEqual({ ext: '.pdf', mime: 'application/pdf' })
  })
  it('accepts a docx (zip container)', () => {
    expect(sniffResume(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]), 'cv.docx').ext).toBe('.docx')
  })
  it('rejects an executable renamed to .pdf', () => {
    expect(() => sniffResume(Buffer.from('MZ\x90\x00\x03\x00\x00\x00'), 'cv.pdf')).toThrow(/does not match/)
  })
  it('rejects unsupported extensions', () => {
    expect(() => sniffResume(Buffer.from('%PDF-'), 'cv.exe')).toThrow(/PDF, DOC or DOCX/)
  })
})

describe('analytics helpers', () => {
  it('classifies devices', () => {
    expect(deviceFromUa('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile')).toBe('mobile')
    expect(deviceFromUa('Mozilla/5.0 (iPad; CPU OS 17_0)')).toBe('tablet')
    expect(deviceFromUa('Googlebot/2.1')).toBe('bot')
    expect(deviceFromUa('Mozilla/5.0 (Macintosh)')).toBe('desktop')
    expect(deviceFromUa(undefined)).toBe('unknown')
  })
  it('extracts referrer host and drops self-referrals', () => {
    expect(referrerHost('https://www.linkedin.com/feed/', 'dyau.ai')).toBe('linkedin.com')
    expect(referrerHost('https://www.dyau.ai/about', 'dyau.ai')).toBeNull()
    expect(referrerHost('not a url', 'dyau.ai')).toBeNull()
  })
})

describe('slugify', () => {
  it('produces url-safe slugs', () => {
    expect(slugify('Head of Engineering — Bengaluru (2026)!')).toBe('head-of-engineering-bengaluru-2026')
  })
})

describe('config', () => {
  it('rejects a short session secret', () => {
    expect(() => loadConfig({ DATABASE_URL: 'postgresql://x', SESSION_SECRET: 'short' } as NodeJS.ProcessEnv)).toThrow(/SESSION_SECRET/)
  })
  it('requires s3 credentials when provider is s3', () => {
    expect(() => loadConfig({ DATABASE_URL: 'postgresql://x', SESSION_SECRET: 'x'.repeat(40), RESUME_STORAGE_PROVIDER: 's3' } as NodeJS.ProcessEnv)).toThrow(/RESUME_STORAGE_BUCKET/)
  })
})
