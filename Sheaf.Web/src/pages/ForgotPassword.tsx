import { useState } from 'react'
import Box from '@mui/material/Box'
import TextField from '@mui/material/TextField'
import Button from '@mui/material/Button'
import Typography from '@mui/material/Typography'
import Link from '@mui/material/Link'
import FormCard from '@/components/FormCard'
import { useSnackbar } from 'notistack'
import { apiClient, errorText } from '@/services/apiClient'

/** Asks for a password reset link. The link opens the page that sets the new password (ResetPassword). */
export default function ForgotPassword() {
  const [email, setEmail] = useState('')
  const [linkSent, setLinkSent] = useState(false)
  const [loading, setLoading] = useState(false)
  const { enqueueSnackbar } = useSnackbar()

  const handleRequest = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)

    try {
      await apiClient.POST('/api/auth/forgot-password', { body: { email } })
      setLinkSent(true)
    } catch (error) {
      enqueueSnackbar(error instanceof Error ? errorText(error) : 'Could not send a link', { variant: 'error' })
    } finally {
      setLoading(false)
    }
  }

  return (
    <FormCard>
      <Typography variant="h4" component="h1" gutterBottom>
        Reset password
      </Typography>
      {linkSent ? (
        <Box sx={{ mt: 2 }}>
          <Typography variant="body2" color="text.secondary" data-testid="link-sent">
            If {email} has an account, we emailed it a link to choose a new password. The email says how long the link works.
          </Typography>
          <Button fullWidth sx={{ mt: 2 }} onClick={() => setLinkSent(false)}>
            Use a different email
          </Button>
        </Box>
      ) : (
        <Box component="form" onSubmit={handleRequest} sx={{ mt: 2 }}>
          <TextField
            fullWidth
            label="Email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            margin="normal"
            required
            autoFocus
            autoComplete="email"
            data-testid="email-input"
          />
          <Button
            type="submit"
            variant="contained"
            fullWidth
            size="large"
            sx={{ mt: 3 }}
            loading={loading}
            data-testid="send-link-button"
          >
            Send link
          </Button>
        </Box>
      )}
      <Box sx={{ mt: 2, textAlign: 'center' }}>
        <Typography variant="body2">
          <Link href="/login">
            Back to login
          </Link>
        </Typography>
      </Box>
    </FormCard>
  )
}
