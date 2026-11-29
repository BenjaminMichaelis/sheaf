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
import GroupRoster from '@/components/GroupRoster'
import PagedListFooter from '@/components/PagedList'
import { pagedState } from '@/utils/paging'
import { useChurch } from '@/contexts/ChurchContext'
import { ApiError } from '@/services/apiClient'
import { endGroup, groupQuery, groupsQuery, groupTypesQuery, meetingsQuery, updateGroup } from '@/services/churchQueries'
import { formatChurchDate, formatDate } from '@/utils/dates'
import { offersAttendance, phaseOf } from '@/utils/groups'

type Group = components['schemas']['GroupResponse']

type GroupRequest = components['schemas']['GroupRequest']

/**
 * A group's page: its people (UI-GRP-06), its recorded meetings, newest first, and recording a new one (#188 UI-ATT-07).
 * Staff can also edit the group and end it (UI-GRP-02, 04).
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
  // Focus comes here when a dialog closes after the group has ended, since the button that opened it is gone.
  const heading = useRef<HTMLHeadingElement>(null)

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
  const { endsAt } = group.data

  return (
    <Container maxWidth="sm" disableGutters>
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 1 }}>
        <Typography ref={heading} tabIndex={-1} variant="h4" component="h1" sx={{ outline: 'none' }}>
          {group.data.name}
        </Typography>
        {phase === 'ended' && <Chip label="Ended" size="small" />}
      </Stack>
      <GroupType churchId={churchId} group={group.data} groupWord={labels.one} />
      {/* An end can be set for a later day; until then the group carries on, so its last day is shown either way. */}
      {endsAt !== null && timeZoneId !== null && (
        <Typography color="text.secondary">Last day: {formatChurchDate(new Date(Date.parse(endsAt) - 1).toISOString(), timeZoneId)}</Typography>
      )}

      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', my: 2 }}>
        {offersAttendance(phase, can) && (
          <Button variant="contained" href={`/groups/${groupId}/attendance`}>
            Take attendance
          </Button>
        )}
        {can('manageGroups') && timeZoneId !== null && (
          <ManageGroup churchId={churchId} group={group.data} timeZoneId={timeZoneId} focusPage={() => heading.current?.focus()} />
        )}
      </Stack>

      {timeZoneId !== null && (
        <GroupRoster churchId={churchId} group={group.data} timeZoneId={timeZoneId} groupWord={labels.one} manageLeaders={can('manageGroups')} />
      )}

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

/** Why the API refused a change, in words about what to fix; a version mismatch (412) is shown separately. */
function reasonFor(error: Error | null, invalid: string, ended: string) {
  if (error === null || isStale(error)) return null

  if (!(error instanceof ApiError)) return error.message

  return error.status === 400 ? invalid : error.status === 409 ? ended : error.message
}

/** Whether the API refused a change because the group changed since it was read. */
const isStale = (error: Error | null) => error instanceof ApiError && error.status === 412

interface ManageGroupProps {
  churchId: string
  group: Group
  timeZoneId: string
  /** Moves focus to the page, for when a dialog closes after the group has ended and its button is gone. */
  focusPage: () => void
}

