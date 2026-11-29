import { useId, useRef, useState } from 'react'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useSnackbar } from 'notistack'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import Link from '@mui/material/Link'
import List from '@mui/material/List'
import ListItem from '@mui/material/ListItem'
import ListItemText from '@mui/material/ListItemText'
import MenuItem from '@mui/material/MenuItem'
import Paper from '@mui/material/Paper'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import type { components } from '@/api/schema'
import { RetryButton } from '@/components/Feedback'
import PagedListFooter from '@/components/PagedList'
import PersonSearch from '@/components/PersonSearch'
import { ApiError } from '@/services/apiClient'
import { addAssignment, assignmentsQuery, changeRole, endAssignment, groupsQuery, type AssignmentRole } from '@/services/churchQueries'
import { churchDateOf, formatChurchDate, nextDate, startOfChurchDay } from '@/utils/dates'
import { pagedState } from '@/utils/paging'

type Group = components['schemas']['GroupResponse']

type Assignment = components['schemas']['AssignmentResponse']

type PersonMatch = components['schemas']['PersonLookupResponse']

type GroupRole = components['schemas']['GroupRole']

interface GroupRosterProps {
  churchId: string
  group: Group
  timeZoneId: string
  /** The church's word for one group, e.g. "Village". */
  groupWord: string
  /** Staff: add and end leaders and change roles, as well as manage members. */
  manageLeaders: boolean
}

/** What a dialog on the roster is doing, and who it is about. */
type RosterAction =
  | { kind: 'add'; person: PersonMatch }
  | { kind: 'end'; assignment: Assignment }
  | { kind: 'role'; assignment: Assignment }

const roleWord = (role: GroupRole) => (role === 'Leader' ? 'leader' : 'member')

const pathOf = (role: GroupRole): AssignmentRole => (role === 'Leader' ? 'leaders' : 'members')

/**
 * A group's people (#188 UI-GRP-03, 06, 07): its current leaders and members with dates, and everyone who has left. Those
 * who may change the roster (anyone who can see the group, which for Leaders means groups they lead) add people found
 * by name and record when someone left; Staff also add and end leaders and change roles. Nothing changes once the group
 * has an end, which the API refuses.
 */
export default function GroupRoster({ churchId, group, timeZoneId, groupWord, manageLeaders }: GroupRosterProps) {
  const headingId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const leaders = useInfiniteQuery(assignmentsQuery(churchId, group.id, 'leaders'))
  const members = useInfiniteQuery(assignmentsQuery(churchId, group.id, 'members'))
  const leaderState = pagedState(leaders)
  const memberState = pagedState(members)
  const [action, setAction] = useState<RosterAction | null>(null)
  // The button that opened the dialog, to return focus to; the section heading when that row has moved or gone.
  const opener = useRef<HTMLElement | null>(null)
  const word = groupWord.toLowerCase()
  const editable = group.endsAt === null

  // As the groups list does, 'now' is when this renders, so a date passing shows on the next render.
  const now = new Date().getTime()
  const all = [...leaderState.items, ...memberState.items]
  const current = (role: GroupRole) => all.filter(a => a.role === role && (a.endsAt === null || Date.parse(a.endsAt) > now))
  const past = all.filter(a => a.endsAt !== null && Date.parse(a.endsAt) <= now).sort((a, b) => Date.parse(b.endsAt ?? '') - Date.parse(a.endsAt ?? ''))

  const day = (instant: string) => formatChurchDate(instant, timeZoneId)
  // An end is when their time in it stopped, so their last day is the day before that instant.
  const lastDay = (endsAt: string) => day(new Date(Date.parse(endsAt) - 1).toISOString())

  const datesOf = (a: Assignment) => {
    const started = Date.parse(a.startsAt) > now ? `Starts ${day(a.startsAt)}` : `Since ${day(a.startsAt)}`

    return a.endsAt === null ? started : `${started}, last day ${lastDay(a.endsAt)}`
  }

  const open = (next: RosterAction, element: HTMLElement | null) => {
    opener.current = element
    setAction(next)
  }

  const firstError = leaderState.firstPageError ?? memberState.firstPageError

  return (
    <Box component="section" aria-labelledby={headingId} sx={{ mt: 3 }}>
      <Typography ref={heading} id={headingId} tabIndex={-1} variant="h6" component="h2" sx={{ mb: 1, outline: 'none' }}>
        People
      </Typography>

      {firstError && (
        <Alert
          severity="error"
          action={
            <RetryButton
              onClick={() => {
                void leaders.refetch()
                void members.refetch()
              }}
            />
          }
        >
          {firstError}
        </Alert>
      )}

      {editable && (
        <Box sx={{ mb: 2 }}>
          <PersonSearch churchId={churchId} label={`Add someone to this ${word}`} onPick={person => open({ kind: 'add', person }, null)} />
        </Box>
      )}

      <RosterList
        title="Leaders"
        assignments={current('Leader')}
        loaded={leaderState.loaded}
        empty="No leaders."
        datesOf={datesOf}
        actions={a =>
          editable &&
          manageLeaders && (
            <>
              <Button size="small" onClick={event => open({ kind: 'role', assignment: a }, event.currentTarget)} aria-label={`Make ${a.personName} a member`}>
                Make member
              </Button>
              <Button size="small" onClick={event => open({ kind: 'end', assignment: a }, event.currentTarget)} aria-label={`${a.personName} stepped down`}>
                Stepped down
              </Button>
            </>
          )
        }
      />
      <PagedListFooter state={leaderState} fetchNextPage={() => void leaders.fetchNextPage()} />

      <RosterList
        title="Members"
        assignments={current('Member')}
        loaded={memberState.loaded}
        empty="No members."
        datesOf={datesOf}
        actions={a =>
          editable && (
            <>
              {manageLeaders && (
                <Button size="small" onClick={event => open({ kind: 'role', assignment: a }, event.currentTarget)} aria-label={`Make ${a.personName} a leader`}>
                  Make leader
                </Button>
              )}
              <Button size="small" onClick={event => open({ kind: 'end', assignment: a }, event.currentTarget)} aria-label={`${a.personName} left`}>
                Left
              </Button>
            </>
          )
        }
      />
      <PagedListFooter state={memberState} fetchNextPage={() => void members.fetchNextPage()} />

      {past.length > 0 && (
        <RosterList title="Past" assignments={past} loaded empty="" datesOf={a => `${a.role === 'Leader' ? 'Leader' : 'Member'}, ${datesOf(a)}`} />
      )}

      <RosterDialog
        churchId={churchId}
        group={group}
        timeZoneId={timeZoneId}
        word={word}
        manageLeaders={manageLeaders}
        action={action}
        onClose={() => setAction(null)}
        onClosed={() => (opener.current?.isConnected ? opener.current : heading.current)?.focus()}
      />
    </Box>
  )
}

