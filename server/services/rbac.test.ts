import { describe, expect, test } from 'vitest'
import { assignableRoles, can, portalOnly, roles, workspaceFor } from './rbac.js'

describe('rbac with multiple roles per user', () => {
  test('grants a permission when any held role carries it (single role still works)', () => {
    expect(can('viewer', 'applications.decide')).toBe(false)
    expect(can(['viewer', 'recruiter'], 'applications.decide')).toBe(true)
    expect(can(['interviewer', 'hr_manager'], 'team.manage')).toBe(true)
    expect(can(undefined, 'jobs.manage')).toBe(false)
    expect(can([], 'jobs.manage')).toBe(false)
  })

  test('portal roles hold no admin permission and are detected as portal-only', () => {
    for (const p of ['jobs.manage', 'applications.view', 'talent.view', 'hr.view', 'org.view'] as const) {
      expect(can(['employee'], p)).toBe(false)
      expect(can(['client'], p)).toBe(false)
    }
    expect(portalOnly(['employee'])).toBe(true)
    expect(portalOnly(['employee', 'client'])).toBe(true)
    expect(portalOnly(['employee', 'recruiter'])).toBe(false)
    expect(portalOnly([])).toBe(false)
  })

  test('workspace follows the strongest held role', () => {
    expect(workspaceFor(['admin', 'hr_manager'])).toBe('/admin/dashboard')
    expect(workspaceFor(['hr_manager', 'recruiter'])).toBe('/admin/hr')
    expect(workspaceFor(['recruiter'])).toBe('/admin/hr')
    expect(workspaceFor(['finance_manager'])).toBe('/admin/finance')
    expect(workspaceFor(['employee'])).toBe('/portal')
    expect(workspaceFor(['viewer'])).toBe('/admin/dashboard')
  })

  test('role ceiling: admins grant everything but super_admin, HR managers a limited set, others nothing', () => {
    expect(assignableRoles(['admin'])).toEqual(roles.filter((r) => r !== 'super_admin'))
    expect(assignableRoles(['hr_manager'])).toEqual(['recruiter', 'interviewer', 'viewer', 'employee'])
    expect(assignableRoles(['recruiter'])).toEqual([])
    expect(assignableRoles(['hr_manager', 'admin'])).toContain('finance_manager')
  })

  test('HR managers have recruitment + team + organisation, not integrations or settings', () => {
    expect(can(['hr_manager'], 'jobs.delete')).toBe(true)
    expect(can(['hr_manager'], 'org.manage')).toBe(true)
    expect(can(['hr_manager'], 'integrations.manage')).toBe(false)
    expect(can(['hr_manager'], 'settings.manage')).toBe(false)
    expect(can(['hr_manager'], 'talent.configure')).toBe(false)
  })
})
