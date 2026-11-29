import { useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSnackbar } from 'notistack'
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
import type { components } from '@/api/schema'
import { Loading, RetryButton } from '@/components/Feedback'
import { EndGroupDialog, GroupFormDialog } from '@/components/GroupDialogs'
import PagedListFooter from '@/components/PagedList'
import { pagedState } from '@/utils/paging'
import { useChurch } from '@/contexts/ChurchContext'
import { ApiError } from '@/services/apiClient'
import { endGroup, groupQuery, groupTypesQuery, meetingsQuery, updateGroup } from '@/services/churchQueries'
import { formatDate } from '@/utils/dates'
import { offersAttendance, phaseOf } from '@/utils/groups'

type Group = components['schemas']['GroupResponse']

type GroupRequest = components['schemas']['GroupRequest']

/**
 * A group's page: its recorded meetings, newest first, and recording a new one (#188 UI-ATT-07). Staff can also edit the
 * group and end it (UI-GRP-02, 04).
 */
export default function GroupMeetings() {
  const { groupId = '' } = useParams()
  const { church } = useChurch()

  // The route only renders this with a church selected.
  return church ? <GroupPage churchId={church.churchId} groupId={groupId} /> : null
}

function GroupPage({ churchId, groupId }: { churchId: string; groupId: string }) {
  const { labels, can, timeZoneId } = useChurch()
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
      <GroupType churchId={churchId} group={group.data} groupWord={labels.one} />

      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', my: 2 }}>
        {offersAttendance(phase, can) && (
          <Button variant="contained" href={`/groups/${groupId}/attendance`}>
            Take attendance
          </Button>
        )}
        {can('manageGroups') && timeZoneId !== null && <ManageGroup churchId={churchId} group={group.data} timeZoneId={timeZoneId} ended={phase === 'ended'} />}
      </Stack>

      <Meetings churchId={churchId} groupId={groupId} />
    </Container>
  )
}

/** The church's word for a group, and the group's type when it has one. */
function GroupType({ churchId, group, groupWord }: { churchId: string; group: Group; groupWord: string }) {
  const types = pagedState(useInfiniteQuery({ ...groupTypesQuery(churchId), enabled: group.groupTypeId !== null })).items
  const type = types.find(t => t.id === group.groupTypeId)

  return (
    <Typography color="text.secondary" gutterBottom>
      {type ? `${groupWord} · ${type.name}` : groupWord}
    </Typography>
  )
}

/** Editing the group and ending it, for Staff. Each change is checked against the group as it was when opened. */
function ManageGroup({ churchId, group, timeZoneId, ended }: { churchId: string; group: Group; timeZoneId: string; ended: boolean }) {
  const { labels } = useChurch()
  const queryClient = useQueryClient()
  const { enqueueSnackbar } = useSnackbar()
  // The group as it was when a dialog opened; its version is what a change is checked against.
  const [editing, setEditing] = useState<Group | null>(null)
  const [ending, setEnding] = useState<Group | null>(null)
  // Set on the click itself, so a quick double click sends one change, not a second that the version check would refuse.
  const sending = useRef(false)

  const send = (start: () => void) => {
    if (sending.current) return

    sending.current = true
    start()
  }

  const saved = (updated: Group, message: string) => {
    queryClient.setQueryData(groupQuery(churchId, group.id).queryKey, updated)
    void queryClient.invalidateQueries({ queryKey: ['church', churchId, 'groups', 'list'] })
    enqueueSnackbar(message, { variant: 'success' })
  }

  const edit = useMutation({
    mutationFn: ({ snapshot, request }: { snapshot: Group; request: GroupRequest }) => updateGroup(churchId, snapshot.id, snapshot.version, request),
    onSuccess: updated => {
      saved(updated, `${updated.name} saved.`)
      setEditing(null)
    },
    onSettled: () => {
      sending.current = false
    },
  })

  const end = useMutation({
    mutationFn: ({ snapshot, endsAt }: { snapshot: Group; endsAt: string }) => endGroup(churchId, snapshot.id, snapshot.version, endsAt),
    onSuccess: updated => {
      saved(updated, `${updated.name} ended.`)
      setEnding(null)
    },
    onSettled: () => {
      sending.current = false
    },
  })

  /** For a refusal because someone changed the group meanwhile: says so and offers to start again from it as it is now. */
  const changedElsewhere = (error: Error | null, restart: (fresh: Group) => void, reset: () => void) =>
    error instanceof ApiError && error.status === 412 ? (
      <Alert
        severity="warning"
        action={
          <Button
            color="inherit"
            size="small"
            onClick={async () => {
              const fresh = await queryClient.fetchQuery({ ...groupQuery(churchId, group.id), staleTime: 0 })
              reset()
              restart(fresh)
            }}
          >
            Reload
          </Button>
        }
      >
        Someone changed this {labels.one.toLowerCase()} since you opened it, or people joined or left. Reload to see it as it is now, then try again.
      </Alert>
    ) : null

  const errorOf = (error: Error | null) => (error && !(error instanceof ApiError && error.status === 412) ? error.message : null)

  return (
    <>
      <Button variant="outlined" onClick={() => setEditing(group)}>
        Edit
      </Button>
      {!ended && (
        <Button color="error" onClick={() => setEnding(group)}>
          End {labels.one.toLowerCase()}
        </Button>
      )}

      <GroupFormDialog
        key={editing?.version}
        open={editing !== null}
        churchId={churchId}
        timeZoneId={timeZoneId}
        groupWord={labels.one}
        group={editing ?? group}
        saving={edit.isPending}
        error={errorOf(edit.error)}
        notice={changedElsewhere(edit.error, setEditing, edit.reset)}
        onSave={request => editing && send(() => edit.mutate({ snapshot: editing, request }))}
        onClose={() => {
          edit.reset()
          setEditing(null)
        }}
      />
      <EndGroupDialog
        key={ending?.version}
        open={ending !== null}
        timeZoneId={timeZoneId}
        groupWord={labels.one}
        group={ending ?? group}
        saving={end.isPending}
        error={errorOf(end.error)}
        notice={changedElsewhere(end.error, setEnding, end.reset)}
        onEnd={endsAt => ending && send(() => end.mutate({ snapshot: ending, endsAt }))}
        onClose={() => {
          end.reset()
          setEnding(null)
        }}
      />
    </>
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
