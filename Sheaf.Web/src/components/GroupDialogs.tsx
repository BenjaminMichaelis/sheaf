import { useState, type ReactNode } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import MenuItem from '@mui/material/MenuItem'
import TextField from '@mui/material/TextField'
import type { components } from '@/api/schema'
import { FormDialog, FormDialogBody, useFormDialogSaving } from '@/components/FormDialog'
import { groupTypesQuery } from '@/services/churchQueries'
import { churchDateOf, nextDate, startOfChurchDay } from '@/utils/dates'
import { pagedState } from '@/utils/paging'

type Group = components['schemas']['GroupResponse']

type GroupRequest = components['schemas']['GroupRequest']

/** The longest group name the API accepts. */
const MAX_NAME = 200

interface GroupFormDialogProps {
  open: boolean
  churchId: string
  timeZoneId: string
  /** The church's word for one group, e.g. "Village". */
  groupWord: string
  /** The group being edited, or undefined to create one. */
  group?: Group
  saving: boolean
  /** Why the API refused the last save. */
  error: string | null
  /** Shown above the error, for example when someone else changed the group meanwhile. */
  notice?: ReactNode
  onSave: (request: GroupRequest) => void
  onClose: () => void
  /** Whether closing returns focus to the button that opened it; false once that button is gone. */
  restoreFocus?: boolean
  /** Called once the dialog has finished closing. */
  onClosed?: () => void
}

/**
 * Creating or editing a group (#188 UI-GRP-01, 02): its name, the church date it starts, and optionally its type.
 * Only active types are offered, plus the group's own type if it has since been retired, which a group keeps.
 */
export function GroupFormDialog({ open, churchId, timeZoneId, groupWord, group, saving, error, notice, onSave, onClose, restoreFocus, onClosed }: GroupFormDialogProps) {
  return (
    <FormDialog open={open} saving={saving} onClose={onClose} restoreFocus={restoreFocus} onClosed={onClosed}>
      {/* Each opening starts from the group as it is now. */}
      <GroupForm
        key={group?.version ?? 'new'}
        churchId={churchId}
        timeZoneId={timeZoneId}
        groupWord={groupWord}
        group={group}
        error={error}
        notice={notice}
        onSave={onSave}
      />
    </FormDialog>
  )
}

function GroupForm({ churchId, timeZoneId, groupWord, group, error, notice, onSave }: Omit<GroupFormDialogProps, 'open' | 'saving' | 'onClose' | 'restoreFocus' | 'onClosed'>) {
  const saving = useFormDialogSaving()
  const typesState = pagedState(useInfiniteQuery(groupTypesQuery(churchId)))
  const types = typesState.items
  const startDay = group ? churchDateOf(group.startsAt, timeZoneId) : churchDateOf(new Date(), timeZoneId)
  const [name, setName] = useState(group?.name ?? '')
  const [startDate, setStartDate] = useState(startDay)
  const [typeId, setTypeId] = useState(group?.groupTypeId ?? '')
  const trimmed = name.trim()
  const word = groupWord.toLowerCase()
  const active = types.filter(type => !type.isRetired || type.id === group?.groupTypeId)
  // The group's own type is offered from its name even when the types haven't loaded or it isn't on the first page.
  const own = group?.groupTypeId && group.groupTypeName !== null && !types.some(type => type.id === group.groupTypeId) ? [{ id: group.groupTypeId, name: group.groupTypeName, isRetired: false }] : []
  const offered = [...own, ...active]

  return (
    <FormDialogBody
      title={group ? `Edit ${group.name}` : `New ${word}`}
      submitLabel={group ? 'Save' : `Create ${word}`}
      canSubmit={trimmed !== '' && startDate !== ''}
      notice={notice}
      error={error}
      onSubmit={() =>
        onSave({
          name: trimmed,
          // An unchanged start keeps its exact instant, which need not be the start of that day.
          startsAt: group && startDate === startDay ? group.startsAt : startOfChurchDay(startDate, timeZoneId),
          groupTypeId: typeId || null,
        })
      }
    >
      <TextField
        label="Name"
        value={name}
        onChange={event => setName(event.target.value)}
        required
        autoFocus
        disabled={saving}
        slotProps={{ htmlInput: { maxLength: MAX_NAME } }}
      />
      <TextField
        label="Starts"
        type="date"
        value={startDate}
        onChange={event => setStartDate(event.target.value)}
        required
        disabled={saving}
        helperText={group ? `It can't start after anyone joined.` : undefined}
        slotProps={{ inputLabel: { shrink: true } }}
      />
      <TextField select label="Type" value={offered.some(type => type.id === typeId) ? typeId : ''}
        onChange={event => setTypeId(event.target.value)}
        disabled={saving}
        // Saving still keeps the type it has, so a failed load only means it can't be changed now.
        helperText={typesState.firstPageError ? `Types couldn't be loaded: ${typesState.firstPageError}` : undefined}
      >
        <MenuItem value="">No type</MenuItem>
        {offered.map(type => (
          <MenuItem key={type.id} value={type.id}>
            {type.isRetired ? `${type.name} (retired)` : type.name}
          </MenuItem>
        ))}
      </TextField>
    </FormDialogBody>
  )
}

