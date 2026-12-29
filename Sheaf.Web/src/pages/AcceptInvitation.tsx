import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Alert from '@mui/material/Alert'
import AlertTitle from '@mui/material/AlertTitle'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Paper from '@mui/material/Paper'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useSnackbar } from 'notistack'
import type { components } from '@/api/schema'
import { Loading, RetryButton } from '@/components/Feedback'
import AccountUnknownAlert from '@/components/AccountUnknownAlert'
import { useAuth } from '@/contexts/AuthContext'
import { apiClient, ApiError, errorText, requireData } from '@/services/apiClient'
import {
  ACCEPT_INVITATION_PATH,
  heldInvitationLink,
  holdInvitationLink,
  parseInvitationLink,
  releaseInvitationLink,
  type InvitationLink,
} from '@/utils/invitationLink'

type InvitationPreview = components['schemas']['InvitationPreview']

/** Refusals that trying again won't change, so the link shouldn't bring the person back here after signing in. */
const FINAL_PROBLEMS = new Set([
  'tag:sheaf,2026:problems/invitation-closed',
  'tag:sheaf,2026:problems/invitation-person-linked',
  'tag:sheaf,2026:problems/invitation-account-linked',
])

/**
 * Where an invitation email's link lands. It shows the church and role the email named, then lets the invited address
 * sign in (or create an account) and accept. The link is held for the tab meanwhile, so signing in comes back here.
 */
export default function AcceptInvitation() {
  const location = useLocation()
  const navigate = useNavigate()
  const { user, loading, lookupFailed, logout, refreshUser, acceptInvitation } = useAuth()
  const { enqueueSnackbar } = useSnackbar()
  const queryClient = useQueryClient()
  const [fromUrl] = useState(() => parseInvitationLink(location.search, location.hash))
  const [link] = useState(() => fromUrl ?? heldInvitationLink())

  // The token leaves the address bar (and so history and bookmarks) once it is held for the tab.
  useEffect(() => {
    if (fromUrl === null) return

    holdInvitationLink(fromUrl)
    navigate(ACCEPT_INVITATION_PATH, { replace: true })
  }, [fromUrl, navigate])

  const accept = useMutation({
    mutationFn: ({ link: accepted }: { link: InvitationLink; churchName: string }) => acceptInvitation(accepted),
    onSuccess: (_, { churchName }) => {
      releaseInvitationLink()
      enqueueSnackbar(`You've joined ${churchName}`, { variant: 'success' })
      navigate('/', { replace: true })
    },
    onError: error => {
      // The shown preview may still say Pending; reloading it replaces the Accept button with why it can't be used.
      if (isFinal(error)) void queryClient.invalidateQueries({ queryKey: previewKey(link) })

      // The session ended (for example, the password changed elsewhere), so the page shows signing in again.
      if (error instanceof ApiError && error.status === 401) void refreshUser()
    },
  })

  // Accepting clears every cached query, so the preview is not fetched again while accepting or after it.
  const preview = useQuery({
    queryKey: previewKey(link),
    queryFn: link === null || accept.isPending || accept.isSuccess ? skipToken : () => previewInvitation(link),
  })

  // A link the API can't read (400) or doesn't know (404) won't work later either.
  const invalidLink = preview.error instanceof ApiError && (preview.error.status === 404 || preview.error.status === 400)
  // Some refusals leave the invitation Pending (its Person was made inactive, say), so the preview alone would keep
  // offering an Accept that can only fail the same way.
  const refused = isFinal(accept.error)
  const status = preview.data?.status
  // A link that can't be used any more shouldn't bring the person back here after their next sign-in. That includes an
  // accepted one: whoever accepted it already has the church, and anyone else can't use it. The page keeps the link it
  // read, so its button still works.
  const spent = invalidLink || refused || status === 'Expired' || status === 'Revoked' || status === 'Accepted'
  useEffect(() => {
    if (spent) releaseInvitationLink()
  }, [spent])

  return (
    <Box sx={{ maxWidth: 480, mx: 'auto', mt: 4 }}>
      <Paper elevation={3} sx={{ p: 4 }}>
        <Typography variant="h4" component="h1" gutterBottom>
          Accept invitation
        </Typography>
        {link === null ? (
          <Alert severity="info">Open the link in your invitation email to accept it.</Alert>
        ) : preview.isPending || loading ? (
          <Loading />
        ) : lookupFailed ? (
          <AccountUnknownAlert />
        ) : preview.isError ? (
          <Alert
            severity="error"
            action={invalidLink ? undefined : <RetryButton onClick={() => void preview.refetch()} />}
          >
            {errorText(preview.error)}
          </Alert>
        ) : (
          <Stack spacing={2}>
            <Typography>
              You're invited to use Sheaf for <strong>{preview.data.churchName}</strong> as {roleWithArticle(preview.data.role)}.
              The invitation was sent to <strong>{preview.data.email}</strong>.
            </Typography>
            <Choice
              preview={preview.data}
              signedInEmail={user?.isAuthenticated ? (user.email ?? null) : null}
              accepting={accept.isPending}
              refused={refused}
              onAccept={() => accept.mutate({ link, churchName: preview.data.churchName })}
              onSignIn={() => navigate('/login')}
              onRegister={() => navigate('/register', { state: { email: preview.data.email } })}
              onSignOut={() => void logout()}
            />
            {accept.isError && (
              <Alert severity="error">
                {accept.error instanceof ApiError && accept.error.status === 401
                  ? 'Your session ended. Sign in again to accept.'
                  : errorText(accept.error)}
              </Alert>
            )}
          </Stack>
        )}
      </Paper>
    </Box>
  )
}

