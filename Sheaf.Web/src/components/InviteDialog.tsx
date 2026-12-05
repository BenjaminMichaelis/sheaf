import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useSnackbar } from 'notistack'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogContentText from '@mui/material/DialogContentText'
import DialogTitle from '@mui/material/DialogTitle'
import MenuItem from '@mui/material/MenuItem'
import TextField from '@mui/material/TextField'
import { grantableRoles, type ChurchRole } from '@/auth/permissions'
import { errorText } from '@/services/apiClient'
import { invitationsKey, invitePerson, personQuery } from '@/services/churchQueries'

interface InviteDialogProps {
  churchId: string
  /** The inviting Admin's own role; they can't grant a higher one. */
  ownRole: ChurchRole
  person: { id: string; name: string; email?: string | null }
  onClose: () => void
}

/**
 * Sends a person a link to use the church with a chosen role. The address starts as the person's own and can change.
 * Mounted only while open, so its fields start fresh each time.
 */
export default function InviteDialog({ churchId, ownRole, person, onClose }: InviteDialogProps) {
  const queryClient = useQueryClient()
  const { enqueueSnackbar } = useSnackbar()
  const [email, setEmail] = useState(person.email ?? '')
  const [role, setRole] = useState<ChurchRole>('Leader')

  const invite = useMutation({
    mutationFn: () => invitePerson(churchId, person.id, { email: email.trim(), role }),
    onSuccess: invitation => {
      enqueueSnackbar(`Invitation sent to ${invitation.email}`, { variant: 'success' })
      onClose()
    },
    // A refusal, such as another Admin inviting at the same moment, can also mean the shown invitation is out of date.
    // Inviting also changes the person's version, so the profile is reloaded before anyone saves an edit to it.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: invitationsKey(churchId) }),
        queryClient.invalidateQueries({ queryKey: personQuery(churchId, person.id).queryKey }),
      ]),
  })

  return (
    <Dialog open onClose={invite.isPending ? undefined : onClose} fullWidth maxWidth="xs">
      <Box
        component="form"
        onSubmit={event => {
          event.preventDefault()
          invite.mutate()
        }}
      >
        <DialogTitle>Invite {person.name}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {/* The API's ChurchInvitation.Lifetime. */}
            They get an email with a link that works once, for 7 days. Accepting it lets the account with this address use
            the church as {person.name}. Any earlier invitation for them stops working.
          </DialogContentText>
          <TextField
            label="Email"
            type="email"
            value={email}
            onChange={event => setEmail(event.target.value)}
            required
            fullWidth
            margin="normal"
            autoFocus
            autoComplete="off"
          />
          <TextField
            select
            label="Role"
            value={role}
            onChange={event => setRole(grantableRoles(ownRole).find(option => option === event.target.value) ?? role)}
            fullWidth
            margin="normal"
          >
            {grantableRoles(ownRole).map(option => (
              <MenuItem key={option} value={option}>
                {option}
              </MenuItem>
            ))}
          </TextField>
          {invite.isError && (
            <Alert severity="error" sx={{ mt: 1 }}>
              {errorText(invite.error)}
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={invite.isPending}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" loading={invite.isPending}>
            Send invitation
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  )
}