interface RosterListProps {
  title: string
  assignments: Assignment[]
  loaded: boolean
  empty: string
  datesOf: (assignment: Assignment) => string
  actions?: (assignment: Assignment) => React.ReactNode
}

function RosterList({ title, assignments, loaded, empty, datesOf, actions }: RosterListProps) {
  const headingId = useId()

  return (
    <>
      <Typography id={headingId} variant="subtitle1" component="h3" sx={{ mt: 2, mb: 1 }}>
        {title}
      </Typography>
      {loaded && assignments.length === 0 && <Typography color="text.secondary">{empty}</Typography>}
      {assignments.length > 0 && (
        <Paper variant="outlined">
          <List disablePadding aria-labelledby={headingId}>
            {assignments.map((a, index) => (
              <ListItem key={a.id} divider={index < assignments.length - 1} sx={{ flexWrap: 'wrap', gap: 1 }}>
                <ListItemText primary={<Link href={`/people/${a.personId}`}>{a.personName}</Link>} secondary={datesOf(a)} sx={{ flex: '1 1 180px' }} />
                {actions && <Box sx={{ display: 'flex', gap: 1 }}>{actions(a)}</Box>}
              </ListItem>
            ))}
          </List>
        </Paper>
      )}
    </>
  )
}

interface RosterDialogProps {
  churchId: string
  group: Group
  timeZoneId: string
  word: string
  manageLeaders: boolean
  action: RosterAction | null
  onClose: () => void
  /** Called once the dialog has finished closing, to put focus back. */
  onClosed: () => void
}

/** Why the API refused a roster change, in words about what to fix. */
function reasonFor(error: Error, action: RosterAction, word: string) {
  if (!(error instanceof ApiError)) return error.message

  if (action.kind === 'add' && error.status === 409) return `${action.person.name} is already in this ${word}. To change their role, use the buttons beside their name.`

  if (action.kind === 'add' && error.status === 404) return `You can add only people already in one of your ${word}s. Staff can add anyone.`

  if (error.status === 400) return action.kind === 'end' ? `Pick a day on or after they joined.` : `Pick a day on or after the ${word} started and after they joined.`

  return error.message
}