interface ChoiceProps {
  preview: InvitationPreview
  /** The signed-in account's email, or null when nobody is signed in. */
  signedInEmail: string | null
  accepting: boolean
  /** Accepting was refused for a reason trying again won't change, which the page shows instead. */
  refused: boolean
  onAccept: () => void
  onSignIn: () => void
  onRegister: () => void
  onSignOut: () => void
}

/** What the person can do with the invitation, given its status and who is signed in. */
function Choice({ preview, signedInEmail, accepting, refused, onAccept, onSignIn, onRegister, onSignOut }: ChoiceProps) {
  const isInvitedAccount = signedInEmail !== null && sameAddress(signedInEmail, preview.email)

  if (preview.status === 'Expired' || preview.status === 'Revoked') {
    return (
      <Alert severity="warning">
        <AlertTitle>{preview.status === 'Expired' ? 'This invitation has expired' : 'This invitation was revoked'}</AlertTitle>
        Ask your church's administrator to send a new one.
      </Alert>
    )
  }

  if (refused) return null

  if (signedInEmail === null) {
    return (
      <>
        <Typography>Sign in, or create an account, with {preview.email} to accept.</Typography>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <Button variant="contained" onClick={onSignIn}>
            Sign in
          </Button>
          <Button variant="outlined" onClick={onRegister}>
            Create account
          </Button>
        </Stack>
      </>
    )
  }

  if (!isInvitedAccount) {
    return (
      <Alert
        severity="warning"
        action={
          <Button color="inherit" size="small" onClick={onSignOut}>
            Sign out
          </Button>
        }
      >
        You're signed in as {signedInEmail}. Sign in as {preview.email} to accept this invitation.
      </Alert>
    )
  }

  // Accepting a used invitation again only opens its church, for someone who already accepted it in another tab.
  return preview.status === 'Accepted' ? (
    <>
      <Alert severity="info">You've already accepted this invitation.</Alert>
      <Button variant="contained" onClick={onAccept} loading={accepting}>
        Open {preview.churchName}
      </Button>
    </>
  ) : (
    <Button variant="contained" onClick={onAccept} loading={accepting}>
      Accept invitation
    </Button>
  )
}

/** Whether accepting was refused for a reason trying again won't change. */
function isFinal(error: Error | null) {
  return error instanceof ApiError && FINAL_PROBLEMS.has(error.problem?.type ?? '')
}

/** The preview's query key; it holds the link, so each link has its own cached preview. */
function previewKey(link: InvitationLink | null) {
  return ['invitation', link] as const
}

async function previewInvitation(link: InvitationLink) {
  const result = await apiClient.POST('/api/invitations/preview', { body: link })

  return requireData(result, 'Invitation')
}

/** Emails compare without regard to case, as the API matches them (Identity upper-cases both). */
function sameAddress(a: string, b: string) {
  return a.toUpperCase() === b.toUpperCase()
}

function roleWithArticle(role: string) {
  return `${/^[AEIOU]/.test(role) ? 'an' : 'a'} ${role}`
}
