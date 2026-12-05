import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { components } from '@/api/schema'
import { json, mockApi, renderApp, signedInUser, type ChurchRole } from '@/test/renderApp'
import Invitations from './Invitations'

type Invitation = components['schemas']['InvitationResponse']

const settings = { name: 'Church 1', timeZoneId: 'America/Chicago', groupLabel: 'Group', groupLabelPlural: 'Groups' }

const invitation = (changes: Partial<Invitation>): Invitation => ({
  id: 'i-1',
  personId: 'p-max',
  personName: 'Max Member',
  email: 'max@example.com',
  role: 'Leader',
  status: 'Pending',
  invitedAt: '2026-11-20T15:00:00Z',
  invitedByName: 'Ada Admin',
  expiresAt: '2026-11-27T15:00:00Z',
  acceptedAt: null,
  revokedAt: null,
  revokedByName: null,
  ...changes,
})

function mockInvitationsApi(role: ChurchRole, items: Invitation[]) {
  const revoked: string[] = []
  const listRequests: string[] = []
  mockApi({
    'GET /api/auth/user': () => json(signedInUser(role)),
    'GET /api/church/settings': () => json(settings),
    'GET /api/church/invitations': request => {
      listRequests.push(new URL(request.url).search)

      return json({ items, nextOffset: null })
    },
    'POST /api/church/invitations/i-1/revoke': () => {
      revoked.push('i-1')

      return json(invitation({ status: 'Revoked' }))
    },
  })

  return { revoked, listRequests }
}

describe('Invitations', () => {
  it('Invitations_Admin_ListsEachInvitationWithItsPersonAndRevokesPendingOnes', async () => {
    const { revoked } = mockInvitationsApi('Admin', [
      invitation({}),
      invitation({ id: 'i-2', personId: 'p-ada', personName: 'Ada Accepted', status: 'Accepted', acceptedAt: '2026-11-21T15:00:00Z' }),
    ])

    const { user } = renderApp(<Invitations />)

    const list = await screen.findByRole('list', { name: 'Invitations' })
    const [maxRow, adaRow] = within(list).getAllByRole('listitem')

    if (maxRow === undefined || adaRow === undefined) throw new Error('Expected two invitations.')

    expect(within(maxRow).getByRole('link', { name: 'Max Member' })).toHaveAttribute('href', '/people/p-max')
    expect(within(adaRow).getByText('Accepted')).toBeInTheDocument()
    // Only a pending invitation can be revoked.
    expect(within(adaRow).queryByRole('button', { name: /Revoke/ })).not.toBeInTheDocument()
    await user.click(within(maxRow).getByRole('button', { name: 'Revoke invitation for Max Member' }))

    await waitFor(() => expect(revoked).toEqual(['i-1']))
  })

  it.each<ChurchRole>(['Leader', 'Staff'])('Invitations_%s_ExplainsOnlyAdminsCanManageThemWithoutAsking', async role => {
    const { listRequests } = mockInvitationsApi(role, [])
    renderApp(<Invitations />)

    expect(await screen.findByText('Only Admins can see and manage invitations.')).toBeInTheDocument()
    expect(listRequests).toEqual([])
  })
})
