import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { json, mockApi, signedInUser } from '@/test/renderApp'
import type { UserInfo } from '@/types'
import { AuthProvider, useAuth } from './AuthContext'

const accountA: UserInfo = { ...signedInUser('Leader', []), userId: 'a', email: 'a@example.com' }
const accountB: UserInfo = { ...signedInUser('Leader', []), userId: 'b', email: 'b@example.com' }
const nobody: UserInfo = { isAuthenticated: false, churches: [] }

const resetLink = { userId: 'b', token: 'token', newPassword: 'pass-word-1' }

/** Another browser tab: its own provider and query cache, sharing only the mocked API (the cookie) with the others. */
function openTab() {
  const queryClient = new QueryClient()

  const { result } = renderHook(() => useAuth(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <AuthProvider>{children}</AuthProvider>
      </QueryClientProvider>
    ),
  })

  return { auth: result, queryClient }
}

/** A response the test sends when it chooses. */
function heldResponse() {
  let send: (response: Response) => void = () => {}

  const response = new Promise<Response>(resolve => {
    send = resolve
  })

  return { response, send: (body: UserInfo) => send(json(body)) }
}

describe('AuthContext', () => {
  it('resetPassword_OtherTabShowsAnotherAccount_OtherTabForgetsItUntilItKnowsTheNewOne', async () => {
    const lookup = heldResponse()
    let signedIn = accountA
    mockApi({
      'GET /api/auth/user': () => (signedIn === accountA ? json(accountA) : lookup.response),
      'POST /api/auth/reset-password': () => {
        signedIn = accountB

        return json(accountB)
      },
    })

    const resetting = openTab()
    const other = openTab()
    await waitFor(() => expect(other.auth.current.user?.userId).toBe('a'))
    await waitFor(() => expect(resetting.auth.current.loading).toBe(false))
    other.queryClient.setQueryData(['private'], 'belongs to a')

    await act(() => resetting.auth.current.resetPassword(resetLink))

    await waitFor(() => expect(other.auth.current.loading).toBe(true))
    expect(other.auth.current.user).toBeNull()
    expect(other.queryClient.getQueryData(['private'])).toBeUndefined()

    lookup.send(accountB)

    await waitFor(() => expect(other.auth.current.user?.userId).toBe('b'))
    expect(other.auth.current.loading).toBe(false)
  })

  it('resetPassword_OtherTabShowsTheSameAccount_OtherTabKeepsItsData', async () => {
    const api = mockApi({
      'GET /api/auth/user': () => json(accountB),
      'POST /api/auth/reset-password': () => json(accountB),
    })

    const resetting = openTab()
    const other = openTab()
    await waitFor(() => expect(other.auth.current.user?.userId).toBe('b'))
    await waitFor(() => expect(resetting.auth.current.loading).toBe(false))
    other.queryClient.setQueryData(['private'], 'belongs to b')
    api.mockClear()

    await act(() => resetting.auth.current.resetPassword(resetLink))
    // The reset itself, then the other tab's lookup, with time for its answer to be handled.
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2))
    await act(() => new Promise(resolve => setTimeout(resolve, 50)))

    expect(other.auth.current.loading).toBe(false)
    expect(other.queryClient.getQueryData(['private'])).toBe('belongs to b')
  })

  it('resetPassword_OtherTabShowsTheSameAccountButItsLookupFails_OtherTabStaysSignedIn', async () => {
    let failing = false

    const api = mockApi({
      'GET /api/auth/user': () => (failing ? Promise.reject(new TypeError('Failed to fetch')) : json(accountB)),
      'POST /api/auth/reset-password': () => json(accountB),
    })

    const resetting = openTab()
    const other = openTab()
    await waitFor(() => expect(other.auth.current.user?.userId).toBe('b'))
    await waitFor(() => expect(resetting.auth.current.loading).toBe(false))
    failing = true
    api.mockClear()

    await act(() => resetting.auth.current.resetPassword(resetLink))
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2))
    // Long enough for the failure to be handled and, if it weren't ignored, shown.
    await act(() => new Promise(resolve => setTimeout(resolve, 50)))

    expect(other.auth.current.user?.userId).toBe('b')
  })

  it('refreshUser_AnotherAccountIsSignedIn_ForgetsThePreviousOnesData', async () => {
    let signedIn = accountA
    mockApi({ 'GET /api/auth/user': () => json(signedIn) })

    const { auth, queryClient } = openTab()
    await waitFor(() => expect(auth.current.user?.userId).toBe('a'))
    queryClient.setQueryData(['private'], 'belongs to a')
    signedIn = accountB

    await act(() => auth.current.refreshUser())

    expect(auth.current.user?.userId).toBe('b')
    expect(queryClient.getQueryData(['private'])).toBeUndefined()
  })

  it('switchChurch_ResponsePutsTheOldAccountsCookieBack_EveryTabShowsThatAccount', async () => {
    const churchSwitch = heldResponse()
    let signedIn = accountA
    mockApi({
      'GET /api/auth/user': () => json(signedIn),
      'POST /api/auth/church/c-1': () => churchSwitch.response,
      'POST /api/auth/reset-password': () => {
        signedIn = accountB

        return json(accountB)
      },
    })

    const resetting = openTab()
    const switching = openTab()
    await waitFor(() => expect(switching.auth.current.user?.userId).toBe('a'))
    await waitFor(() => expect(resetting.auth.current.loading).toBe(false))

    const switched = switching.auth.current.switchChurch('c-1')
    await act(() => resetting.auth.current.resetPassword(resetLink))
    await waitFor(() => expect(switching.auth.current.user?.userId).toBe('b'))

    await act(async () => {
      signedIn = accountA
      churchSwitch.send(accountA)
      await switched
    })

    await waitFor(() => expect(resetting.auth.current.user?.userId).toBe('a'))
    expect(switching.auth.current.user?.userId).toBe('a')
  })

  it('resetPassword_AnotherTabsCookieArrivedLast_ResettingTabShowsTheRealAccount', async () => {
    mockApi({
      'GET /api/auth/user': () => json(accountA),
      'POST /api/auth/reset-password': () => json(accountB),
    })

    const resetting = openTab()
    const other = openTab()
    await waitFor(() => expect(other.auth.current.user?.userId).toBe('a'))
    await waitFor(() => expect(resetting.auth.current.loading).toBe(false))

    await act(() => resetting.auth.current.resetPassword(resetLink))

    await waitFor(() => expect(resetting.auth.current.user?.userId).toBe('a'))
  })

  it('logout_OtherTabShowsTheAccount_OtherTabSignsOutToo', async () => {
    let signedIn = accountA
    mockApi({
      'GET /api/auth/user': () => json(signedIn),
      'POST /api/auth/logout': () => {
        signedIn = nobody

        return new Response(null, { status: 204 })
      },
    })

    const leaving = openTab()
    const other = openTab()
    await waitFor(() => expect(other.auth.current.user?.userId).toBe('a'))
    await waitFor(() => expect(leaving.auth.current.loading).toBe(false))

    await act(() => leaving.auth.current.logout())

    await waitFor(() => expect(other.auth.current.user?.isAuthenticated).toBe(false))
  })

  it('resetPassword_FirstLookupAnswersLate_KeepsTheResetAccount', async () => {
    const lookup = heldResponse()
    mockApi({
      'GET /api/auth/user': () => lookup.response,
      'POST /api/auth/reset-password': () => json(accountB),
    })

    const { auth } = openTab()
    await act(() => auth.current.resetPassword(resetLink))
    expect(auth.current.loading).toBe(false)

    await act(async () => {
      lookup.send(accountA)
      // Long enough for the late answer to be read and, if it weren't ignored, shown.
      await new Promise(resolve => setTimeout(resolve, 50))
    })

    expect(auth.current.user?.userId).toBe('b')
  })

  it('updateProfile_AnswerIsForAnotherAccount_ForgetsThePreviousOnesData', async () => {
    mockApi({
      'GET /api/auth/user': () => json(accountA),
      'PUT /api/auth/profile': () => json(accountB),
    })

    const { auth, queryClient } = openTab()
    await waitFor(() => expect(auth.current.user?.userId).toBe('a'))
    queryClient.setQueryData(['private'], 'belongs to a')

    await act(() => auth.current.updateProfile({ firstName: 'Ann', lastName: 'Lee' }))

    expect(auth.current.user?.userId).toBe('b')
    expect(queryClient.getQueryData(['private'])).toBeUndefined()
  })

  it('updateProfile_AccountChangedInAnotherTabMeanwhile_ShowsTheNewAccount', async () => {
    const profile = heldResponse()
    let signedIn = accountA
    mockApi({
      'GET /api/auth/user': () => json(signedIn),
      'PUT /api/auth/profile': () => profile.response,
      'POST /api/auth/reset-password': () => {
        signedIn = accountB

        return json(accountB)
      },
    })

    const resetting = openTab()
    const other = openTab()
    await waitFor(() => expect(other.auth.current.user?.userId).toBe('a'))
    await waitFor(() => expect(resetting.auth.current.loading).toBe(false))

    const saving = other.auth.current.updateProfile({ firstName: 'Ann', lastName: 'Lee' })
    await act(() => resetting.auth.current.resetPassword(resetLink))
    await waitFor(() => expect(other.auth.current.user?.userId).toBe('b'))

    await act(async () => {
      profile.send(accountA)
      await saving
    })

    expect(other.auth.current.user?.userId).toBe('b')
  })
})
