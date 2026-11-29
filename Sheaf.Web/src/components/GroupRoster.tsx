import { useId, useRef, useState, type ReactNode } from 'react'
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
import { addAssignment, assignmentsKey, assignmentsQuery, changeRole, endAssignment, groupQuery, groupsQuery, type AssignmentRole } from '@/services/churchQueries'
import { churchDateOf, formatChurchDate, formatDate, nextDate, startOfChurchDay } from '@/utils/dates'
import { effectiveEnd } from '@/utils/groups'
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
  /** Staff: add and end leaders and change roles, and add anyone, as well as manage members. */
  manageLeaders: boolean
}

/** What a dialog on the roster is doing, and who it is about. */
type RosterAction =
  | { kind: 'add'; person: PersonMatch }
  | { kind: 'end'; assignment: Assignment }
  | { kind: 'role'; assignment: Assignment }

const roleWord = (role: GroupRole) => (role === 'Leader' ? 'leader' : 'member')

const pathOf = (role: GroupRole): AssignmentRole => (role === 'Leader' ? 'leaders' : 'members')

/** The church day before an end instant: the last day of a stint that ends then. */
const lastDayOf = (endsAt: string, timeZoneId: string) => churchDateOf(new Date(Date.parse(endsAt) - 1), timeZoneId)

/**
 * A group's people (#188 UI-GRP-03, 06, 07): its current leaders and members with dates, and everyone who has left. Those
 * who may change the roster (anyone who can see the group, which for Leaders means groups they lead) add people found
 * by name and record when someone left; Staff also add and end leaders and change roles. As the API allows, people are
 * added and roles changed only before the group has an end, and a leave can be recorded until the group's last day.
 */
