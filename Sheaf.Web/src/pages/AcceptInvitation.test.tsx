import { Route, Routes, useLocation } from 'react-router-dom'
import { screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { components } from '@/api/schema'
import { FIRST_CHURCH, json, mockApi, renderApp, signedInUser } from '@/test/renderApp'
import { heldInvitationLink, releaseInvitationLink } from '@/utils/invitationLink'
import AcceptInvitation from './AcceptInvitation'
import Register from './Register'

type InvitationPreview = components['schemas']['InvitationPreview']

const TOKEN = 'A'.repeat(43)
const LINK = `/invitations/accept?church=${FIRST_CHURCH}#token=${TOKEN}`

const preview = (changes: Partial<InvitationPreview> = {}): InvitationPreview => ({
  churchName: 'Grace Church',
  role: 'Staff',
  email: 'leader@example.com',
  status: 'Pending',
  ...changes,
})

const signedOut = { isAuthenticated: false, churches: [] }

/** A Problem Details answer, as the API sends refusals. */
const problem = (body: { type?: string; title: string; detail: string }, status: number) =>
  new Response(JSON.stringify({ ...body, status }), { status, headers: { 'content-type': 'application/problem+json' } })

/** Shows the current address, so a test can see where the page sent the person. */
function Where() {
  const location = useLocation()

  return <output aria-label="Location">{location.pathname + location.search + location.hash}</output>
}

function renderAccept(path = LINK) {
  return renderApp(
    <>
      <Routes>
        <Route path="/invitations/accept" element={<AcceptInvitation />} />
        <Route path="/register" element={<Register />} />
        <Route path="*" element={null} />
      </Routes>
      <Where />
    </>,
    path,
  )
}

afterEach(() => releaseInvitationLink())

describe('AcceptInvitation', () => {
  it('AcceptInvitation_SignedOut_ShowsInvitationHoldsLinkAndOffersSignInOrSignUp', async () => {
    mockApi({
      'GET /api/auth/user': () => json(signedOut),
      'POST /api/invitations/preview': () => json(preview()),
    })
    renderAccept()

    expect(await screen.findByText(/You're invited to use Sheaf for/)).toHaveTextContent(
      "You're invited to use Sheaf for Grace Church as a Staff. The invitation was sent to leader@example.com.",
    )
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create account' })).toBeInTheDocument()
    // The token is held for the tab and taken out of the address bar.
    expect(heldInvitationLink()).toEqual({ churchId: FIRST_CHURCH, token: TOKEN })
    expect(screen.getByRole('status', { name: 'Location' })).toHaveTextContent(/^\/invitations\/accept$/)
  })

  it('AcceptInvitation_AccountLookupFails_OffersARetryInsteadOfSigningIn', async () => {
    let failing = true
    mockApi({
      'GET /api/auth/user': () => (failing ? Promise.reject(new TypeError('Failed to fetch')) : json(signedInUser('Leader', []))),
      'POST /api/invitations/preview': () => json(preview()),
    })

    const { user } = renderAccept()
    const retry = await screen.findByRole('button', { name: 'Retry' })
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument()
    failing = false
    await user.click(retry)

    expect(await screen.findByText(/You're invited to use Sheaf for/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument()
  })

  it('AcceptInvitation_CreateAccount_OpensSignUpWithTheInvitedAddress', async () => {
    mockApi({
      'GET /api/auth/user': () => json(signedOut),
      'POST /api/invitations/preview': () => json(preview({ email: 'new.leader@example.com' })),
    })
    const { user } = renderAccept()

    await user.click(await screen.findByRole('button', { name: 'Create account' }))

    expect(await screen.findByLabelText(/Email/)).toHaveValue('new.leader@example.com')
  })

  it('AcceptInvitation_SignedInAsInvitedAddress_AcceptsAndGoesHome', async () => {
    const accepted: unknown[] = []
    mockApi({
      'GET /api/auth/user': () => json(signedInUser('Leader', [])),
      'POST /api/invitations/preview': () => json(preview({ email: 'LEADER@example.com' })),
      'POST /api/invitations/accept': async request => {
        accepted.push(await request.json())

        return json(signedInUser('Staff'))
      },
    })
    const { user } = renderAccept()

    await user.click(await screen.findByRole('button', { name: 'Accept invitation' }))

    await waitFor(() => expect(screen.getByRole('status', { name: 'Location' })).toHaveTextContent(/^\/$/))
    expect(accepted).toEqual([{ churchId: FIRST_CHURCH, token: TOKEN }])
    expect(heldInvitationLink()).toBeNull()
  })

  it('AcceptInvitation_SignedInAsAnotherAddress_AsksToSignInAsTheInvitedOne', async () => {
    mockApi({
      'GET /api/auth/user': () => json(signedInUser('Leader', [])),
      'POST /api/invitations/preview': () => json(preview({ email: 'someone.else@example.com' })),
    })
    renderAccept()

    expect(await screen.findByText(/You're signed in as leader@example.com/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Accept invitation' })).not.toBeInTheDocument()
  })

  it('AcceptInvitation_PreviewSucceedsWithoutBody_ShowsTheEmptyResponseError', async () => {
    mockApi({
      'GET /api/auth/user': () => json(signedOut),
      'POST /api/invitations/preview': () => new Response(null, { status: 200 }),
    })
    renderAccept()

    expect(await screen.findByText('Invitation response is empty.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Accept invitation' })).not.toBeInTheDocument()
  })

  it.each<[InvitationPreview['status'], string]>([
    ['Expired', 'This invitation has expired'],
    ['Revoked', 'This invitation was revoked'],
  ])('AcceptInvitation_%s_ExplainsAndForgetsTheLink', async (status, message) => {
    mockApi({
      'GET /api/auth/user': () => json(signedInUser('Leader', [])),
      'POST /api/invitations/preview': () => json(preview({ status })),
    })
    renderAccept()

    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Accept invitation' })).not.toBeInTheDocument()
    await waitFor(() => expect(heldInvitationLink()).toBeNull())
  })

  it('AcceptInvitation_AlreadyAcceptedSignedInAsAnotherAddress_ForgetsTheLink', async () => {
    mockApi({
      'GET /api/auth/user': () => json(signedInUser('Leader', [])),
      'POST /api/invitations/preview': () => json(preview({ status: 'Accepted', email: 'someone.else@example.com' })),
    })
    renderAccept()

    expect(await screen.findByText(/You're signed in as leader@example.com/)).toBeInTheDocument()
    // Signing in again in this tab doesn't bring them back to a link they can't use.
    await waitFor(() => expect(heldInvitationLink()).toBeNull())
  })

  it('AcceptInvitation_AlreadyAcceptedByThisAccount_ForgetsTheLinkButStillOpensTheChurch', async () => {
    const accepted: unknown[] = []
    mockApi({
      'GET /api/auth/user': () => json(signedInUser('Leader', [])),
      'POST /api/invitations/preview': () => json(preview({ status: 'Accepted' })),
      'POST /api/invitations/accept': async request => {
        accepted.push(await request.json())

        return json(signedInUser('Staff'))
      },
    })
    const { user } = renderAccept()

    const open = await screen.findByRole('button', { name: 'Open Grace Church' })
    await waitFor(() => expect(heldInvitationLink()).toBeNull())
    await user.click(open)

    await waitFor(() => expect(screen.getByRole('status', { name: 'Location' })).toHaveTextContent(/^\/$/))
    expect(accepted).toEqual([{ churchId: FIRST_CHURCH, token: TOKEN }])
  })

  it('AcceptInvitation_AcceptRefused_ShowsTheReasonInsteadOfTheAcceptButton', async () => {
    mockApi({
      'GET /api/auth/user': () => json(signedInUser('Leader', [])),
      'POST /api/invitations/preview': () => json(preview()),
      'POST /api/invitations/accept': () =>
        problem(
          {
            type: 'tag:sheaf,2026:problems/invitation-account-linked',
            title: 'Your account already belongs to another record at this church.',
            detail: "Ask your church's administrator to sort it out.",
          },
          409,
        ),
    })
    const { user } = renderAccept()

    await user.click(await screen.findByRole('button', { name: 'Accept invitation' }))

    expect(await screen.findByText(/Your account already belongs to another record at this church/)).toBeInTheDocument()
    // The invitation is still Pending, but accepting again would only be refused again.
    expect(screen.queryByRole('button', { name: 'Accept invitation' })).not.toBeInTheDocument()
    // Trying again won't change an Admin's decision, so later sign-ins don't come back here.
    await waitFor(() => expect(heldInvitationLink()).toBeNull())
  })

  it('AcceptInvitation_UnknownLink_SaysTheLinkIsNotValid', async () => {
    mockApi({
      'GET /api/auth/user': () => json(signedOut),
      'POST /api/invitations/preview': () =>
        problem({ title: "This invitation link isn't valid.", detail: 'Check that you opened the whole link from the email.' }, 404),
    })
    renderAccept()

    expect(await screen.findByText(/This invitation link isn't valid/)).toBeInTheDocument()
    await waitFor(() => expect(heldInvitationLink()).toBeNull())
  })

  it('AcceptInvitation_MalformedLink_ForgetsTheLink', async () => {
    mockApi({
      'GET /api/auth/user': () => json(signedOut),
      'POST /api/invitations/preview': () =>
        problem({ title: 'One or more validation errors occurred.', detail: 'The church is not valid.' }, 400),
    })
    renderAccept(`/invitations/accept?church=not-a-church#token=${TOKEN}`)

    expect(await screen.findByText(/One or more validation errors occurred/)).toBeInTheDocument()
    await waitFor(() => expect(heldInvitationLink()).toBeNull())
  })

  it('AcceptInvitation_NoLink_PointsToTheEmail', async () => {
    mockApi({ 'GET /api/auth/user': () => json(signedOut) })
    renderAccept('/invitations/accept')

    expect(await screen.findByText('Open the link in your invitation email to accept it.')).toBeInTheDocument()
  })

  it('AcceptInvitation_RefusedForAnotherAddress_KeepsTheLinkForSigningInAgain', async () => {
    mockApi({
      'GET /api/auth/user': () => json(signedInUser('Leader', [])),
      'POST /api/invitations/preview': () => json(preview()),
      'POST /api/invitations/accept': () =>
        problem(
          {
            type: 'tag:sheaf,2026:problems/invitation-email-mismatch',
            title: 'This invitation is for a different email address.',
            detail: 'Sign in with the address the invitation was sent to, or create an account with it.',
          },
          403,
        ),
    })
    const { user } = renderAccept()

    await user.click(await screen.findByRole('button', { name: 'Accept invitation' }))

    expect(await screen.findByText(/This invitation is for a different email address/)).toBeInTheDocument()
    expect(heldInvitationLink()).toEqual({ churchId: FIRST_CHURCH, token: TOKEN })
  })

  it('AcceptInvitation_SessionEnded_OffersSigningInAgainWithTheLinkHeld', async () => {
    let signedIn = true
    mockApi({
      'GET /api/auth/user': () => json(signedIn ? signedInUser('Leader', []) : signedOut),
      'POST /api/invitations/preview': () => json(preview()),
      'POST /api/invitations/accept': () => {
        signedIn = false

        return new Response(null, { status: 401 })
      },
    })
    const { user } = renderAccept()

    await user.click(await screen.findByRole('button', { name: 'Accept invitation' }))

    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument()
    expect(screen.getByText('Your session ended. Sign in again to accept.')).toBeInTheDocument()
    expect(heldInvitationLink()).toEqual({ churchId: FIRST_CHURCH, token: TOKEN })
  })

  it('AcceptInvitation_ExpiredWhileOpen_ShowsWhyInsteadOfTheAcceptButton', async () => {
    let status: InvitationPreview['status'] = 'Pending'
    mockApi({
      'GET /api/auth/user': () => json(signedInUser('Leader', [])),
      'POST /api/invitations/preview': () => json(preview({ status })),
      'POST /api/invitations/accept': () => {
        status = 'Expired'

        return problem(
          {
            type: 'tag:sheaf,2026:problems/invitation-closed',
            title: 'This invitation has expired.',
            detail: "Ask your church's administrator to send a new one.",
          },
          410,
        )
      },
    })
    const { user } = renderAccept()

    await user.click(await screen.findByRole('button', { name: 'Accept invitation' }))

    expect(await screen.findByText('This invitation has expired')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Accept invitation' })).not.toBeInTheDocument()
    expect(heldInvitationLink()).toBeNull()
  })
})
