import { describe, expect, it } from 'vitest'
import { DRIVE_SCOPES, DRIVE_SCOPE_EXTENDED, driveFileName, extensionForMime } from './driveConnection.js'

describe('Drive connection helpers', () => {
  it('names files by candidate reference and version, never by the original filename', () => {
    expect(driveFileName('GCC-CAN-000123', 'ignored', 2, 'application/pdf')).toBe('GCC-CAN-000123-v2.pdf')
    expect(driveFileName('GCC-CAN-000001', 'x', 1, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe('GCC-CAN-000001-v1.docx')
    expect(driveFileName(null, '0f3a9c21-aaaa-bbbb', 1, 'application/msword')).toBe('GCC-CAN-0f3a9c21-v1.doc')
  })
  it('falls back to .bin for an unknown mime type', () => {
    expect(extensionForMime('application/octet-stream')).toBe('.bin')
  })
  it('requests only drive.file + email by default; full drive access is a separate opt-in scope', () => {
    expect(DRIVE_SCOPES).toEqual(['https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/userinfo.email'])
    expect(DRIVE_SCOPES).not.toContain(DRIVE_SCOPE_EXTENDED)
  })
})