/** Confirms a roster change with the date it takes effect, then makes it. */
function RosterDialog({ churchId, group, timeZoneId, word, manageLeaders, action, onClose, onClosed }: RosterDialogProps) {
  const queryClient = useQueryClient()
  const { enqueueSnackbar } = useSnackbar()
  // Set on the click itself, so a quick double click makes one change.
  const sending = useRef(false)

  const save = useMutation({
    mutationFn: ({ next, date, role }: { next: RosterAction; date: string; role: GroupRole }) => {
      switch (next.kind) {
        case 'add':
          return addAssignment(churchId, group.id, pathOf(role), next.person.id, startOfChurchDay(date, timeZoneId))
        case 'end':
          // Their last day is `date`, so their time in it stops when the next day begins.
          return endAssignment(churchId, group.id, pathOf(next.assignment.role), next.assignment.id, startOfChurchDay(nextDate(date), timeZoneId))
        case 'role':
          return changeRole(churchId, group.id, next.assignment.id, next.assignment.role === 'Leader' ? 'Member' : 'Leader', startOfChurchDay(date, timeZoneId))
      }
    },
    onSuccess: (saved, { next }) => {
      // Every roster change gives the group a new version, so its details, roster and meetings' rosters are refetched.
      void queryClient.invalidateQueries({ queryKey: ['church', churchId, 'groups', group.id] })
      void queryClient.invalidateQueries({ queryKey: groupsQuery(churchId).queryKey })
      void queryClient.invalidateQueries({ queryKey: ['church', churchId, 'people'] })

      const name = saved.personName

      const message =
        next.kind === 'add' ? `${name} added as a ${roleWord(saved.role)}.` : next.kind === 'end' ? `${name}'s last day recorded.` : `${name} is now a ${roleWord(saved.role)}.`

      enqueueSnackbar(message, { variant: 'success' })
      onClose()
    },
    onSettled: () => {
      sending.current = false
    },
  })

  const close = () => {
    save.reset()
    onClose()
  }

  return (
    <Dialog
      open={action !== null}
      onClose={save.isPending ? undefined : close}
      fullWidth
      maxWidth="xs"
      // Focus goes back to the button used if its row is still there, or to the section if not; onClosed decides.
      disableRestoreFocus
      slotProps={{ transition: { onExited: onClosed } }}
    >
      {action && (
        <RosterForm
          key={action.kind === 'add' ? action.person.id : action.assignment.id}
          action={action}
          group={group}
          timeZoneId={timeZoneId}
          word={word}
          manageLeaders={manageLeaders}
          saving={save.isPending}
          error={save.error && !save.isPending ? reasonFor(save.error, action, word) : null}
          onSave={(date, role) => {
            if (sending.current) return

            sending.current = true
            save.mutate({ next: action, date, role })
          }}
          onClose={close}
        />
      )}
    </Dialog>
  )
}

interface RosterFormProps {
  action: RosterAction
  group: Group
  timeZoneId: string
  word: string
  manageLeaders: boolean
  saving: boolean
  error: string | null
  onSave: (date: string, role: GroupRole) => void
  onClose: () => void
}

function RosterForm({ action, group, timeZoneId, word, manageLeaders, saving, error, onSave, onClose }: RosterFormProps) {
  const today = churchDateOf(new Date(), timeZoneId)
  const groupStart = churchDateOf(group.startsAt, timeZoneId)
  const assignmentStart = action.kind === 'add' ? groupStart : churchDateOf(action.assignment.startsAt, timeZoneId)
  const earliest = assignmentStart > groupStart ? assignmentStart : groupStart
  const [date, setDate] = useState(today < earliest ? earliest : today)
  const [role, setRole] = useState<GroupRole>('Member')

  const title =
    action.kind === 'add'
      ? `Add ${action.person.name}`
      : action.kind === 'end'
        ? action.assignment.role === 'Leader'
          ? `${action.assignment.personName} stepped down`
          : `${action.assignment.personName} left`
        : `Make ${action.assignment.personName} a ${action.assignment.role === 'Leader' ? 'member' : 'leader'}`

  const dateLabel = action.kind === 'end' ? 'Last day' : action.kind === 'add' ? 'Joined' : 'From'

  return (
    <form
      onSubmit={event => {
        event.preventDefault()

        if (date) onSave(date, action.kind === 'add' && manageLeaders ? role : 'Member')
      }}
    >
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {action.kind === 'add' && manageLeaders && (
            <TextField select label="As" value={role} onChange={event => setRole(event.target.value === 'Leader' ? 'Leader' : 'Member')} disabled={saving}>
              <MenuItem value="Member">Member</MenuItem>
              <MenuItem value="Leader">Leader</MenuItem>
            </TextField>
          )}
          <TextField
            label={dateLabel}
            type="date"
            value={date}
            onChange={event => setDate(event.target.value)}
            required
            disabled={saving}
            helperText={action.kind === 'end' ? `Their time in the ${word} ends when this day does.` : undefined}
            slotProps={{ inputLabel: { shrink: true }, htmlInput: { min: earliest } }}
          />
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" variant="contained" loading={saving} disabled={!date}>
          {action.kind === 'add' ? 'Add' : 'Save'}
        </Button>
      </DialogActions>
    </form>
  )
}
