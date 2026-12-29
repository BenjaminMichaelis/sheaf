import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Link from '@mui/material/Link'
import Typography from '@mui/material/Typography'
import { useSnackbar } from 'notistack'
import FormCard from '@/components/FormCard'
import AccountUnknownAlert from '@/components/AccountUnknownAlert'
import { NewPasswordFields } from '@/components/AccountFields'
import { useAuth } from '@/contexts/AuthContext'
import { ApiError, errorText } from '@/services/apiClient'
import { passwordMismatch } from '@/services/passwords'
import { pathAfterSignIn } from '@/utils/invitationLink'
import { parseResetLink, RESET_PASSWORD_PATH, type ResetLink } from '@/utils/resetLink'

/**
 * Where a password reset email's link lands. It sets the new password and signs in, which also lifts a lockout and
 * verifies the email. The link is kept only in this page's memory, so reloading the page needs the link again.
 */
export default function ResetPassword() {
  const location = useLocation()
  const navigate = useNavigate()
  const { user, loading: accountLoading, lookupFailed, resetPassword } = useAuth()
  const { enqueueSnackbar } = useSnackbar()
  const [link, setLink] = useState(() => parseResetLink(location.hash))
  const [readHash, setReadHash] = useState(location.hash)
  // The link the API refused, if any. A newer link opened since isn't refused until it is tried.
  const [refusedLink, setRefusedLink] = useState<ResetLink | null>(null)
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [loading, setLoading] = useState(false)

  // A newer link opened in this tab replaces the one the page already read, even when it is incomplete: the form must
  // never submit a link other than the last one opened. Opening the same link again changes nothing.
  if (location.hash && location.hash !== readHash) {
    setReadHash(location.hash)
    setLink(parseResetLink(location.hash))
  }

  const rejected = link !== null && link === refusedLink
  const otherAccount = link !== null && user?.isAuthenticated === true && user.userId !== undefined && user.userId !== link.userId

  // The token leaves the address bar (and so history and bookmarks) as soon as the page has read it.
  useEffect(() => {
    if (location.hash) navigate(RESET_PASSWORD_PATH, { replace: true })
  }, [location.hash, navigate])

  // Lets a submission that is still waiting see whether a newer link was opened, or the page left, meanwhile.
  const latestLink = useRef<ResetLink | null>(null)

  useEffect(() => {
    latestLink.current = link

    return () => {
      latestLink.current = null
    }
  }, [link])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    if (link === null) return

    const mismatch = passwordMismatch(newPassword, confirmPassword)

    if (mismatch) {
      enqueueSnackbar(mismatch, { variant: 'error' })

      return
    }

    setLoading(true)
    const submitted = link

    try {
      const account = await resetPassword({ userId: submitted.userId, token: submitted.token, newPassword })
      // The link may be for another account than the person expected, so say which one they are now signed in as.
      enqueueSnackbar(`Password changed. You're signed in as ${account.email ?? 'the account the link was for'}.`, {
        variant: 'success',
      })

      // A newer link's token is held only by this page, so leaving would lose it. Nobody is pulled back who already left.
      if (latestLink.current === submitted) navigate(pathAfterSignIn(), { replace: true })
    } catch (error) {
      if (error instanceof ApiError && refusesLink(error)) {
        setRefusedLink(submitted)

        return
      }

      enqueueSnackbar(error instanceof Error ? errorText(error) : 'Could not reset the password', { variant: 'error' })
    } finally {
      setLoading(false)
    }
  }

  return (
    <FormCard>
      <Typography variant="h4" component="h1" gutterBottom>
        Choose a new password
      </Typography>
      {link === null ? (
        <Alert severity="warning" sx={{ mt: 2 }} data-testid="missing-link">
          Open the link from your password reset email to choose a new password. If it no longer works, request a new
          one.
        </Alert>
      ) : rejected ? (
        <Alert severity="warning" sx={{ mt: 2 }} data-testid="rejected-link" tabIndex={-1} ref={focusOnMount}>
          This reset link is incorrect or has expired. Request a new one and open the link in the newest email.
        </Alert>
      ) : (
        <Box component="form" onSubmit={handleSubmit} sx={{ mt: 2 }}>
          {lookupFailed && <AccountUnknownAlert sx={{ mb: 1 }} />}
          {otherAccount && (
            <Alert severity="info" sx={{ mb: 1 }} data-testid="other-account">
              This link is for a different account than the one you're signed in as ({user?.email}). Setting a password
              signs you in as the account the link is for.
            </Alert>
          )}
          <NewPasswordFields
            autoFocus
            password={newPassword}
            confirmPassword={confirmPassword}
            onPasswordChange={setNewPassword}
            onConfirmPasswordChange={setConfirmPassword}
          />
          <Button
            type="submit"
            variant="contained"
            fullWidth
            size="large"
            sx={{ mt: 3 }}
            // Until the signed-in account is known, the page can't warn that the link is for a different one.
            loading={loading || accountLoading}
            disabled={lookupFailed}
            data-testid="reset-button"
          >
            Set new password
          </Button>
        </Box>
      )}
      <Box sx={{ mt: 2, textAlign: 'center' }}>
        <Typography variant="body2">
          <Link href="/forgot-password">Request a new link</Link>
        </Typography>
      </Box>
    </FormCard>
  )
}

/** The API refused the link itself (wrong, expired, used, or cut short), rather than the new password. */
function refusesLink(error: ApiError) {
  return Object.keys(error.problem?.errors ?? {}).some(field => LINK_FIELDS.test(field))
}

const LINK_FIELDS = /^(token|userId)$/i

/** Moves focus to the warning that replaced the form, so keyboard users aren't left on the page body. */
function focusOnMount(element: HTMLDivElement | null) {
  element?.focus()
}
