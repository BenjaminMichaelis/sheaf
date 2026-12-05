import { Route, Routes, useLocation } from 'react-router-dom'
import { screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { FIRST_CHURCH, json, mockApi, renderApp, signedInUser } from '@/test/renderApp'
import { ACCEPT_INVITATION_PATH, holdInvitationLink, releaseInvitationLink } from '@/utils/invitationLink'
import VerifyEmail from './VerifyEmail'

/** Shows the current address, so a test can see where the page sent the person. */
function Where() {
  const location = useLocation()

  return <output aria-label="Location">{location.pathname}</output>
}

afterEach(() => releaseInvitationLink())

describe('VerifyEmail', () => {
  it('VerifyEmail_InvitationLinkHeld_ReturnsToTheInvitation', async () => {
    holdInvitationLink({ churchId: FIRST_CHURCH, token: 'A'.repeat(43) })
    let verified = false
    mockApi({
      'GET /api/auth/user': () => json(verified ? signedInUser('Leader', []) : { isAuthenticated: false, churches: [] }),
      'POST /api/auth/confirm-email': () => {
        verified = true

        return json(signedInUser('Leader', []))
      },
    })

    const { user } = renderApp(
      <>
        <Routes>
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route path="*" element={null} />
        </Routes>
        <Where />
      </>,
      '/verify-email',
    )

    // Pasting rather than typing keeps the four fields quick to fill.
    await user.click(await screen.findByLabelText(/^Email/))
    await user.paste('new@example.com')
    await user.click(screen.getByLabelText(/^New password/))
    await user.paste('pass-word-1')
    await user.click(screen.getByLabelText(/^Confirm new password/))
    await user.paste('pass-word-1')
    await user.click(screen.getByLabelText(/^Code/))
    await user.paste('123456')
    await user.click(screen.getByTestId('verify-button'))

    await waitFor(() => expect(screen.getByRole('status', { name: 'Location' })).toHaveTextContent(ACCEPT_INVITATION_PATH))
  })
})
