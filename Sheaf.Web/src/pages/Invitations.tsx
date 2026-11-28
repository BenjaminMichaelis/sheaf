import { useInfiniteQuery } from '@tanstack/react-query'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import Link from '@mui/material/Link'
import List from '@mui/material/List'
import ListItem from '@mui/material/ListItem'
import ListItemText from '@mui/material/ListItemText'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { Loading, RetryButton } from '@/components/Feedback'
import PagedListFooter from '@/components/PagedList'
import { useChurch } from '@/contexts/ChurchContext'
import { useRevokeInvitation } from '@/components/useRevokeInvitation'
import { invitationsQuery } from '@/services/churchQueries'
import { describeInvitation, type Invitation } from '@/utils/invitations'
import { pagedState } from '@/utils/paging'

/** Every invitation the church has sent, newest first: who it was for, where it stands, and revoking pending ones. */
export default function Invitations() {
  const { church, can } = useChurch()

  // The route only renders this with a church selected.
  if (church === null) return null

  return (
    <Box sx={{ maxWidth: 720, mx: 'auto' }}>
      <Typography variant="h4" component="h1" gutterBottom>
        Invitations
      </Typography>
      {can('manageMemberships') ? (
        <InvitationList churchId={church.churchId} />
      ) : (
        <Alert severity="info">Only Admins can see and manage invitations.</Alert>
      )}
    </Box>
  )
}

function InvitationList({ churchId }: { churchId: string }) {
  const result = useInfiniteQuery(invitationsQuery(churchId))
  const state = pagedState(result)

  if (state.firstPageError !== null) {
    return (
      <Alert severity="error" action={<RetryButton onClick={() => void result.refetch()} />}>
        {state.firstPageError}
      </Alert>
    )
  }

  if (!state.loaded) return <Loading />

  if (state.items.length === 0) {
    return <Typography color="text.secondary">No one has been invited yet. Invite people from their page.</Typography>
  }

  return (
    <>
      <List aria-label="Invitations">
        {state.items.map((invitation, index) => (
          <InvitationRow key={invitation.id} churchId={churchId} invitation={invitation} divider={index < state.items.length - 1} />
        ))}
      </List>
      <PagedListFooter state={state} fetchNextPage={() => void result.fetchNextPage()} />
    </>
  )
}

function InvitationRow({ churchId, invitation, divider }: { churchId: string; invitation: Invitation; divider: boolean }) {
  const { timeZoneId } = useChurch()
  const revoke = useRevokeInvitation(churchId)

  return (
    <ListItem
      divider={divider}
      secondaryAction={
        invitation.status === 'Pending' ? (
          <Button
            color="error"
            onClick={() => revoke.mutate(invitation.id)}
            loading={revoke.isPending}
            aria-label={`Revoke invitation for ${invitation.personName}`}
          >
            Revoke
          </Button>
        ) : undefined
      }
    >
      <ListItemText
        primary={
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <span>
              <Link href={`/people/${invitation.personId}`}>{invitation.personName}</Link>
              {`, ${invitation.role}`}
            </span>
            <Chip label={invitation.status} size="small" color={invitation.status === 'Pending' ? 'primary' : 'default'} />
          </Stack>
        }
        secondary={describeInvitation(invitation, timeZoneId)}
      />
    </ListItem>
  )
}
