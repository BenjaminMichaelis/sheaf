import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import {
  UserInfo,
  LoginRequest,
  RegisterRequest,
  ConfirmEmailRequest,
  ConfirmEmailChangeRequest,
  ResetPasswordRequest,
  PendingVerification,
  UpdateProfileRequest,
} from '@/types'
import {
  AccountChangedError,
  apiClient,
  ApiError,
  confirmSessionAccount,
  currentSession,
  EMAIL_NOT_CONFIRMED,
  onLateResponse,
  requireData,
  sessionAccountId,
  startSession,
} from '@/services/apiClient'
import { isOtherChurchQuery } from '@/services/churchQueries'
import type { InvitationLink } from '@/utils/invitationLink'

interface AuthContextType {
  user: UserInfo | null
  loading: boolean
  /** The last lookup of who is signed in failed, so `user` is null because it isn't known, not because nobody is. */
  lookupFailed: boolean
  /** Set after sign-up, or after a sign-in the server refused until the email is verified. */
  pendingVerification: PendingVerification | null
  /** Signs in. Throws an {@link ApiError}; when it is {@link EMAIL_NOT_CONFIRMED}, `pendingVerification` is set first. */
  login: (credentials: LoginRequest) => Promise<void>
  /** Creates the account and emails a code. Nobody is signed in until the code is confirmed. */
  register: (data: RegisterRequest) => Promise<void>
  confirmEmail: (request: ConfirmEmailRequest) => Promise<void>
  /** Sets a new password from a reset link's account and token, then signs in as that account and returns it. */
  resetPassword: (request: ResetPasswordRequest) => Promise<UserInfo>
  /** Forgets the held address and password, e.g. to verify a different account. */
  clearPendingVerification: () => void
  /** Restarts the hold on the address and password, after a new code (with a new 10 minutes) was requested. */
  renewPendingVerification: () => void
  /** Finishes moving the sign-in email to a new address with the code sent there, and updates the signed-in user. */
  confirmEmailChange: (request: ConfirmEmailChangeRequest) => Promise<void>
  /** Changes the signed-in account's name. */
  updateProfile: (request: UpdateProfileRequest) => Promise<void>
  logout: () => Promise<void>
  refreshUser: () => Promise<void>
  /** Selects another of the account's churches; the API re-issues the session for it. */
  switchChurch: (churchId: string) => Promise<void>
  /** Accepts an invitation as the signed-in account and acts in its church. Throws an {@link ApiError} when refused. */
  acceptInvitation: (link: InvitationLink) => Promise<void>
}

const PENDING_VERIFICATION_LIFETIME_MS = 10 * 60 * 1000

/** Tells the browser's other tabs whose sign-in cookie they now share. */
const ACCOUNT_CHANNEL = 'sheaf-account'

interface AccountChange {
  /** The account now signed in, or null after signing out. */
  userId: string | null
}

function accountIdOf(user: UserInfo | null) {
  return user?.isAuthenticated ? (user.userId ?? null) : null
}