export default function GroupRoster({ churchId, group, timeZoneId, groupWord, manageLeaders }: GroupRosterProps) {
  const headingId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const leaders = useInfiniteQuery(assignmentsQuery(churchId, group.id, 'leaders'))
  const members = useInfiniteQuery(assignmentsQuery(churchId, group.id, 'members'))
  const leaderState = pagedState(leaders)
  const memberState = pagedState(members)
  const [action, setAction] = useState<RosterAction | null>(null)
  // The control that opened the dialog, to return focus to; the section heading when that row has moved or gone.
  const opener = useRef<HTMLElement | null>(null)
  const word = groupWord.toLowerCase()

  // As the groups list does, 'now' is when this renders, so a date passing shows on the next render.
  const now = new Date().getTime()
  // Adding people and changing roles stop once the group has an end; a leave can be recorded until it has ended, after
  // which everyone is in Past, where nothing is offered.
  const canAdd = group.endsAt === null

  const endOf = (a: Assignment) => effectiveEnd(a.endsAt, group.endsAt)

  const isPast = (a: Assignment) => {
    const end = endOf(a)

    return end !== null && Date.parse(end) <= now
  }

  const all = [...leaderState.items, ...memberState.items]
  const current = (role: GroupRole) => all.filter(a => a.role === role && !isPast(a))
  const past = all.filter(isPast).sort((a, b) => Date.parse(endOf(b) ?? '') - Date.parse(endOf(a) ?? ''))

  const day = (instant: string) => formatChurchDate(instant, timeZoneId)

  const lastDayText = (a: Assignment) => {
    const end = endOf(a)

    return end === null ? '' : `, last day ${formatDate(lastDayOf(end, timeZoneId))}`
  }

  const datesOf = (a: Assignment) => `${Date.parse(a.startsAt) > now ? 'Starts' : 'Since'} ${day(a.startsAt)}${lastDayText(a)}`

  // Everyone under Past has started, so their line reads "Member since …".
  const pastDatesOf = (a: Assignment) => `${a.role === 'Leader' ? 'Leader' : 'Member'} since ${day(a.startsAt)}${lastDayText(a)}`

  const open = (next: RosterAction, element: Element | null) => {
    opener.current = element instanceof HTMLElement ? element : null
    setAction(next)
  }

  // Only a stint with no end yet can end or change role; one already given an end is settled.
  const actionsFor = (a: Assignment) => {
    if (a.endsAt !== null) return null

    const toggle = a.role === 'Leader' ? 'Make member' : 'Make leader'
    const leave = a.role === 'Leader' ? 'Stepped down' : 'Left'

    return (
      <>
        {manageLeaders && canAdd && (
          <Button size="small" onClick={event => open({ kind: 'role', assignment: a }, event.currentTarget)} aria-label={`${toggle}: ${a.personName}`}>
            {toggle}
          </Button>
        )}
        {(a.role === 'Member' || manageLeaders) && (
          <Button size="small" onClick={event => open({ kind: 'end', assignment: a }, event.currentTarget)} aria-label={`${leave}: ${a.personName}`}>
            {leave}
          </Button>
        )}
      </>
    )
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

      {canAdd && (
        <Box sx={{ mb: 2 }}>
          <PersonSearch
            churchId={churchId}
            label={`Add someone to this ${word}`}
            onPick={person => open({ kind: 'add', person }, document.activeElement)}
            // The search finds anyone, but the API lets Leaders add only people already on one of their rosters.
            hint={manageLeaders ? undefined : `You can add people who are already in one of your ${word}s.`}
          />
        </Box>
      )}

      <RosterList title="Leaders" assignments={current('Leader')} loaded={leaderState.loaded} empty="No leaders." datesOf={datesOf} actions={actionsFor} />
      <PagedListFooter state={leaderState} fetchNextPage={() => void leaders.fetchNextPage()} />

      <RosterList title="Members" assignments={current('Member')} loaded={memberState.loaded} empty="No members." datesOf={datesOf} actions={actionsFor} />
      <PagedListFooter state={memberState} fetchNextPage={() => void members.fetchNextPage()} />

      {past.length > 0 && (
        <RosterList title="Past" assignments={past} loaded empty="" datesOf={pastDatesOf} />
      )}

      <RosterDialog
        churchId={churchId}
        group={group}
        timeZoneId={timeZoneId}
        word={word}
        manageLeaders={manageLeaders}
        stints={all}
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
  actions?: (assignment: Assignment) => ReactNode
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
  /** Everyone's time in the group, to explain an add refused because it overlaps. */
  stints: Assignment[]
  action: RosterAction | null
  onClose: () => void
  /** Called once the dialog has finished closing, to put focus back. */
  onClosed: () => void
}

/** Why the API refused a roster change, in words about what to fix or what has changed. */
function reasonFor(error: Error, action: RosterAction, group: Group, word: string, manageLeaders: boolean, stints: Assignment[], timeZoneId: string) {
  if (!(error instanceof ApiError)) return error.message

  // The API refuses an add that overlaps their time in it, and any add once the group has an end.
  if (action.kind === 'add' && error.status === 409) {
    // The refresh after a refusal shows whether the group was ended meanwhile, which comes first.
    if (group.endsAt !== null) return `${action.person.name} can't be added: this ${word} has ended.`

    const theirs = stints.filter(a => a.personId === action.person.id)

    if (theirs.some(a => a.endsAt === null)) return `${action.person.name} is already in this ${word}. To change their role, use the buttons beside their name.`

    // With no open stint, the add overlaps their latest one, which may end today or later.
    const latest = theirs.flatMap(a => (a.endsAt === null ? [] : [a.endsAt])).sort((a, b) => Date.parse(b) - Date.parse(a))[0]

    // Their time in it may be on a page of the list not loaded yet.
    if (latest === undefined) return `${action.person.name}'s time in this ${word} overlaps that day. Pick a later day.`

    const verb = Date.parse(latest) > new Date().getTime() ? 'is' : 'was'

    return `${action.person.name} ${verb} in this ${word} until ${formatDate(lastDayOf(latest, timeZoneId))}. Pick a day after that.`
  }

  if (action.kind === 'add' && error.status === 404 && !manageLeaders) return `You can add only people already in one of your ${word}s. Staff can add anyone.`

  if (action.kind === 'role' && error.status === 409) return `This ${word} has ended, so roles can't change.`

  if (error.status === 404) return `This has changed since it was shown.`

  if (error.status === 400) return action.kind === 'end' ? `Pick a day on or after they joined, and no later than the ${word}'s last day.` : `Pick a day on or after the ${word} started and after they joined.`

  return error.message
}

/** Confirms a roster change with the date it takes effect, then makes it. */
function RosterDialog({ churchId, group, timeZoneId, word, manageLeaders, stints, action, onClose, onClosed }: RosterDialogProps) {
  const queryClient = useQueryClient()
  const { enqueueSnackbar } = useSnackbar()
  // Set on the click itself, so a quick double click makes one change.
  const sending = useRef(false)
  // Everything under the group: its details (a new version), its people, and its meetings' rosters of who was absent.
  const groupKey = ['church', churchId, 'groups', group.id]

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
    onSuccess: async (saved, { next }) => {
      void queryClient.invalidateQueries({ queryKey: groupsQuery(churchId).queryKey })
      void queryClient.invalidateQueries({ queryKey: ['church', churchId, 'people'] })
      // Everything else under the group (its version, meetings' rosters of who was absent) refreshes in the background.
      void queryClient.invalidateQueries({ queryKey: groupKey, predicate: query => !query.queryKey.includes('assignments') })
      // The dialog closes once its people lists show the change, so focus never goes to a row that is about to move.
      await queryClient.invalidateQueries({ queryKey: assignmentsKey(churchId, group.id) })

      const name = saved.personName

      const message =
        next.kind === 'add' ? `${name} added as a ${roleWord(saved.role)}.` : next.kind === 'end' ? `${name}'s last day recorded.` : `${name} is now a ${roleWord(saved.role)}.`

      enqueueSnackbar(message, { variant: 'success' })
      onClose()
    },
    // A refusal can mean the group or the person's time in it changed meanwhile, so it is shown as it is now. A 404 can
    // also mean the group is gone or out of reach; if so, it is cleared and the page says so.
    onError: async error => {
      if (!(error instanceof ApiError) || ![400, 404, 409].includes(error.status)) return

      void queryClient.invalidateQueries({ queryKey: groupKey })

      if (error.status !== 404) return

      try {
        await queryClient.query({ ...groupQuery(churchId, group.id), staleTime: 0 })
      } catch (reason) {
        if (reason instanceof ApiError && reason.status === 404) void queryClient.resetQueries({ queryKey: groupQuery(churchId, group.id).queryKey })
      }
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
      // Focus goes back to what was used if its row is still there, or to the section if not; onClosed decides.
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
          error={save.error && !save.isPending ? reasonFor(save.error, action, group, word, manageLeaders, stints, timeZoneId) : null}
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
  // A leave can be recorded until the group's last day, when it has an end still to come.
  const latest = action.kind === 'end' && group.endsAt !== null ? lastDayOf(group.endsAt, timeZoneId) : undefined
  // Today, or their first possible day if that is later (today is never past a group's last day while it can be changed).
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
            slotProps={{ inputLabel: { shrink: true }, htmlInput: { min: earliest, max: latest } }}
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