/** Editing the group and ending it, for Staff. Each change is checked against the group as it was when opened. */
function ManageGroup({ churchId, group, timeZoneId, focusPage }: ManageGroupProps) {
  const { labels } = useChurch()
  const queryClient = useQueryClient()
  const { enqueueSnackbar } = useSnackbar()
  const word = labels.one.toLowerCase()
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
    void queryClient.invalidateQueries({ queryKey: groupsQuery(churchId).queryKey })
    // People's pages list their groups with the group's name and end.
    void queryClient.invalidateQueries({ queryKey: ['church', churchId, 'people'] })
    enqueueSnackbar(message, { variant: 'success' })
  }

  // A group that is gone, or out of reach now, is cleared from the page, which then says so. (Losing a role is told by
  // the dialog's own message, since the role doesn't come from the group.)
  const refused = (error: Error) => {
    if (error instanceof ApiError && error.status === 404) void queryClient.resetQueries({ queryKey: groupQuery(churchId, group.id).queryKey })
  }

  const edit = useMutation({
    mutationFn: ({ snapshot, request }: { snapshot: Group; request: GroupRequest }) => updateGroup(churchId, snapshot.id, snapshot.version, request),
    onSuccess: updated => {
      saved(updated, `${updated.name} saved.`)
      setEditing(null)
    },
    onError: refused,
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
    onError: refused,
    onSettled: () => {
      sending.current = false
    },
  })

  // Starts a refused change again from the group as it is now.
  const reload = useMutation({
    mutationFn: async (restart: (fresh: Group) => void) => ({ restart, fresh: await queryClient.query({ ...groupQuery(churchId, group.id), staleTime: 0 }) }),
    onSuccess: ({ restart, fresh }) => {
      edit.reset()
      end.reset()

      // Someone else ended it, so there is nothing left to change: the dialog closes and says why.
      if (fresh.endsAt !== null) {
        void queryClient.invalidateQueries({ queryKey: groupsQuery(churchId).queryKey })
        void queryClient.invalidateQueries({ queryKey: ['church', churchId, 'people'] })
        setEditing(null)
        setEnding(null)
        enqueueSnackbar(`${fresh.name} has ended, so it can't be changed.`, { variant: 'info' })

        return
      }

      restart(fresh)
    },
  })

  /** For a refusal because someone changed the group meanwhile: says so and offers to start again from it as it is now. */
  const changedElsewhere = (error: Error | null, restart: (fresh: Group) => void) =>
    isStale(error) ? (
      <Alert
        severity="warning"
        action={
          <Button color="inherit" size="small" loading={reload.isPending} onClick={() => reload.mutate(restart)}>
            Reload
          </Button>
        }
      >
        {reload.error
          ? `It couldn't be reloaded: ${reload.error.message}`
          : `Someone changed this ${word} since you opened it, or people joined or left. Reload to see it as it is now, then try again.`}
      </Alert>
    ) : null

  const endedReason = `This ${word} has ended, so it can't be changed.`

  // Once the group has an end its buttons are gone, so a closing dialog sends focus to the page rather than to them.
  const restoreFocus = group.endsAt === null

  const closed = () => {
    if (!restoreFocus) focusPage()
  }

  const close = (setOpen: (group: Group | null) => void, reset: () => void) => () => {
    reset()
    reload.reset()
    setOpen(null)
  }

  return (
    <>
      {/* The API refuses changes to a group once it has an end, even one still to come, so they are offered only before.
          The dialogs stay mounted, so one left open when someone else ends the group says why its save is refused. */}
      {group.endsAt === null && (
        <>
          <Button variant="outlined" onClick={() => setEditing(group)}>
            Edit
          </Button>
          <Button color="error" onClick={() => setEnding(group)}>
            End {word}
          </Button>
        </>
      )}

      <GroupFormDialog
        open={editing !== null}
        churchId={churchId}
        timeZoneId={timeZoneId}
        groupWord={labels.one}
        group={editing ?? group}
        saving={edit.isPending}
        error={reasonFor(edit.error, `Check the start: it can't be after anyone joined, and a retired type can't be newly given.`, endedReason)}
        notice={changedElsewhere(edit.error, setEditing)}
        onSave={request => editing && send(() => edit.mutate({ snapshot: editing, request }))}
        onClose={close(setEditing, edit.reset)}
        restoreFocus={restoreFocus}
        onClosed={closed}
      />
      <EndGroupDialog
        open={ending !== null}
        timeZoneId={timeZoneId}
        groupWord={labels.one}
        group={ending ?? group}
        saving={end.isPending}
        error={reasonFor(end.error, `Pick a last day on or after its start, and on or after the day anyone last joined or left.`, endedReason)}
        notice={changedElsewhere(end.error, setEnding)}
        onEnd={endsAt => ending && send(() => end.mutate({ snapshot: ending, endsAt }))}
        onClose={close(setEnding, end.reset)}
        restoreFocus={restoreFocus}
        onClosed={closed}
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