/** Asks the API who is signed in. A 401 is an answer too: nobody. Any other failure means it isn't known. */
async function fetchUser(): Promise<UserInfo> {
  try {
    return requireData(await apiClient.GET('/api/auth/user'), 'User')
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return { isAuthenticated: false, churches: [] }

    throw error
  }
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [lookupFailed, setLookupFailed] = useState(false)
  const [pendingVerification, setPendingVerification] = useState<PendingVerification | null>(null)
  const queryClient = useQueryClient()
  // Counts lookups and account changes, so a response that something newer has overtaken is ignored.
  const identityVersion = useRef(0)
  // Whether `user` is known. While it isn't, a failed lookup can't fall back on what is shown.
  const identityKnown = useRef(false)
  const accountChannel = useRef<BroadcastChannel | null>(null)

  // Church queries are keyed by church, so nothing cached for one church is shown under another; these drop what is no
  // longer needed. A changed account clears everything, so nothing from the previous account can be shown.
  const keepOnlyChurchOf = useCallback(
    (next: UserInfo) => {
      const churchId = next.isAuthenticated ? (next.currentChurch?.churchId ?? null) : null
      queryClient.removeQueries({ predicate: query => isOtherChurchQuery(query.queryKey, churchId) })
    },
    [queryClient],
  )

  const showUser = useCallback((next: UserInfo | null) => {
    identityKnown.current = true
    setUser(next)
    setLookupFailed(false)
    setLoading(false)
  }, [])

  const showLookupFailed = useCallback(() => {
    identityKnown.current = false
    setUser(null)
    setLookupFailed(true)
    setLoading(false)
  }, [])

  const tellOtherTabs = useCallback((userId: string | null) => {
    accountChannel.current?.postMessage({ userId } satisfies AccountChange)
  }, [])

  /**
   * Looks up who is signed in and shows them. Returns their id (null: nobody), or undefined when that isn't known: the
   * request failed, or something newer overtook it. `keepOnFailure` leaves what is shown, if
   * anyone is, when the request fails.
   */
  const lookUpUser = useCallback(
    async (keepOnFailure: boolean) => {
      const version = ++identityVersion.current
      let found: string | null | undefined

      try {
        const data = await fetchUser()

        if (version !== identityVersion.current) return undefined

        found = accountIdOf(data)

        if (found === sessionAccountId()) keepOnlyChurchOf(data)
        else queryClient.clear()

        confirmSessionAccount(found)
        showUser(data)
      } catch {
        if (version !== identityVersion.current) return undefined

        if (!keepOnFailure || !identityKnown.current) {
          queryClient.clear()
          showLookupFailed()
        }
      }

      return found
    },
    [queryClient, keepOnlyChurchOf, showUser, showLookupFailed],
  )

  const refreshUser = useCallback(async () => {
    const expected = sessionAccountId()

    if (!identityKnown.current) setLoading(true)

    const actual = await lookUpUser(false)

    if (expected !== undefined && actual !== undefined && actual !== expected) tellOtherTabs(actual)
  }, [lookUpUser, tellOtherTabs])

  /**
   * Finds out who the shared cookie belongs to after something else may have replaced it. Unless that was a sign-in for
   * the `sameAccount`, the tab goes back to loading until it knows, so nobody can act as an account their requests don't
   * run as. If the answer isn't who the tabs expected, the others are told. This ends once every tab has the real one.
   */
  const reconcile = useCallback(
    async (sameAccount: boolean) => {
      const expected = sessionAccountId()

      if (!sameAccount) {
        identityKnown.current = false
        queryClient.clear()
        setUser(null)
        setLookupFailed(false)
        setLoading(true)
      }

      const actual = await lookUpUser(sameAccount)

      if (actual !== undefined && actual !== expected) tellOtherTabs(actual)

      return actual
    },
    [queryClient, lookUpUser, tellOtherTabs],
  )

  /**
   * Shows the account that `change` signed in (null: signed out), and tells the other tabs. If another sign-in overtook
   * it, the cookie may be that one's, so the tab finds out instead, and fails unless that account is signed in.
   */
  const changeAccount = useCallback(
    async <T extends UserInfo | null>(change: () => Promise<T>) => {
      const sentIn = currentSession()
      const next = await change()

      if (sentIn !== currentSession()) {
        const actual = await reconcile(false)

        if (next !== null && actual === undefined) {
          throw new AccountChangedError('This may have gone through, but who is signed in now could not be checked.')
        }

        if (next !== null && actual !== accountIdOf(next)) throw new AccountChangedError()

        return next
      }

      identityVersion.current++
      startSession(accountIdOf(next))
      // The account may differ from the one this tab last showed, so nothing cached may be shown.
      queryClient.clear()
      showUser(next)
      tellOtherTabs(accountIdOf(next))

      return next
    },
    [queryClient, reconcile, showUser, tellOtherTabs],
  )

  /** Runs a change to the signed-in account. It fails with an AccountChangedError if another account signed in meanwhile. */
  const updateAccount = useCallback(
    async (change: () => Promise<UserInfo>, apply: (next: UserInfo) => void = () => {}) => {
      const version = identityVersion.current
      const data = await change()

      // Something newer was looked up meanwhile, so this answer may be out of date.
      if (version !== identityVersion.current) {
        queryClient.clear()
        await reconcile(true)

        return
      }

      // A lookup still in flight was sent before this change.
      identityVersion.current++

      // Another tab may have changed the account without this tab having heard yet.
      if (accountIdOf(data) !== sessionAccountId()) queryClient.clear()

      // The cookie may have been re-issued, and an answer to a request sent before could replace or clear the new one.
      startSession(accountIdOf(data))
      apply(data)
      showUser(data)
    },
    [queryClient, reconcile, showUser],
  )

  // The tabs share one cookie, so once another tab changes the account this tab's requests run as that account.
  useEffect(() => {
    const channel = new BroadcastChannel(ACCOUNT_CHANNEL)

    channel.onmessage = (event: MessageEvent<AccountChange>) => {
      const sameAccount = event.data.userId === sessionAccountId()

      startSession(event.data.userId)
      void reconcile(sameAccount)
    }

    accountChannel.current = channel
    const stopListening = onLateResponse(sameAccount => void reconcile(sameAccount))

    return () => {
      accountChannel.current = null
      channel.close()
      stopListening()
      startSession(undefined)
    }
  }, [reconcile])

  // Codes expire after about 10 minutes, so there is no reason to hold the password longer than that.
  useEffect(() => {
    if (pendingVerification === null) return

    const timer = setTimeout(() => setPendingVerification(null), PENDING_VERIFICATION_LIFETIME_MS)

    return () => clearTimeout(timer)
  }, [pendingVerification])

  useEffect(() => {
    let cancelled = false
    const version = ++identityVersion.current
    const overtaken = () => cancelled || version !== identityVersion.current

    fetchUser()
      .then(data => {
        if (overtaken()) return

        confirmSessionAccount(accountIdOf(data))
        showUser(data)
      })
      .catch(() => {
        if (!overtaken()) showLookupFailed()
      })

    return () => {
      cancelled = true
    }
  }, [showUser, showLookupFailed])

  const login = useCallback(async (credentials: LoginRequest) => {
    try {
      await changeAccount(async () => requireData(await apiClient.POST('/api/auth/login', { body: credentials }), 'Login'))
      setPendingVerification(null)
    } catch (error) {
      if (error instanceof ApiError && error.problem?.type === EMAIL_NOT_CONFIRMED) {
        setPendingVerification({ email: credentials.email, password: credentials.password })
      }

      throw error
    }
  }, [changeAccount])

  const register = useCallback(async (data: RegisterRequest) => {
    await apiClient.POST('/api/auth/register', { body: data })

    setPendingVerification({ email: data.email, password: data.password })
  }, [])

  const confirmEmail = useCallback(async (request: ConfirmEmailRequest) => {
    await changeAccount(async () => requireData(await apiClient.POST('/api/auth/confirm-email', { body: request }), 'Verification'))
    setPendingVerification(null)
  }, [changeAccount])

  const resetPassword = useCallback(async (request: ResetPasswordRequest) => {
    const data = await changeAccount(
      async () => requireData(await apiClient.POST('/api/auth/reset-password', { body: request }), 'Password reset'),
    )

    setPendingVerification(null)

    return data
  }, [changeAccount])

  const confirmEmailChange = useCallback(async (request: ConfirmEmailChangeRequest) => {
    await updateAccount(
      async () => requireData(await apiClient.POST('/api/auth/email/confirm', { body: request }), 'Email change'),
    )

    // This ends the account's older sessions, so another tab's request sent before could be refused and clear the cookie.
    tellOtherTabs(sessionAccountId() ?? null)
  }, [updateAccount, tellOtherTabs])

  const updateProfile = useCallback(async (request: UpdateProfileRequest) => {
    await updateAccount(
      async () => requireData(await apiClient.PUT('/api/auth/profile', { body: request }), 'Profile'),
    )
  }, [updateAccount])

  const logout = useCallback(async () => {
    setPendingVerification(null)
    await changeAccount(async () => {
      await apiClient.POST('/api/auth/logout')

      return null
    })
  }, [changeAccount])

  const switchChurch = useCallback(async (churchId: string) => {
    await updateAccount(
      async () => requireData(await apiClient.POST('/api/auth/church/{churchId}', { params: { path: { churchId } } }), 'Church switch'),
      keepOnlyChurchOf,
    )
  }, [updateAccount, keepOnlyChurchOf])

  const acceptInvitation = useCallback(async (link: InvitationLink) => {
    await updateAccount(
      async () => requireData(await apiClient.POST('/api/invitations/accept', { body: link }), 'Invitation'),
      // The session now acts in another church, possibly with a new role, so nothing cached before may be shown.
      () => queryClient.clear(),
    )
  }, [updateAccount, queryClient])

  const clearPendingVerification = useCallback(() => setPendingVerification(null), [])

  // A new object restarts the expiry effect above.
  const renewPendingVerification = useCallback(
    () => setPendingVerification((pending) => (pending === null ? null : { ...pending })),
    [],
  )

  // Stable functions and a memoized value, so consumers re-render only when the user or loading state changes
  // (react.dev/reference/react/useContext#optimizing-re-renders-when-passing-objects-and-functions).
  const value = useMemo(
    () => ({
      user,
      loading,
      lookupFailed,
      pendingVerification,
      login,
      register,
      confirmEmail,
      resetPassword,
      clearPendingVerification,
      renewPendingVerification,
      confirmEmailChange,
      updateProfile,
      logout,
      refreshUser,
      switchChurch,
      acceptInvitation,
    }),
    [
      user,
      loading,
      lookupFailed,
      pendingVerification,
      login,
      register,
      confirmEmail,
      resetPassword,
      clearPendingVerification,
      renewPendingVerification,
      confirmEmailChange,
      updateProfile,
      logout,
      refreshUser,
      switchChurch,
      acceptInvitation,
    ],
  )

  return <AuthContext value={value}>{children}</AuthContext>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const context = useContext(AuthContext)

  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider')
  }

  return context
}
