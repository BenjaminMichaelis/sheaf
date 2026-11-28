import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import type { ChurchRole } from '@/auth/permissions'
import { useChurch } from '@/contexts/ChurchContext'
import { errorText } from '@/services/apiClient'
import { latestInvitationQuery } from '@/services/churchQueries'
import { describeInvitation } from '@/utils/invitations'
import { Loading, RetryButton } from './Feedback'
import InviteDialog from './InviteDialog'
import { useRevokeInvitation } from './useRevokeInvitation'

interface InvitationSectionProps {
  churchId: string
  ownRole: ChurchRole
  person: { id: string; name: string; email?: string | null }
}

/** For Admins on a person's page: their latest invitation, and sending or revoking one. */
export default function InvitationSection({ churchId, ownRole, person }: InvitationSectionProps) {
  const { timeZoneId } = useChurch()
  const [inviting, setInviting] = useState(false)
  const latest = useQuery(latestInvitationQuery(churchId, person.id))
  const revoke = useRevokeInvitation(churchId)
  const pending = latest.data?.status === 'Pending' ? latest.data : null

  return (
    <Box component="section" aria-labelledby="person-invitation-heading" sx={{ mt: 4 }}>
      <Typography id="person-invitation-heading" variant="h6" component="h2" gutterBottom>
        Invitation
      </Typography>
      {latest.isPending ? (
        <Loading />
      ) : latest.isError ? (
        <Alert severity="error" action={<RetryButton onClick={() => void latest.refetch()} />}>
          {errorText(latest.error)}
        </Alert>
      ) : (
        <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
          <Typography color="text.secondary">
            {latest.data === null
              ? `${person.name} hasn't been invited to use Sheaf.`
              : `${latest.data.role}: ${describeInvitation(latest.data, timeZoneId)}`}
          </Typography>
          <Stack direction="row" spacing={1}>
            <Button variant="outlined" onClick={() => setInviting(true)}>
              {latest.data === null ? 'Invite' : 'Send a new invitation'}
            </Button>
            {pending !== null && (
              <Button color="error" onClick={() => revoke.mutate(pending.id)} loading={revoke.isPending}>
                Revoke
              </Button>
            )}
          </Stack>
        </Stack>
      )}
      {/* Mounted only while open, so each invitation starts from the person's current address. */}
      {inviting && <InviteDialog churchId={churchId} ownRole={ownRole} person={person} onClose={() => setInviting(false)} />}
    </Box>
  )
}
