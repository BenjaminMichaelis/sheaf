import { Route, Routes } from 'react-router-dom'
import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useAuth } from '@/contexts/AuthContext'
import Account from '@/pages/Account'
import { json, mockApi, renderApp, signedInUser } from '@/test/renderApp'
import type { UserInfo } from '@/types'
import ProtectedRoute from './ProtectedRoute'

const ada: UserInfo = { ...signedInUser('Leader', []), userId: 'a', firstName: 'Ada', lastName: 'Admin' }
const ben: UserInfo = { ...signedInUser('Leader', []), userId: 'b', firstName: 'Ben', lastName: 'Baker' }

/** Signs in from outside the protected page, as a reset that finishes after its page was left does. */
function SignInElsewhere() {
  const { login } = useAuth()

  return <button onClick={() => void login({ email: 'ben@example.com', password: 'pass-word-1' })}>Sign in as Ben</button>
}

function renderAccount() {
  return renderApp(
    <>
      <SignInElsewhere />
      <Routes>
        <Route
          path="/account"
          element={
            <ProtectedRoute>
              <Account />
            </ProtectedRoute>
          }
        />
        <Route path="/login" element="Login page" />
      </Routes>
    </>,
    '/account',
  )
}

describe('ProtectedRoute', () => {
  it('ProtectedRoute_AccountChangesWhileThePageIsOpen_ForgetsWhatThePageHeld', async () => {
    mockApi({
      'GET /api/auth/user': () => json(ada),
      'POST /api/auth/login': () => json(ben),
    })

    const { user } = renderAccount()
    const firstName = await screen.findByLabelText(/^First name/)
    expect(firstName).toHaveValue('Ada')
    await user.type(firstName, ' Jane')

    await user.click(screen.getByRole('button', { name: 'Sign in as Ben' }))

    await waitFor(() => expect(screen.getByLabelText(/^First name/)).toHaveValue('Ben'))
  })

  it('ProtectedRoute_AccountLookupFails_OffersARetryInsteadOfSigningInAgain', async () => {
    let failing = true
    mockApi({ 'GET /api/auth/user': () => (failing ? Promise.reject(new TypeError('Failed to fetch')) : json(ada)) })

    const { user } = renderAccount()
    const retry = await screen.findByRole('button', { name: 'Retry' })
    expect(screen.queryByText('Login page')).not.toBeInTheDocument()
    failing = false
    await user.click(retry)

    expect(await screen.findByLabelText(/^First name/)).toHaveValue('Ada')
  })
})
