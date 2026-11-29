import { useParams } from 'react-router-dom'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import List from '@mui/material/List'
import ListItem from '@mui/material/ListItem'
import ListItemButton from '@mui/material/ListItemButton'
import ListItemText from '@mui/material/ListItemText'
import Paper from '@mui/material/Paper'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import Container from '@mui/material/Container'
import { Loading, RetryButton } from '@/components/Feedback'
import PagedListFooter from '@/components/PagedList'
import { pagedState } from '@/utils/paging'
import { useChurch } from '@/contexts/ChurchContext'
import { groupQuery, meetingsQuery } from '@/services/churchQueries'
import { formatDate } from '@/utils/dates'
import { offersAttendance, phaseOf } from '@/utils/groups'

/** A group's page: its recorded meetings, newest first, and recording a new one (#188 UI-ATT-07). */
export default function GroupMeetings() {
  const { groupId = '' } = useParams()
  const { church } = useChurch()

  // The route only renders this with a church selected.
  return church ? <GroupPage churchId={church.churchId} groupId={groupId} /> : null
}

function GroupPage({ churchId, groupId }: { churchId: string; groupId: string }) {
  const { labels, can } = useChurch()
  const group = useQuery(groupQuery(churchId, groupId))

  // A failed background refresh keeps what is shown; only a group that never loaded shows the error.
  if (group.data === undefined) {
    return group.isError ? (
      <Alert severity="error" action={<RetryButton onClick={() => void group.refetch()} />}>
        {group.error.message}
      </Alert>
    ) : (
      <Loading />
    )
  }

  const phase = phaseOf(group.data, new Date())

  return (
    <Container maxWidth="sm" disableGutters>
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 1 }}>
        <Typography variant="h4" component="h1">
          {group.data.name}
        </Typography>
        {phase === 'ended' && <Chip label="Ended" size="small" />}
      </Stack>
      <Typography color="text.secondary" gutterBottom>
        {labels.one}
      </Typography>

      {offersAttendance(phase, can) && (
        <Button variant="contained" href={`/groups/${groupId}/attendance`} sx={{ my: 2 }}>
          Take attendance
        </Button>
      )}

      <Meetings churchId={churchId} groupId={groupId} />
    </Container>
  )
}

function Meetings({ churchId, groupId }: { churchId: string; groupId: string }) {
  const result = useInfiniteQuery(meetingsQuery(churchId, groupId))
  const state = pagedState(result)
  const meetings = state.items

  return (
    <section aria-labelledby="meetings-heading">
      <Typography id="meetings-heading" variant="h6" component="h2" sx={{ mt: 2, mb: 1 }}>
        Meetings
      </Typography>

      {state.firstPageError && (
        <Alert severity="error" action={<RetryButton onClick={() => void result.refetch()} />}>
          {state.firstPageError}
        </Alert>
      )}

      {state.loaded && meetings.length === 0 && <Typography color="text.secondary">No meetings recorded yet.</Typography>}

      {meetings.length > 0 && (
        <Paper variant="outlined">
          <List disablePadding aria-labelledby="meetings-heading">
            {meetings.map((meeting, index) => (
              <ListItem key={meeting.id} disablePadding divider={index < meetings.length - 1}>
                <ListItemButton
                  href={`/groups/${groupId}/meetings/${meeting.id}`}
                  aria-label={`${formatDate(meeting.occurredOn)}, ${meeting.attendeeCount} present`}
                >
                  <ListItemText primary={formatDate(meeting.occurredOn)} secondary={`${meeting.attendeeCount} present`} />
                </ListItemButton>
              </ListItem>
            ))}
          </List>
        </Paper>
      )}

      <PagedListFooter state={state} fetchNextPage={() => void result.fetchNextPage()} />
    </section>
  )
}
