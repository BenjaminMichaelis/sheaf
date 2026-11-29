import { useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useSnackbar } from 'notistack'
import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import Link from '@mui/material/Link'
import List from '@mui/material/List'
import ListItem from '@mui/material/ListItem'
import ListItemText from '@mui/material/ListItemText'
import Paper from '@mui/material/Paper'
import Typography from '@mui/material/Typography'
import Container from '@mui/material/Container'
import { RetryButton } from '@/components/Feedback'
import { GroupFormDialog } from '@/components/GroupDialogs'
import PagedListFooter from '@/components/PagedList'
import { pagedState } from '@/utils/paging'
import type { components } from '@/api/schema'
import { useChurch } from '@/contexts/ChurchContext'
import { createGroup, groupsQuery, groupTypesQuery } from '@/services/churchQueries'
import { formatChurchDate } from '@/utils/dates'
import { offersAttendance, phaseOf, type Phase } from '@/utils/groups'

type Group = components['schemas']['GroupListItemResponse']

/** Groups the user can reach: Staff see every group including ended ones, Leaders see the groups they lead. */
export default function Groups() {
  const { church } = useChurch()

  // The route only renders this with a church selected.
  return church ? <ChurchGroups churchId={church.churchId} /> : null
}

function ChurchGroups({ churchId }: { churchId: string }) {
  const { labels, timeZoneId, settingsError, reloadSettings, can } = useChurch()

  const result = useInfiniteQuery(groupsQuery(churchId))
  const state = pagedState(result)
  const groups = state.items

  const now = new Date()
  const byPhase = (phase: Phase) => groups.filter(group => phaseOf(group, now) === phase)
  const current = byPhase('current')
  const upcoming = byPhase('upcoming')
  const ended = byPhase('ended')

  return (
    <Container maxWidth="sm" disableGutters>
      <Typography variant="h4" component="h1" gutterBottom>
        {labels.many}
      </Typography>

      {can('manageGroups') && timeZoneId !== null && <NewGroup churchId={churchId} timeZoneId={timeZoneId} />}

      {settingsError && (
        <Alert severity="warning" action={<RetryButton onClick={reloadSettings} />} sx={{ mb: 2 }}>
          Dates are hidden because the church settings could not be loaded: {settingsError}
        </Alert>
      )}

      {state.firstPageError && (
        <Alert severity="error" action={<RetryButton onClick={() => void result.refetch()} />} sx={{ mb: 2 }}>
          {state.firstPageError}
        </Alert>
      )}

      {state.loaded && groups.length === 0 && (
        <Typography color="text.secondary">No {labels.many} to show yet.</Typography>
      )}

      {current.length > 0 && (
        <GroupList groups={current} phase="current" canRecord={offersAttendance('current', can)} label={`Current ${labels.many}`} timeZoneId={timeZoneId} />
      )}

      {upcoming.length > 0 && (
        <GroupSection id="upcoming-groups-heading" title="Upcoming">
          <GroupList groups={upcoming} phase="upcoming" labelledBy="upcoming-groups-heading" timeZoneId={timeZoneId} />
        </GroupSection>
      )}

      {ended.length > 0 && (
        <GroupSection id="ended-groups-heading" title="Ended">
          <GroupList groups={ended} phase="ended" canRecord={offersAttendance('ended', can)} labelledBy="ended-groups-heading" timeZoneId={timeZoneId} />
        </GroupSection>
      )}

      <PagedListFooter state={state} fetchNextPage={() => void result.fetchNextPage()} />
    </Container>
  )
}


/** Creating a group (#188 UI-GRP-01), for Staff; the new group's page opens once it is saved. */
function NewGroup({ churchId, timeZoneId }: { churchId: string; timeZoneId: string }) {
  const { labels } = useChurch()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { enqueueSnackbar } = useSnackbar()
  const [open, setOpen] = useState(false)
  // Set on the click itself, so a quick double click can't create the group twice before the save reports it is pending.
  const creating = useRef(false)

  const create = useMutation({
    mutationFn: (request: components['schemas']['GroupRequest']) => createGroup(churchId, request),
    onSuccess: created => {
      void queryClient.invalidateQueries({ queryKey: groupsQuery(churchId).queryKey })
      enqueueSnackbar(`${created.name} created.`, { variant: 'success' })
      navigate(`/groups/${created.id}`)
    },
    onSettled: () => {
      creating.current = false
    },
  })

  return (
    <>
      <Button variant="contained" onClick={() => setOpen(true)} sx={{ mb: 2 }}>
        New {labels.one.toLowerCase()}
      </Button>
      <GroupFormDialog
        open={open}
        churchId={churchId}
        timeZoneId={timeZoneId}
        groupWord={labels.one}
        saving={create.isPending}
        error={create.error?.message ?? null}
        onSave={request => {
          if (creating.current) return

          creating.current = true
          create.mutate(request)
        }}
        onClose={() => {
          create.reset()
          setOpen(false)
        }}
      />
    </>
  )
}

function GroupSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <>
      <Typography id={id} variant="h6" component="h2" sx={{ mt: 3, mb: 1 }}>
        {title}
      </Typography>
      {children}
    </>
  )
}

interface GroupListProps {
  groups: Group[]
  phase: Phase
  /** Whether the user may record attendance for these groups: Leaders lose that once a group ends, Staff never do. */
  canRecord?: boolean
  /** Dates are left out until the church's time zone is known. */
  timeZoneId: string | null
  /** Accessible name for the list when no visible heading names it. */
  label?: string
  /** Id of the visible heading that names the list. */
  labelledBy?: string
}

/** "Led by Amy", "Led by Amy and Ben" or "Led by Amy, Ben and Cy". */
function ledBy(group: Group) {
  const names = group.leaders.map(leader => leader.name)
  const last = names.pop()

  if (last === undefined) return undefined

  return `Led by ${names.length === 0 ? last : `${names.join(', ')} and ${last}`}`
}

function GroupList({ groups, phase, canRecord = false, timeZoneId, label, labelledBy }: GroupListProps) {
  const { church } = useChurch()
  // Each group's type by name (UI-GRP-05); any member may read the church's types.
  const types = pagedState(useInfiniteQuery({ ...groupTypesQuery(church?.churchId ?? ''), enabled: church !== null })).items
  const typeOf = (group: Group) => types.find(type => type.id === group.groupTypeId)?.name

  const dates = (group: Group) => {
    if (timeZoneId === null) return undefined
    const date = (instant: string) => formatChurchDate(instant, timeZoneId)

    if (phase === 'upcoming') return `Starts ${date(group.startsAt)}`

    return phase === 'ended' && group.endsAt !== null
      ? `${date(group.startsAt)} – ${date(group.endsAt)}`
      : `Since ${date(group.startsAt)}`
  }

  return (
    <Paper variant="outlined">
      <List disablePadding aria-label={label} aria-labelledby={labelledBy}>
        {groups.map((group, index) => (
          <ListItem key={group.id} divider={index < groups.length - 1}>
            <ListItemText
              primary={
                <Link href={`/groups/${group.id}`}>
                  {group.name}
                </Link>
              }
              secondary={[dates(group), typeOf(group), ledBy(group)].filter(Boolean).join(' · ') || undefined}
            />
            {phase === 'ended' && <Chip label="Ended" size="small" />}
            {canRecord && (
              <Button
                href={`/groups/${group.id}/attendance`}
                size="small"
                sx={{ ml: 1, flexShrink: 0 }}
                aria-label={`Take attendance for ${group.name}`}
              >
                Take attendance
              </Button>
            )}
          </ListItem>
        ))}
      </List>
    </Paper>
  )
}
