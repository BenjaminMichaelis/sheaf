import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { components } from '@/api/schema'
import { FIRST_CHURCH, json, mockApi, renderApp, signedInUser } from '@/test/renderApp'
import { formatChurchDate } from '@/utils/dates'
import InvitationSection from './InvitationSection'

type Invitation = components['schemas']['InvitationResponse']

type InvitationRequest = components['schemas']['InvitationRequest']

const TIME_ZONE = 'America/Chicago'
const settings = { name: 'Church 1', timeZoneId: TIME_ZONE, groupLabel: 'Group', groupLabelPlural: 'Groups' }
const person = { id: 'p-max', name: 'Max Member', email: 'max@example.com' }

const pending: Invitation = {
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
}

/** Stubs the person's invitations; records invitations sent and revocations. */
function mockInvitationApi(initial: Invitation[]) {
  const sent: InvitationRequest[] = []
  const revoked: string[] = []
  let items = initial
  mockApi({
    'GET /api/auth/user': () => json(signedInUser('Admin')),
    'GET /api/church/settings': () => json(settings),
    'GET /api/church/invitations': () => json({ items, nextOffset: null }),
    'POST /api/church/people/p-max/invitations': async request => {
      const body: InvitationRequest = await request.json()
      sent.push(body)
      items = [{ ...pending, id: 'i-2', email: body.email, role: body.role }, ...items]

      return json(items[0], 201)
    },
    'POST /api/church/invitations/i-1/revoke': () => {
      revoked.push('i-1')
      items = [{ ...pending, status: 'Revoked', revokedAt: '2026-11-21T15:00:00Z', revokedByName: 'Ada Admin' }]

      return json(items[0])
    },
  })

  return { sent, revoked }
}

function renderSection() {
  return renderApp(<InvitationSection churchId={FIRST_CHURCH} ownRole="Admin" person={person} />)
}

describe('InvitationSection', () => {
  it('InvitationSection_NeverInvited_SendsInvitationToTheChosenAddressAndRole', async () => {
    const { sent } = mockInvitationApi([])
    const { user } = renderSection()

    expect(await screen.findByText("Max Member hasn't been invited to use Sheaf.")).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Invite' }))
    const dialog = await screen.findByRole('dialog', { name: 'Invite Max Member' })
    // The address starts as the person's own and can be changed.
    const email = within(dialog).getByRole('textbox', { name: 'Email' })
    expect(email).toHaveValue('max@example.com')
    await user.clear(email)
    await user.type(email, 'max.personal@example.com')
    await user.click(within(dialog).getByRole('combobox', { name: 'Role' }))
    // An Admin can grant every role up to their own.
    const options = await screen.findAllByRole('option')
    expect(options.map(option => option.textContent)).toEqual(['Leader', 'Coordinator', 'Staff', 'Admin'])
    await user.click(screen.getByRole('option', { name: 'Staff' }))
    await user.click(within(dialog).getByRole('button', { name: 'Send invitation' }))

    await waitFor(() => expect(sent).toEqual([{ email: 'max.personal@example.com', role: 'Staff' }]))
    expect(await screen.findByText(/^Staff: Sent to max.personal@example.com/)).toBeInTheDocument()
  })

  it('InvitationSection_Pending_DescribesItAndRevokes', async () => {
    const { revoked } = mockInvitationApi([pending])
    const { user } = renderSection()

    expect(
      await screen.findByText(
        `Leader: Sent to max@example.com on ${formatChurchDate(pending.invitedAt, TIME_ZONE)} by Ada Admin. Expires on ${formatChurchDate(pending.expiresAt, TIME_ZONE)}.`,
      ),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Revoke' }))

    await waitFor(() => expect(revoked).toEqual(['i-1']))
    expect(await screen.findByText(/^Leader: Sent to max@example.com; revoked on .* by Ada Admin\.$/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send a new invitation' })).toBeInTheDocument()
  })
})
