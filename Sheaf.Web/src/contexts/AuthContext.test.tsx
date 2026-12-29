import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { json, mockApi, problem, signedInUser } from '@/test/renderApp'
import type { UserInfo } from '@/types'

const accountA: UserInfo = { ...signedInUser('Leader', []), userId: 'a', email: 'a@example.com' }
const accountB: UserInfo = { ...signedInUser('Leader', []), userId: 'b', email: 'b@example.com' }
const nobody: UserInfo = { isAuthenticated: false, churches: [] }

const resetLink = { userId: 'b', token: 'token', newPassword: 'pass-word-1' }

/** Another browser tab: its own copy of the app's modules and query cache, sharing only the mocked API (the cookie). */
async function openTab() {
  vi.resetModules()
  const { AuthProvider, useAuth } = await import('./AuthContext')
  const { apiClient } = await import('@/services/apiClient')
  const queryClient = new QueryClient()

  const { result } = renderHook(() => useAuth(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <AuthProvider>{children}</AuthProvider>
      </QueryClientProvider>
    ),
  })

  return { auth: result, queryClient, apiClient }
}

/** A response whose headers have arrived, and whose body the test finishes or breaks off when it chooses. */
function openResponse() {
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined

  const response = new Response(
    new ReadableStream<Uint8Array>({
      start: controller => {
        stream = controller
      },
    }),
    { headers: { 'content-type': 'application/json' } },
  )

  return {
    response,
    finish: (body: UserInfo) => {
      stream?.enqueue(new TextEncoder().encode(JSON.stringify(body)))
      stream?.close()
    },
    breakOff: () => stream?.error(new TypeError('network error')),
  }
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

    const resetting = await openTab()
    const other = await openTab()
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

    const resetting = await openTab()
    const other = await openTab()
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

    const resetting = await openTab()
    const other = await openTab()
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

    const { auth, queryClient } = await openTab()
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

    const resetting = await openTab()
    const switching = await openTab()
    await waitFor(() => expect(switching.auth.current.user?.userId).toBe('a'))
    await waitFor(() => expect(resetting.auth.current.loading).toBe(false))

    const switched = switching.auth.current.switchChurch('c-1')
    await act(() => resetting.auth.current.resetPassword(resetLink))
    await waitFor(() => expect(switching.auth.current.user?.userId).toBe('b'))

    await act(async () => {
      signedIn = accountA
      churchSwitch.send(accountA)
      await expect(switched).rejects.toThrow('The signed-in account changed')
    })

    await waitFor(() => expect(resetting.auth.current.user?.userId).toBe('a'))
    expect(switching.auth.current.user?.userId).toBe('a')
  })

  it('switchChurch_RefusalClearsTheCookieAfterAnotherTabsReset_EveryTabShowsSignedOut', async () => {
    let refuse: (response: Response) => void = () => {}
    let signedIn = accountB
    mockApi({
      'GET /api/auth/user': () => json(signedIn),
      'POST /api/auth/church/c-1': () =>
        new Promise<Response>(resolve => {
          refuse = resolve
        }),
      'POST /api/auth/reset-password': () => json(accountB),
    })

    const resetting = await openTab()
    const switching = await openTab()
    await waitFor(() => expect(switching.auth.current.user?.userId).toBe('b'))
    await waitFor(() => expect(resetting.auth.current.loading).toBe(false))

    // The same account's reset ends its older sessions, so the switch is refused and the refusal clears the cookie.
    const switched = switching.auth.current.switchChurch('c-1')
    await act(() => resetting.auth.current.resetPassword(resetLink))
    await act(() => new Promise(resolve => setTimeout(resolve, 50)))
    signedIn = nobody

    await act(async () => {
      refuse(new Response(null, { status: 401 }))
      await expect(switched).rejects.toMatchObject({ status: 401 })
    })

    await waitFor(() => expect(switching.auth.current.user?.isAuthenticated).toBe(false))
    await waitFor(() => expect(resetting.auth.current.user?.isAuthenticated).toBe(false))
  })

  it('apiClient_AnyLateResponseAfterAnotherAccountSignsIn_IsRefusedAndHidesTheAccountUntilKnown', async () => {
    const save = heldResponse()
    const lookup = heldResponse()
    let signedIn = accountA
    let holdLookup = false
    mockApi({
      'GET /api/auth/user': () => (holdLookup ? lookup.response : json(signedIn)),
      'PUT /api/auth/profile': () => save.response,
      'POST /api/auth/reset-password': () => {
        signedIn = accountB

        return json(accountB)
      },
    })

    const { auth, apiClient } = await openTab()
    await waitFor(() => expect(auth.current.user?.userId).toBe('a'))

    // As a page's own save would be: sent straight through the client, not through this context.
    const saving = apiClient.PUT('/api/auth/profile', { body: { firstName: 'Ann', lastName: 'Lee' } })
    await act(() => auth.current.resetPassword(resetLink))
    expect(auth.current.user?.userId).toBe('b')
    holdLookup = true

    await act(async () => {
      save.send(accountA)
      await expect(saving).rejects.toThrow('The signed-in account changed')
    })

    expect(auth.current.user).toBeNull()
    expect(auth.current.loading).toBe(true)

    lookup.send(accountA)

    await waitFor(() => expect(auth.current.user?.userId).toBe('a'))
    expect(auth.current.loading).toBe(false)
  })

  it('resetPassword_AnotherTabSignsOutBeforeTheAnswer_StillSucceeds', async () => {
    const reset = heldResponse()
    let signedIn = accountA
    mockApi({
      'GET /api/auth/user': () => json(signedIn),
      'POST /api/auth/logout': () => {
        signedIn = nobody

        return new Response(null, { status: 204 })
      },
      'POST /api/auth/reset-password': () => reset.response,
    })

    const leaving = await openTab()
    const resetting = await openTab()
    await waitFor(() => expect(resetting.auth.current.user?.userId).toBe('a'))
    await waitFor(() => expect(leaving.auth.current.loading).toBe(false))

    const resettingPassword = resetting.auth.current.resetPassword(resetLink)
    await act(() => leaving.auth.current.logout())
    await waitFor(() => expect(resetting.auth.current.user?.isAuthenticated).toBe(false))

    await act(async () => {
      signedIn = accountB
      reset.send(accountB)
      await expect(resettingPassword).resolves.toMatchObject({ userId: 'b' })
    })

    await waitFor(() => expect(resetting.auth.current.user?.userId).toBe('b'))
    await waitFor(() => expect(leaving.auth.current.user?.userId).toBe('b'))
  })

  it('confirmEmailChange_OtherTabsOlderRequestIsRefusedAndClearsTheCookie_EveryTabShowsSignedOut', async () => {
    let refuse: (response: Response) => void = () => {}
    let signedIn = accountA

    const api = mockApi({
      'GET /api/auth/user': () => json(signedIn),
      'POST /api/auth/email/confirm': () => json(accountA),
      'POST /api/auth/church/c-1': () =>
        new Promise<Response>(resolve => {
          refuse = resolve
        }),
    })

    const confirming = await openTab()
    const other = await openTab()
    await waitFor(() => expect(other.auth.current.user?.userId).toBe('a'))
    await waitFor(() => expect(confirming.auth.current.user?.userId).toBe('a'))

    const switched = other.auth.current.switchChurch('c-1')
    await waitFor(() => expect(api).toHaveBeenCalledTimes(3))
    await act(() => confirming.auth.current.confirmEmailChange({ newEmail: 'new@example.com', code: '123456' }))
    // The confirmation, then the other tab's lookup.
    await waitFor(() => expect(api).toHaveBeenCalledTimes(5))
    signedIn = nobody

    await act(async () => {
      refuse(new Response(null, { status: 401 }))
      await expect(switched).rejects.toMatchObject({ status: 401 })
    })

    await waitFor(() => expect(other.auth.current.user?.isAuthenticated).toBe(false))
    await waitFor(() => expect(confirming.auth.current.user?.isAuthenticated).toBe(false))
  })

  it('confirmEmailChange_OwnOlderRequestIsRefusedAndClearsTheCookie_ShowsSignedOut', async () => {
    let refuse: (response: Response) => void = () => {}
    let signedIn = accountA
    mockApi({
      'GET /api/auth/user': () => json(signedIn),
      'POST /api/auth/email/confirm': () => json(accountA),
      'PUT /api/auth/profile': () =>
        new Promise<Response>(resolve => {
          refuse = resolve
        }),
    })

    const { auth, apiClient } = await openTab()
    await waitFor(() => expect(auth.current.user?.userId).toBe('a'))

    const saving = apiClient.PUT('/api/auth/profile', { body: { firstName: 'Ann', lastName: 'Lee' } })
    await act(() => auth.current.confirmEmailChange({ newEmail: 'new@example.com', code: '123456' }))
    signedIn = nobody

    await act(async () => {
      refuse(new Response(null, { status: 401 }))
      await expect(saving).rejects.toMatchObject({ status: 401 })
    })

    await waitFor(() => expect(auth.current.user?.isAuthenticated).toBe(false))
  })

  it('apiClient_LateResponseBreaksOff_StillFindsOutWhoIsSignedIn', async () => {
    let breakOff: (response: Response) => void = () => {}
    let signedIn = accountA
    mockApi({
      'GET /api/auth/user': () => json(signedIn),
      'PUT /api/auth/profile': () =>
        new Promise<Response>(resolve => {
          breakOff = resolve
        }),
      'POST /api/auth/reset-password': () => json(accountB),
    })

    const { auth, apiClient } = await openTab()
    await waitFor(() => expect(auth.current.user?.userId).toBe('a'))

    const saving = apiClient.PUT('/api/auth/profile', { body: { firstName: 'Ann', lastName: 'Lee' } })
    await act(() => auth.current.resetPassword(resetLink))
    expect(auth.current.user?.userId).toBe('b')
    // The headers arrived and put the old cookie back, then the connection dropped.
    signedIn = accountA

    await act(async () => {
      breakOff(new Response(new ReadableStream({ start: controller => controller.error(new TypeError('network error')) })))
      await expect(saving).rejects.toThrow()
    })

    await waitFor(() => expect(auth.current.user?.userId).toBe('a'))
  })

  it('resetPassword_LaterSignInFinishesFirst_ShowsTheLaterAccount', async () => {
    const accountC: UserInfo = { ...accountB, userId: 'c', email: 'c@example.com' }
    const reset = openResponse()
    let signedIn = accountA
    mockApi({
      'GET /api/auth/user': () => json(signedIn),
      'POST /api/auth/reset-password': () => reset.response,
      'POST /api/auth/login': () => {
        signedIn = accountC

        return json(accountC)
      },
    })

    const { auth } = await openTab()
    await waitFor(() => expect(auth.current.user?.userId).toBe('a'))

    const resetting = auth.current.resetPassword(resetLink)
    await act(() => auth.current.login({ email: 'c@example.com', password: 'pass-word-1' }))
    expect(auth.current.user?.userId).toBe('c')

    await act(async () => {
      reset.finish(accountB)
      await expect(resetting).rejects.toThrow('The signed-in account changed')
    })

    expect(auth.current.user?.userId).toBe('c')
    expect(auth.current.loading).toBe(false)
  })

  it('resetPassword_OvertakenAndTheLookupFails_IsNotReportedAsSignedIn', async () => {
    const reset = openResponse()
    let failing = false
    mockApi({
      'GET /api/auth/user': () => (failing ? Promise.reject(new TypeError('Failed to fetch')) : json(accountA)),
      'POST /api/auth/reset-password': () => reset.response,
      'POST /api/auth/login': () => json(accountA),
    })

    const { auth } = await openTab()
    await waitFor(() => expect(auth.current.user?.userId).toBe('a'))

    const resetting = auth.current.resetPassword(resetLink)
    await act(() => auth.current.login({ email: 'a@example.com', password: 'pass-word-1' }))
    failing = true

    await act(async () => {
      reset.finish(accountB)
      await expect(resetting).rejects.toThrow('could not be checked')
    })

    expect(auth.current.user).toBeNull()
    expect(auth.current.lookupFailed).toBe(true)
  })

  it('apiClient_AccountChangesWhileTheResultIsRead_NeverReachesTheNewAccountsCache', async () => {
    const save = json(accountA)
    let finishRead: (body: string) => void = () => {}

    const lastRead = new Promise<string>(resolve => {
      finishRead = resolve
    })

    // openapi-fetch reads this after the client's middleware, which reads a copy, is done.
    const reading = vi.spyOn(save, 'text').mockReturnValue(lastRead)
    let signedIn = accountA
    mockApi({
      'GET /api/auth/user': () => json(signedIn),
      'PUT /api/auth/profile': () => save,
      'POST /api/auth/login': () => {
        signedIn = accountB

        return json(accountB)
      },
    })

    const { auth, apiClient, queryClient } = await openTab()
    await waitFor(() => expect(auth.current.user?.userId).toBe('a'))

    const saving = queryClient.getMutationCache().build(queryClient, {
      mutationFn: () => apiClient.PUT('/api/auth/profile', { body: { firstName: 'Ann', lastName: 'Lee' } }),
      onSuccess: ({ data }) => queryClient.setQueryData(['saved'], data),
    }).execute(undefined)

    await waitFor(() => expect(reading).toHaveBeenCalled())
    await act(() => auth.current.login({ email: 'b@example.com', password: 'pass-word-1' }))

    await act(async () => {
      finishRead(JSON.stringify(accountA))
      await expect(saving).rejects.toThrow('The signed-in account changed')
    })

    expect(queryClient.getQueryData(['saved'])).toBeUndefined()
    await waitFor(() => expect(auth.current.user?.userId).toBe('b'))
  })

  it('apiClient_SignInAnswersTogetherWithAResult_NeverReachesTheNewAccountsCache', async () => {
    const save = json(accountA)
    const login = json(accountB)
    let finishBoth: () => void = () => {}

    const bothRead = new Promise<void>(resolve => {
      finishBoth = resolve
    })

    // Both results are read at the same moment, so without care their handling would alternate.
    const readingSave = vi.spyOn(save, 'text').mockReturnValue(bothRead.then(() => JSON.stringify(accountA)))
    const readingLogin = vi.spyOn(login, 'text').mockReturnValue(bothRead.then(() => JSON.stringify(accountB)))
    let signedIn = accountA
    mockApi({
      'GET /api/auth/user': () => json(signedIn),
      'PUT /api/auth/profile': () => save,
      'POST /api/auth/login': () => login,
    })

    const { auth, apiClient, queryClient } = await openTab()
    await waitFor(() => expect(auth.current.user?.userId).toBe('a'))

    const saving = queryClient.getMutationCache().build(queryClient, {
      mutationFn: () => apiClient.PUT('/api/auth/profile', { body: { firstName: 'Ann', lastName: 'Lee' } }),
      onSuccess: ({ data }) => queryClient.setQueryData(['saved'], data),
    }).execute(undefined)

    const signingIn = auth.current.login({ email: 'b@example.com', password: 'pass-word-1' })
    await waitFor(() => expect(readingSave).toHaveBeenCalled())
    await waitFor(() => expect(readingLogin).toHaveBeenCalled())
    signedIn = accountB

    await act(async () => {
      finishBoth()
      await Promise.allSettled([saving, signingIn])
    })

    expect(auth.current.user?.userId).toBe('b')
    expect(queryClient.getQueryData(['saved'])).toBeUndefined()
  })

  it('apiClient_LateResponseStillSendingItsBody_HidesTheAccountStraightAway', async () => {
    const save = openResponse()
    const lookup = heldResponse()
    let sendSave: (response: Response) => void = () => {}
    let holdLookup = false
    mockApi({
      'GET /api/auth/user': () => (holdLookup ? lookup.response : json(accountA)),
      'PUT /api/auth/profile': () =>
        new Promise<Response>(resolve => {
          sendSave = resolve
        }),
      'POST /api/auth/reset-password': () => json(accountB),
    })

    const { auth, apiClient } = await openTab()
    await waitFor(() => expect(auth.current.user?.userId).toBe('a'))

    const saving = apiClient.PUT('/api/auth/profile', { body: { firstName: 'Ann', lastName: 'Lee' } })
    await act(() => auth.current.resetPassword(resetLink))
    holdLookup = true
    // The headers put the old cookie back; the body never gets this far.
    act(() => sendSave(save.response))

    await waitFor(() => expect(auth.current.loading).toBe(true))
    expect(auth.current.user).toBeNull()

    lookup.send(accountA)
    await waitFor(() => expect(auth.current.user?.userId).toBe('a'))
    save.breakOff()
    await expect(saving).rejects.toThrow()
  })

  it('resetPassword_AnswerBreaksOffAfterSigningIn_ShowsWhoeverIsSignedIn', async () => {
    const reset = openResponse()
    let signedIn = accountA
    mockApi({
      'GET /api/auth/user': () => json(signedIn),
      'POST /api/auth/reset-password': () => {
        signedIn = accountB

        return reset.response
      },
    })

    const { auth } = await openTab()
    await waitFor(() => expect(auth.current.user?.userId).toBe('a'))

    await act(async () => {
      const resetting = auth.current.resetPassword(resetLink)
      reset.breakOff()
      await expect(resetting).rejects.toThrow('network error')
    })

    await waitFor(() => expect(auth.current.user?.userId).toBe('b'))
  })

  it('apiClient_ApiSaysAnotherAccountIsSignedIn_RefusesAndShowsThatAccount', async () => {
    let signedIn = accountA
    const named: Record<string, string | null> = {}

    const note = (request: Request) => {
      named[new URL(request.url).pathname] = request.headers.get('X-Sheaf-Account')
    }

    mockApi({
      'GET /api/auth/user': request => {
        note(request)

        return json(signedIn)
      },
      'PUT /api/auth/profile': request => {
        note(request)

        return problem(409, { type: 'tag:sheaf,2026:problems/account-header-conflict', title: 'A different account is signed in.' })
      },
      'POST /api/auth/login': request => {
        note(request)

        return json(accountA)
      },
    })

    const { auth, apiClient } = await openTab()
    await waitFor(() => expect(auth.current.user?.userId).toBe('a'))
    await act(() => auth.current.login({ email: 'a@example.com', password: 'pass-word-1' }))
    // Another tab signed in as someone else, and this one hasn't heard.
    signedIn = accountB

    await act(async () => {
      const saving = apiClient.PUT('/api/auth/profile', { body: { firstName: 'Ann', lastName: 'Lee' } })
      await expect(saving).rejects.toThrow('A different account is signed in now')
    })

    await waitFor(() => expect(auth.current.user?.userId).toBe('b'))
    // Asking who is signed in, and signing in, must work whoever the cookie belongs to.
    expect(named).toEqual({ '/api/auth/user': null, '/api/auth/login': null, '/api/auth/profile': 'a' })
  })

  it('refreshUser_NobodyIsSignedInAnyMore_OtherTabsShowThatToo', async () => {
    let signedIn = accountA
    mockApi({ 'GET /api/auth/user': () => json(signedIn) })

    const refreshing = await openTab()
    const other = await openTab()
    await waitFor(() => expect(other.auth.current.user?.userId).toBe('a'))
    await waitFor(() => expect(refreshing.auth.current.user?.userId).toBe('a'))
    signedIn = nobody

    await act(() => refreshing.auth.current.refreshUser())

    await waitFor(() => expect(other.auth.current.user?.isAuthenticated).toBe(false))
  })

  it('refreshUser_LookupFailedBefore_ClearsTheFailureOnceItAnswers', async () => {
    let failing = true
    mockApi({ 'GET /api/auth/user': () => (failing ? Promise.reject(new TypeError('Failed to fetch')) : json(accountA)) })

    const { auth } = await openTab()
    await waitFor(() => expect(auth.current.lookupFailed).toBe(true))
    expect(auth.current.loading).toBe(false)
    failing = false

    await act(() => auth.current.refreshUser())

    expect(auth.current.lookupFailed).toBe(false)
    expect(auth.current.user?.userId).toBe('a')
  })

  it('resetPassword_AnotherTabsCookieArrivedLast_ResettingTabShowsTheRealAccount', async () => {
    mockApi({
      'GET /api/auth/user': () => json(accountA),
      'POST /api/auth/reset-password': () => json(accountB),
    })

    const resetting = await openTab()
    const other = await openTab()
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

    const leaving = await openTab()
    const other = await openTab()
    await waitFor(() => expect(other.auth.current.user?.userId).toBe('a'))
    await waitFor(() => expect(leaving.auth.current.loading).toBe(false))

    await act(() => leaving.auth.current.logout())

    await waitFor(() => expect(other.auth.current.user?.isAuthenticated).toBe(false))
  })

  it.each([
    ['ResetCookieKept_KeepsTheResetAccount', accountB],
    ['OldCookieRenewed_ShowsTheAccountRequestsRunAs', accountA],
  ])('resetPassword_FirstLookupAnswersLateAnd%s', async (_, finallySignedIn) => {
    const lookup = heldResponse()
    let lookups = 0
    mockApi({
      'GET /api/auth/user': () => (lookups++ === 0 ? lookup.response : json(finallySignedIn)),
      'POST /api/auth/reset-password': () => json(accountB),
    })

    const { auth } = await openTab()
    await act(() => auth.current.resetPassword(resetLink))
    expect(auth.current.loading).toBe(false)

    await act(async () => {
      lookup.send(accountA)
      // Long enough for the late answer to be read and, if it weren't ignored, shown.
      await new Promise(resolve => setTimeout(resolve, 50))
    })

    expect(auth.current.loading).toBe(false)
    expect(auth.current.user?.userId).toBe(finallySignedIn.userId)
  })

  it('updateProfile_AnswerIsForAnotherAccount_ForgetsThePreviousOnesData', async () => {
    mockApi({
      'GET /api/auth/user': () => json(accountA),
      'PUT /api/auth/profile': () => json(accountB),
    })

    const { auth, queryClient } = await openTab()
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

    const resetting = await openTab()
    const other = await openTab()
    await waitFor(() => expect(other.auth.current.user?.userId).toBe('a'))
    await waitFor(() => expect(resetting.auth.current.loading).toBe(false))

    const saving = other.auth.current.updateProfile({ firstName: 'Ann', lastName: 'Lee' })
    await act(() => resetting.auth.current.resetPassword(resetLink))
    await waitFor(() => expect(other.auth.current.user?.userId).toBe('b'))

    await act(async () => {
      profile.send(accountA)
      await expect(saving).rejects.toThrow('The signed-in account changed')
    })

    await waitFor(() => expect(other.auth.current.loading).toBe(false))
    expect(other.auth.current.user?.userId).toBe('b')
  })
})