interface EndGroupDialogProps {
  open: boolean
  timeZoneId: string
  groupWord: string
  group: Group
  saving: boolean
  error: string | null
  notice?: ReactNode
  /** The instant the group ends: the start of the church day after its last day. */
  onEnd: (endsAt: string) => void
  onClose: () => void
  /** Whether closing returns focus to the button that opened it; false once that button is gone. */
  restoreFocus?: boolean
  /** Called once the dialog has finished closing. */
  onClosed?: () => void
}

/**
 * Ending a group (#188 UI-GRP-04) on a last day the user picks, with a confirmation that its history is kept. The
 * group ends when that day does, as the rest of the app reads a group's end.
 */
export function EndGroupDialog({ open, timeZoneId, groupWord, group, saving, error, notice, onEnd, onClose, restoreFocus, onClosed }: EndGroupDialogProps) {
  return (
    <FormDialog
      open={open}
      saving={saving}
      description="Its meetings, members and leaders stay as history. Once it has ended, its leaders can no longer take attendance for it."
      onClose={onClose}
      restoreFocus={restoreFocus}
      onClosed={onClosed}
    >
      <EndGroupForm key={group.version} timeZoneId={timeZoneId} groupWord={groupWord} group={group} error={error} notice={notice} onEnd={onEnd} />
    </FormDialog>
  )
}

function EndGroupForm({ timeZoneId, groupWord, group, error, notice, onEnd }: Omit<EndGroupDialogProps, 'open' | 'saving' | 'onClose' | 'restoreFocus' | 'onClosed'>) {
  const saving = useFormDialogSaving()
  const firstDay = churchDateOf(group.startsAt, timeZoneId)
  const today = churchDateOf(new Date(), timeZoneId)
  const [lastDay, setLastDay] = useState(today < firstDay ? firstDay : today)

  return (
    <FormDialogBody
      title={`End ${group.name}?`}
      submitLabel={`End ${groupWord.toLowerCase()}`}
      submitColor="error"
      canSubmit={lastDay !== ''}
      notice={notice}
      error={error}
      onSubmit={() => onEnd(startOfChurchDay(nextDate(lastDay), timeZoneId))}
    >
      <TextField
        label="Last day"
        type="date"
        value={lastDay}
        onChange={event => setLastDay(event.target.value)}
        required
        disabled={saving}
        helperText="No one can have joined or left after this day."
        slotProps={{ inputLabel: { shrink: true }, htmlInput: { min: firstDay } }}
      />
    </FormDialogBody>
  )
}
