import { useState } from 'react'
import Button from '@mui/material/Button'
import List from '@mui/material/List'
import ListItemButton from '@mui/material/ListItemButton'
import ListItemText from '@mui/material/ListItemText'
import Paper from '@mui/material/Paper'
import Typography from '@mui/material/Typography'
import Container from '@mui/material/Container'
import { useSnackbar } from 'notistack'
import AccountUnknownAlert from '@/components/AccountUnknownAlert'
import { useAuth } from '@/contexts/AuthContext'
import { useChurch } from '@/contexts/ChurchContext'

export default function Home() {
  const { user, lookupFailed } = useAuth()
  const { church, churches, labels } = useChurch()

  if (user?.isAuthenticated && church === null) {
    return churches.length > 0 ? <ChooseChurch /> : <NoChurch />
  }

  if (church !== null) {
    return (
      <Container maxWidth="sm" disableGutters sx={{ mt: 4 }}>
        <Typography variant="h4" component="h1" gutterBottom>
          {church.churchName}
        </Typography>
        <Typography color="text.secondary" gutterBottom>
          Signed in as {church.role}.
        </Typography>
        <Button href="/groups" variant="contained" sx={{ mt: 2 }}>
          View {labels.many}
        </Button>
      </Container>
    )
  }

  return (
    <Container maxWidth="sm" disableGutters sx={{ mt: 4 }}>
      <Typography variant="h4" component="h1" gutterBottom>
        Sheaf
      </Typography>
      <Typography color="text.secondary">Leader-first relational capture for churches.</Typography>
      {lookupFailed && <AccountUnknownAlert sx={{ mt: 2 }} />}
    </Container>
  )
}

function NoChurch() {
  return (
    <Container maxWidth="sm" disableGutters sx={{ mt: 4 }}>
      <Typography variant="h4" component="h1" gutterBottom>
        You're not part of a church yet
      </Typography>
      <Typography color="text.secondary">
        Ask an administrator at your church to give your account access, then sign in again.
      </Typography>
    </Container>
  )
}

/** The account belongs to churches but none is selected, for example after losing access to the one it had. */
function ChooseChurch() {
  const { churches, switchChurch } = useChurch()
  const { enqueueSnackbar } = useSnackbar()
  const [switching, setSwitching] = useState(false)

  const choose = async (churchId: string) => {
    setSwitching(true)

    try {
      await switchChurch(churchId)
    } catch (error) {
      enqueueSnackbar(error instanceof Error ? error.message : 'Could not select church.', { variant: 'error' })
    } finally {
      setSwitching(false)
    }
  }

  return (
    <Container maxWidth="sm" disableGutters sx={{ mt: 4 }}>
      <Typography id="choose-church-heading" variant="h4" component="h1" gutterBottom>
        Choose a church
      </Typography>
      <Paper variant="outlined">
        <List disablePadding aria-labelledby="choose-church-heading">
          {churches.map(option => (
            <ListItemButton key={option.churchId} disabled={switching} onClick={() => void choose(option.churchId)}>
              <ListItemText primary={option.churchName} secondary={option.role} />
            </ListItemButton>
          ))}
        </List>
      </Paper>
    </Container>
  )
}
