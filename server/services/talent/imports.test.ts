import { describe, expect, it } from 'vitest'
import { parseCsv } from './imports.js'

describe('parseCsv (import metadata)', () => {
  it('maps common header aliases to canonical columns and keeps quoted commas', () => {
    const rows = parseCsv('Name,E-mail,Mobile,File,Skills\n"Rao, Asha",asha@example.com,+971 50 123 4567,asha-cv.pdf,"Workday, Payroll"\n')
    expect(rows).toEqual([{ full_name: 'Rao, Asha', email: 'asha@example.com', phone: '+971 50 123 4567', filename: 'asha-cv.pdf', skills: 'Workday, Payroll' }])
  })

  it('handles CRLF, BOM, doubled quotes and blank lines; drops empty cells', () => {
    const rows = parseCsv('\uFEFFemail,notes\r\na@example.com,"said ""hello"""\r\n\r\nb@example.com,\r\n')
    expect(rows).toEqual([{ email: 'a@example.com', notes: 'said "hello"' }, { email: 'b@example.com' }])
  })

  it('returns no rows without a header and at least one data row', () => {
    expect(parseCsv('email')).toEqual([])
    expect(parseCsv('')).toEqual([])
  })
})
