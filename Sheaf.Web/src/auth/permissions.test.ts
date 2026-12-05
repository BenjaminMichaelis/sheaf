import { describe, expect, it } from 'vitest'
import { can, grantableRoles, type ChurchRole } from './permissions'

describe('can', () => {
  it.each<[ChurchRole, boolean, boolean]>([
    ['Leader', false, false],
    ['Coordinator', false, false],
    ['Staff', true, false],
    ['Admin', true, true],
  ])('can_%s_OffersGroupManagement%sAndChurchSettings%s', (role, manages, managesChurch) => {
    expect(can(role, 'manageGroups')).toBe(manages)
    expect(can(role, 'managePeople')).toBe(manages)
    expect(can(role, 'recordEndedGroups')).toBe(manages)
    expect(can(role, 'manageChurch')).toBe(managesChurch)
    expect(can(role, 'manageMemberships')).toBe(managesChurch)
  })

  it('can_NoChurchSelected_OffersNothing', () => {
    expect(can(null, 'manageGroups')).toBe(false)
    expect(can(undefined, 'manageChurch')).toBe(false)
  })
})

describe('grantableRoles', () => {
  it.each<[ChurchRole, ChurchRole[]]>([
    ['Leader', ['Leader']],
    ['Staff', ['Leader', 'Coordinator', 'Staff']],
    ['Admin', ['Leader', 'Coordinator', 'Staff', 'Admin']],
  ])('grantableRoles_%s_OffersOwnRoleAndBelow', (role, expected) => {
    expect(grantableRoles(role)).toEqual(expected)
  })

  it('grantableRoles_NoChurchSelected_OffersNothing', () => {
    expect(grantableRoles(null)).toEqual([])
  })
})
