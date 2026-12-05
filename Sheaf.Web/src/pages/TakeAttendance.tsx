import { useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSnackbar } from 'notistack'
import Alert from '@mui/material/Alert'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import Container from '@mui/material/Container'
import type { components } from '@/api/schema'
import AttendeesConfirmDialog from '@/components/attendance/AttendeesConfirmDialog'
import AttendeesEditor from '@/components/attendance/AttendeesEditor'
import { DescriptionField, SaveBar } from '@/components/attendance/MeetingFields'
import { useAttendees, type NewPerson } from '@/components/attendance/useAttendees'
import { confirmationReasons } from '@/services/apiClient'
import { Loading, RetryButton } from '@/components/Feedback'
import { useChurch } from '@/contexts/ChurchContext'
import { useSingleMutate } from '@/hooks/useSingleMutate'
import { groupQuery, meetingsKey, recordMeeting, rosterQuery } from '@/services/churchQueries'
import { churchDateOf } from '@/utils/dates'

type Group = components['schemas']['GroupResponse']

/** Records a meeting of one group: who came from the roster, anyone else found or added, and an optional description. */
export default function TakeAttendance() {
  const { groupId = '' } = useParams()
  const { church, timeZoneId, settingsError, reloadSettings } = useChurch()

  if (church === null) return null

  if (settingsError !== null) {
    return (
      <Alert severity="error" action={<RetryButton onClick={reloadSettings} />}>
        Attendance needs the church's time zone, which could not be loaded: {settingsError}
      </Alert>
    )
  }

  // Meeting dates are church dates, so nothing is shown until the church's zone is known.
  if (timeZoneId === null) return <Loading />

  return <GroupAttendance churchId={church.churchId} groupId={groupId} timeZoneId={timeZoneId} />
}

function GroupAttendance({ churchId, groupId, timeZoneId }: { churchId: string; groupId: string; timeZoneId: string }) {
  const { labels, can } = useChurch()
  const group = useQuery(groupQuery(churchId, groupId))

  // A failed background refresh keeps the form; only a group that never loaded shows the error.
  if (group.data === undefined) {
    return group.isError ? (
      <Alert severity="error" action={<RetryButton onClick={() => void group.refetch()} />}>
        {group.error.message}
      </Alert>
    ) : (
      <Loading />
    )
  }

  // Leaders lose a group once it ends (the API refuses their saves), so they are told now rather than after filling in the form.
  if (group.data.endsAt !== null && new Date(group.data.endsAt) <= new Date() && !can('recordEndedGroups')) {
    return <Alert severity="info">This {labels.one.toLowerCase()} has ended, so only Staff can record its meetings.</Alert>
  }

  return <MeetingForm churchId={churchId} group={group.data} timeZoneId={timeZoneId} />
}

function MeetingForm({ churchId, group, timeZoneId }: { churchId: string; group: Group; timeZoneId: string }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { enqueueSnackbar } = useSnackbar()
  const { labels } = useChurch()

  // A meeting can be recorded for any date from the group's start up to today, or its last day if it has ended. The
  // end instant is when the group stopped (as the API treats it), so its last day is the day before that instant.
  const today = churchDateOf(new Date(), timeZoneId)
  const firstDay = churchDateOf(group.startsAt, timeZoneId)
  const endDay = group.endsAt === null ? today : churchDateOf(new Date(Date.parse(group.endsAt) - 1), timeZoneId)
  const lastDay = endDay < today ? endDay : today
  const groupWord = labels.one.toLowerCase()

  const [occurredOn, setOccurredOn] = useState(lastDay)
  const [description, setDescription] = useState('')
  const saveButton = useRef<HTMLButtonElement>(null)

  const dateIsValid = occurredOn >= firstDay && occurredOn <= lastDay
  const roster = useQuery({ ...rosterQuery(churchId, group.id, occurredOn), enabled: dateIsValid })
  const attendees = useAttendees(roster.data ?? [])
  // Until the date's roster has loaded, ticks made on it are not counted, so saving waits for it.
  const rosterReady = !roster.isPending && !roster.isError

  const save = useMutation({
    mutationFn: ({ confirm, people }: { confirm: boolean; people: NewPerson[] }) =>
      recordMeeting(churchId, group.id, {
        occurredOn,
        personIds: attendees.personIds,
        newPeople: people.map(person => person.request),
        confirm,
        description: description.trim() || null,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: meetingsKey(churchId, group.id) })
      enqueueSnackbar('Attendance saved.', { variant: 'success' })
      navigate(`/groups/${group.id}`)
    },
    onError: (error, { people }) => attendees.handleSaveError(error, people),
  })

  // Recording a meeting twice is the worst duplicate, since a confirmed save skips the same-day check.
  const send = useSingleMutate(save)

  // A request to confirm is answered in the dialog, never shown as an error, even once its warnings are resolved.
  const saveError = save.error !== null && !save.isPending && confirmationReasons(save.error) === null ? save.error.message : null

  return (
    <Container maxWidth="sm" disableGutters>
      <Typography variant="h4" component="h1">
        Attendance
      </Typography>
      <Typography color="text.secondary" gutterBottom>
        {group.name} · {labels.one}
      </Typography>

      <Stack spacing={3} sx={{ mt: 2 }}>
        <TextField
          label="Meeting date"
          type="date"
          value={occurredOn}
          onChange={event => setOccurredOn(event.target.value)}
          required
          error={!dateIsValid}
          helperText={
            dateIsValid
              ? undefined
              : `Choose a date from when the ${groupWord} started up to ${group.endsAt === null ? 'today' : 'its last day'}.`
          }
          slotProps={{ htmlInput: { min: firstDay, max: lastDay }, inputLabel: { shrink: true } }}
        />

        <AttendeesEditor
          churchId={churchId}
          attendees={attendees}
          listed={roster.data ?? []}
          heading="Roster"
          status={
            <>
              {roster.isError && (
                <Alert severity="error" action={<RetryButton onClick={() => void roster.refetch()} />}>
                  {roster.error.message}
                </Alert>
              )}
              {dateIsValid && roster.isPending && <Loading />}
              {roster.data?.length === 0 && <Typography color="text.secondary">Nobody was on the roster that day.</Typography>}
            </>
          }
        />

        <DescriptionField value={description} onChange={setDescription} />

        {saveError && <Alert severity="error">{saveError}</Alert>}

        <SaveBar
          ref={saveButton}
          label="Save attendance"
          count={attendees.count}
          saving={save.isPending}
          disabled={!dateIsValid || !rosterReady || attendees.count === 0}
          onSave={() => send({ confirm: false, people: attendees.newPeople })}
        />
      </Stack>

      <AttendeesConfirmDialog
        attendees={attendees}
        saving={save.isPending}
        onClosed={() => saveButton.current?.focus()}
        onSaveAnyway={() => send({ confirm: true, people: attendees.newPeople })}
      />
    </Container>
  )
}
