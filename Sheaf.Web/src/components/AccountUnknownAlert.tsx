import Alert, { type AlertProps } from '@mui/material/Alert'
import { useAuth } from '@/contexts/AuthContext'
import { RetryButton } from './Feedback'

/** Shown while `lookupFailed`: the person may well be signed in, so they are offered a retry, not a sign-in. */
export default function AccountUnknownAlert({ sx }: Pick<AlertProps, 'sx'>) {
  const { refreshUser } = useAuth()

  return (
    <Alert severity="error" sx={sx} data-testid="account-unknown" action={<RetryButton onClick={() => void refreshUser()} />}>
      Could not check who is signed in.
    </Alert>
  )
}
