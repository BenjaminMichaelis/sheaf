import { Link, Route, Routes, useLocation } from 'react-router-dom'
import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { json, mockApi, problem, renderApp, signedInUser } from '@/test/renderApp'
import type { ResetPasswordRequest } from '@/types'
import { RESET_PASSWORD_PATH } from '@/utils/resetLink'
import ResetPassword from './ResetPassword'

/** Shows the current address, so a test can see where the page sent the person and what stayed in the address bar. */
function Where() {
  const location = useLocation()

  return <output aria-label="Location">{location.pathname + location.hash}</output>
}

/** Opens a second reset link in the same tab, as clicking the link in a newer email does. */
function OpenNewerLink() {
  return (
    <>
      <Link to={`${RESET_PASSWORD_PATH}#user=u-1&token=newer`}>Open newer link</Link>
      <Link to={`${RESET_PASSWORD_PATH}#user=u-2`}>Open incomplete link</Link>
      <Link to="/elsewhere">Go elsewhere</Link>
    </>
  )
}

function renderAt(path: string) {
  return renderApp(
    <>
      <Routes>
        <Route path={RESET_PASSWORD_PATH} element={<ResetPassword />} />
        <Route path="*" element={null} />
      </Routes>
      <Where />
      <OpenNewerLink />
    </>,
    path,
  )
}

async function submitNewPassword(user: ReturnType<typeof renderApp>['user']) {
  await user.click(screen.getByLabelText(/^New password/))
  await user.paste('pass-word-1')
  await user.click(screen.getByLabelText(/^Confirm new password/))
  await user.paste('pass-word-1')
  await waitFor(() => expect(screen.getByTestId('reset-button')).toBeEnabled())
  await user.click(screen.getByTestId('reset-button'))
}

describe('ResetPassword', () => {
  it('ResetPassword_LinkFromEmail_SendsAccountAndTokenThenSignsInAndLeaves', async () => {
    let body: ResetPasswordRequest | null = null
    let signedIn = false
    mockApi({
      'GET /api/auth/user': () => json(signedIn ? signedInUser('Leader', []) : { isAuthenticated: false, churches: [] }),
      'POST /api/auth/reset-password': async request => {
        // SAFETY: the page sends a ResetPasswordRequest; the assertion below checks every field.
        body = (await request.json()) as ResetPasswordRequest
        signedIn = true

        return json(signedInUser('Leader', []))
      },
    })

    const { user } = renderAt(`${RESET_PASSWORD_PATH}#user=u-1&token=se%2Bcret%2F%3D`)

    await waitFor(() => expect(screen.getByRole('status', { name: 'Location' })).toHaveTextContent(new RegExp(`^${RESET_PASSWORD_PATH}$`)))
    expect(screen.getByLabelText(/^New password/)).toHaveFocus()
    await submitNewPassword(user)

    await waitFor(() => expect(screen.getByRole('status', { name: 'Location' })).toHaveTextContent(/^\/$/))
    expect(body).toEqual({ userId: 'u-1', token: 'se+cret/=', newPassword: 'pass-word-1' })
    expect(await screen.findByText(new RegExp(`signed in as ${signedInUser('Leader', []).email}`))).toBeInTheDocument()
  })

  it('ResetPassword_LinkRefused_ReplacesFormWithRequestNewLink', async () => {
    mockApi({
      'GET /api/auth/user': () => json({ isAuthenticated: false, churches: [] }),
      'POST /api/auth/reset-password': () =>
        problem(400, { title: 'One or more validation errors occurred.', errors: { Token: ['This reset link is incorrect or has expired.'] } }),
    })

    const { user } = renderAt(`${RESET_PASSWORD_PATH}#user=u-1&token=old`)
    await submitNewPassword(user)

    expect(await screen.findByTestId('rejected-link')).toHaveFocus()
    expect(screen.queryByTestId('reset-button')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Request a new link' })).toBeInTheDocument()
  })

  it('ResetPassword_MalformedLinkRefusedWithCamelCaseKey_ReplacesForm', async () => {
    mockApi({
      'GET /api/auth/user': () => json({ isAuthenticated: false, churches: [] }),
      'POST /api/auth/reset-password': () =>
        problem(400, { title: 'One or more validation errors occurred.', errors: { userId: ['This reset link is incomplete.'] } }),
    })

    const { user } = renderAt(`${RESET_PASSWORD_PATH}#user=u-1&token=old`)
    await submitNewPassword(user)

    expect(await screen.findByTestId('rejected-link')).toBeInTheDocument()
  })

  it('ResetPassword_PasswordPolicyRefused_KeepsFormAndShowsReason', async () => {
    mockApi({
      'GET /api/auth/user': () => json({ isAuthenticated: false, churches: [] }),
      'POST /api/auth/reset-password': () =>
        problem(400, {
          title: 'One or more validation errors occurred.',
          errors: { PasswordRequiresUpper: ['Passwords must have at least one uppercase letter.'] },
        }),
    })

    const { user } = renderAt(`${RESET_PASSWORD_PATH}#user=u-1&token=good`)
    await submitNewPassword(user)

    expect(await screen.findByText(/at least one uppercase letter/)).toBeInTheDocument()
    expect(screen.getByTestId('reset-button')).toBeInTheDocument()
    expect(screen.queryByTestId('rejected-link')).not.toBeInTheDocument()
  })

  it('ResetPassword_NewerLinkOpenedInSameTab_SendsTheNewerToken', async () => {
    const tokens: string[] = []
    mockApi({
      'GET /api/auth/user': () => json({ isAuthenticated: false, churches: [] }),
      'POST /api/auth/reset-password': async request => {
        // SAFETY: the page sends a ResetPasswordRequest.
        const sent = (await request.json()) as ResetPasswordRequest
        tokens.push(sent.token)

        return sent.token === 'newer'
          ? json(signedInUser('Leader', []))
          : problem(400, { title: 'One or more validation errors occurred.', errors: { Token: ['Expired.'] } })
      },
    })

    const { user } = renderAt(`${RESET_PASSWORD_PATH}#user=u-1&token=old`)
    await submitNewPassword(user)
    await screen.findByTestId('rejected-link')
    await user.click(screen.getByRole('link', { name: 'Open newer link' }))
    await submitNewPassword(user)

    await waitFor(() => expect(screen.getByRole('status', { name: 'Location' })).toHaveTextContent(/^\/$/))
    expect(tokens).toEqual(['old', 'newer'])
  })

  it('ResetPassword_OpenedWithoutALink_AsksForTheEmailLinkAndOffersNoForm', async () => {
    mockApi({ 'GET /api/auth/user': () => json({ isAuthenticated: false, churches: [] }) })

    renderAt(RESET_PASSWORD_PATH)

    expect(await screen.findByTestId('missing-link')).toBeInTheDocument()
    expect(screen.queryByTestId('reset-button')).not.toBeInTheDocument()
  })

  it('ResetPassword_NewerLinkOpenedWhileOldOneIsChecked_KeepsFormForNewerLink', async () => {
    let refuseOld: (response: Response) => void = () => {}

    mockApi({
      'GET /api/auth/user': () => json({ isAuthenticated: false, churches: [] }),
      'POST /api/auth/reset-password': () =>
        new Promise<Response>(resolve => {
          refuseOld = resolve
        }),
    })

    const { user } = renderAt(`${RESET_PASSWORD_PATH}#user=u-1&token=old`)
    await submitNewPassword(user)
    await user.click(screen.getByRole('link', { name: 'Open newer link' }))
    refuseOld(problem(400, { title: 'One or more validation errors occurred.', errors: { Token: ['Expired.'] } }))

    await waitFor(() => expect(screen.getByTestId('reset-button')).toBeEnabled())
    expect(screen.queryByTestId('rejected-link')).not.toBeInTheDocument()
  })

  it('ResetPassword_NewerLinkOpenedWhileOldOneSucceeds_KeepsNewerTokenAndSaysWhoIsSignedIn', async () => {
    const tokens: string[] = []
    let acceptOld: (response: Response) => void = () => {}

    mockApi({
      'GET /api/auth/user': () => json({ isAuthenticated: false, churches: [] }),
      'POST /api/auth/reset-password': async request => {
        // SAFETY: the page sends a ResetPasswordRequest.
        const sent = (await request.json()) as ResetPasswordRequest
        tokens.push(sent.token)

        return sent.token === 'newer'
          ? json(signedInUser('Leader', []))
          : new Promise<Response>(resolve => {
              acceptOld = resolve
            })
      },
    })

    const { user } = renderAt(`${RESET_PASSWORD_PATH}#user=u-1&token=old`)
    await submitNewPassword(user)
    await waitFor(() => expect(tokens).toEqual(['old']))
    await user.click(screen.getByRole('link', { name: 'Open newer link' }))
    acceptOld(json(signedInUser('Leader', [])))

    expect(await screen.findByText(/signed in as leader@example.com/)).toBeInTheDocument()
    expect(screen.getByRole('status', { name: 'Location' })).toHaveTextContent(new RegExp(`^${RESET_PASSWORD_PATH}$`))
    await waitFor(() => expect(screen.getByTestId('reset-button')).toBeEnabled())
    await user.click(screen.getByTestId('reset-button'))
    await waitFor(() => expect(tokens).toEqual(['old', 'newer']))
  })

  it('ResetPassword_PageLeftBeforeTheAnswer_StaysOnTheNewPage', async () => {
    let accept: ((response: Response) => void) | undefined

    mockApi({
      'GET /api/auth/user': () => json({ isAuthenticated: false, churches: [] }),
      'POST /api/auth/reset-password': () =>
        new Promise<Response>(resolve => {
          accept = resolve
        }),
    })

    const { user } = renderAt(`${RESET_PASSWORD_PATH}#user=u-1&token=good`)
    await submitNewPassword(user)
    await waitFor(() => expect(accept).toBeDefined())
    await user.click(screen.getByRole('link', { name: 'Go elsewhere' }))
    accept?.(json(signedInUser('Leader', [])))

    expect(await screen.findByText(/signed in as leader@example.com/)).toBeInTheDocument()
    expect(screen.getByRole('status', { name: 'Location' })).toHaveTextContent(/^\/elsewhere$/)
  })

  it('ResetPassword_IncompleteLinkOpenedAfterAGoodOne_OffersNoFormForTheEarlierAccount', async () => {
    mockApi({ 'GET /api/auth/user': () => json({ isAuthenticated: false, churches: [] }) })

    const { user } = renderAt(`${RESET_PASSWORD_PATH}#user=u-1&token=good`)
    await user.click(screen.getByRole('link', { name: 'Open incomplete link' }))

    expect(await screen.findByTestId('missing-link')).toBeInTheDocument()
    expect(screen.queryByTestId('reset-button')).not.toBeInTheDocument()
  })

  it('ResetPassword_SignedInAccountNotKnownYet_WaitsBeforeAllowingSubmission', async () => {
    let answer: (response: Response) => void = () => {}

    mockApi({
      'GET /api/auth/user': () =>
        new Promise<Response>(resolve => {
          answer = resolve
        }),
    })

    renderAt(`${RESET_PASSWORD_PATH}#user=u-1&token=good`)
    expect(screen.getByTestId('reset-button')).toBeDisabled()
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    answer(json({ ...signedInUser('Leader', []), userId: 'someone-else' }))

    expect(await screen.findByTestId('other-account')).toBeInTheDocument()
    expect(screen.getByTestId('reset-button')).toBeEnabled()
  })

  it('ResetPassword_AccountLookupFails_NeedsARetryBeforeSubmitting', async () => {
    let failing = true
    mockApi({
      'GET /api/auth/user': () =>
        failing ? Promise.reject(new TypeError('Failed to fetch')) : json({ ...signedInUser('Leader', []), userId: 'someone-else' }),
    })

    const { user } = renderAt(`${RESET_PASSWORD_PATH}#user=u-1&token=good`)
    expect(await screen.findByTestId('account-unknown')).toBeInTheDocument()
    expect(screen.getByTestId('reset-button')).toBeDisabled()
    failing = false
    await user.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByTestId('other-account')).toBeInTheDocument()
    expect(screen.queryByTestId('account-unknown')).not.toBeInTheDocument()
    expect(screen.getByTestId('reset-button')).toBeEnabled()
  })

  it('ResetPassword_NetworkFailure_KeepsFormAndSaysWhy', async () => {
    mockApi({
      'GET /api/auth/user': () => json({ isAuthenticated: false, churches: [] }),
      'POST /api/auth/reset-password': () => Promise.reject(new TypeError('Failed to fetch')),
    })

    const { user } = renderAt(`${RESET_PASSWORD_PATH}#user=u-1&token=good`)
    await submitNewPassword(user)

    expect(await screen.findByText('Failed to fetch')).toBeInTheDocument()
    expect(screen.getByTestId('reset-button')).toBeInTheDocument()
    expect(screen.queryByTestId('rejected-link')).not.toBeInTheDocument()
  })

  it('ResetPassword_SignedInAsAnotherAccount_WarnsAndForgetsTheirCachedData', async () => {
    const other = { ...signedInUser('Leader', []), userId: 'someone-else', email: 'someone@example.com' }
    mockApi({
      'GET /api/auth/user': () => json(other),
      'POST /api/auth/reset-password': () => json(signedInUser('Leader', [])),
    })

    const { user, queryClient } = renderAt(`${RESET_PASSWORD_PATH}#user=u-1&token=good`)
    queryClient.setQueryData(['cached-for-someone-else'], 'private')

    expect(await screen.findByTestId('other-account')).toHaveTextContent('someone@example.com')
    await submitNewPassword(user)

    await waitFor(() => expect(screen.getByRole('status', { name: 'Location' })).toHaveTextContent(/^\/$/))
    expect(queryClient.getQueryData(['cached-for-someone-else'])).toBeUndefined()
  })
})
