import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSnackbar } from 'notistack'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import Container from '@mui/material/Container'
import List from '@mui/material/List'
import ListItem from '@mui/material/ListItem'
import ListItemText from '@mui/material/ListItemText'
import Paper from '@mui/material/Paper'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import type { components } from '@/api/schema'
import { Loading, RetryButton } from '@/components/Feedback'
import PagedListFooter from '@/components/PagedList'
import { useChurch } from '@/contexts/ChurchContext'
import { churchSettingsQuery, createGroupType, groupTypesQuery, updateChurchSettings, updateGroupType } from '@/services/churchQueries'
import { pagedState } from '@/utils/paging'

type ChurchSettingsResponse = components['schemas']['ChurchSettingsResponse']

type GroupType = components['schemas']['GroupTypeResponse']

/** The longest group type name the API accepts. */
const MAX_TYPE_NAME = 200

/** The longest label the API accepts. */
const MAX_LABEL = 50

/**
 * Church-wide settings (#188): the church's words for a group, which only Admins change (UI-CFG-01, as decided), and
 * its group types, which Staff manage (UI-GT-01). Each part is offered only to those the API lets change it.
 */
export default function ChurchSettings() {
  const { church, can } = useChurch()

  // The route only renders this with a church selected.
  if (!church) return null

  const manageTypes = can('manageGroups')
  const manageLabels = can('manageChurch')

  return (
    <Container maxWidth="sm" disableGutters>
      <Typography variant="h4" component="h1" gutterBottom>
        Church settings
      </Typography>
      {!manageTypes && !manageLabels && <Typography color="text.secondary">Only Staff can change church settings.</Typography>}
      {manageLabels && <GroupLabelsSection churchId={church.churchId} />}
      {manageTypes && <GroupTypesSection churchId={church.churchId} />}
    </Container>
  )
}

function GroupLabelsSection({ churchId }: { churchId: string }) {
  const headingId = useId()
  // Focus comes back here after a save, since the button used is disabled while it saves.
  const heading = useRef<HTMLHeadingElement>(null)
  const settings = useQuery(churchSettingsQuery(churchId))

  return (
    <Box component="section" aria-labelledby={headingId} sx={{ mb: 4 }}>
      <Typography ref={heading} id={headingId} tabIndex={-1} variant="h6" component="h2" sx={{ mt: 2, mb: 1, outline: 'none' }}>
        Words for groups
      </Typography>
      {settings.data === undefined ? (
        settings.isError ? (
          <Alert severity="error" action={<RetryButton onClick={() => void settings.refetch()} />}>
            {settings.error.message}
          </Alert>
        ) : (
          <Loading />
        )
      ) : (
        <GroupLabelsForm churchId={churchId} settings={settings.data} heading={heading} />
      )}
    </Box>
  )
}

interface GroupLabelsFormProps {
  churchId: string
  /** The latest saved settings; the fields start from them but a later refresh never replaces what is being typed. */
  settings: ChurchSettingsResponse
  heading: RefObject<HTMLHeadingElement | null>
}

function GroupLabelsForm({ churchId, settings, heading }: GroupLabelsFormProps) {
  const queryClient = useQueryClient()
  const { enqueueSnackbar } = useSnackbar()
  const [one, setOne] = useState(settings.groupLabel)
  const [many, setMany] = useState(settings.groupLabelPlural)

  const save = useMutation({
    // Blank means the default word, as the API treats it. The time zone is sent back unchanged: the API replaces the
    // whole set of settings.
    mutationFn: ({ defaults }: { defaults: boolean }) =>
      updateChurchSettings(churchId, {
        timeZoneId: settings.timeZoneId,
        groupLabel: defaults ? null : one.trim() || null,
        groupLabelPlural: defaults ? null : many.trim() || null,
      }),
    onSuccess: updated => {
      // The whole app reads the labels from this query, so every page uses the new words at once.
      queryClient.setQueryData(churchSettingsQuery(churchId).queryKey, updated)
      setOne(updated.groupLabel)
      setMany(updated.groupLabelPlural)
      enqueueSnackbar('Words for groups saved.', { variant: 'success' })
    },
    // The buttons are disabled while saving, so focus goes to the section either way; a refusal's alert is announced.
    onSettled: () => heading.current?.focus(),
  })

  const changed = one.trim() !== settings.groupLabel || many.trim() !== settings.groupLabelPlural
  const saving = (defaults: boolean) => save.isPending && save.variables.defaults === defaults

  return (
    <Stack
      spacing={2}
      component="form"
      onSubmit={event => {
        event.preventDefault()
        save.mutate({ defaults: false })
      }}
    >
      <Typography color="text.secondary">What the church calls one group and several, used everywhere in place of "Group" and "Groups".</Typography>
      <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
        <TextField
          label="One group"
          value={one}
          onChange={event => setOne(event.target.value)}
          // Locked while saving, since the saved words replace the fields once it is done.
          disabled={save.isPending}
          helperText="For example, Village"
          slotProps={{ htmlInput: { maxLength: MAX_LABEL } }}
          sx={{ flex: '1 1 200px' }}
        />
        <TextField
          label="Several groups"
          value={many}
          onChange={event => setMany(event.target.value)}
          disabled={save.isPending}
          helperText="For example, Villages"
          slotProps={{ htmlInput: { maxLength: MAX_LABEL } }}
          sx={{ flex: '1 1 200px' }}
        />
      </Box>
      {save.error && !save.isPending && <Alert severity="error">{save.error.message}</Alert>}
      <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
        <Button type="submit" variant="contained" loading={saving(false)} disabled={!changed || save.isPending}>
          Save words
        </Button>
        <Button onClick={() => save.mutate({ defaults: true })} loading={saving(true)} disabled={save.isPending}>
          Use Group and Groups
        </Button>
      </Box>
    </Stack>
  )
}

/** A change to one group type: a new name, or retiring it or bringing it back (which keeps its name). */
interface TypeChange {
  type: GroupType
  name: string
  isRetired?: boolean
}

/** The control to focus once a change to a type is done, since the one used is disabled or gone meanwhile. */
interface FocusTarget {
  typeId: string
  control: 'rename' | 'toggle'
}

function GroupTypesSection({ churchId }: { churchId: string }) {
  const headingId = useId()
  const { labels } = useChurch()
  const queryClient = useQueryClient()
  const { enqueueSnackbar } = useSnackbar()
  const result = useInfiniteQuery(groupTypesQuery(churchId))
  const state = pagedState(result)
  const [name, setName] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  // Where focus should return, and a count of requests that makes the effect below run for each one, whether or not a
  // render ever showed the change as pending.
  const focusTarget = useRef<FocusTarget | null>(null)
  const [focusRequests, setFocusRequests] = useState(0)
  const nameField = useRef<HTMLInputElement>(null)
  // Where focus goes when the button it should return to is gone, for example a type that moved to an unloaded page.
  const heading = useRef<HTMLHeadingElement>(null)
  const controls = useRef(new Map<string, HTMLButtonElement>())
  // Set on the click itself, so a quick double click can't add the type twice before the mutation reports it is pending.
  const adding = useRef(false)

  // Refetches the list, so a renamed type moves to where it sorts. The buttons stay disabled until it is done.
  const refresh = () => queryClient.invalidateQueries({ queryKey: groupTypesQuery(churchId).queryKey })

  const add = useMutation({
    mutationFn: (typeName: string) => createGroupType(churchId, { name: typeName }),
    onSuccess: async created => {
      // Shown at once, at the end of the list, so it is there even if the refetch that sorts it fails.
      queryClient.setQueryData(groupTypesQuery(churchId).queryKey, data =>
        data && { ...data, pages: data.pages.map((page, index) => (index === data.pages.length - 1 ? { ...page, items: [...page.items, created] } : page)) },
      )
      await refresh()
      setName('')
      enqueueSnackbar(`${created.name} added.`, { variant: 'success' })
    },
    onSettled: () => {
      adding.current = false
      // Add is disabled while it saves, so focus goes back to the name, ready for the next type or a correction.
      nameField.current?.focus()
    },
  })

  const change = useMutation({
    // Left out, isRetired keeps the type as it is, so a rename never brings a retired type back.
    mutationFn: ({ type, name: newName, isRetired }: TypeChange) => updateGroupType(churchId, type.id, { name: newName, isRetired }),
    onSuccess: async (updated, { type, isRetired }) => {
      // The saved type goes into the list straight away, so even if the refetch fails nothing acts on its old name.
      queryClient.setQueryData(groupTypesQuery(churchId).queryKey, data =>
        data && { ...data, pages: data.pages.map(page => ({ ...page, items: page.items.map(item => (item.id === updated.id ? updated : item)) })) },
      )

      // Groups carry their type's name, so after a rename the groups list and each group show it the next time they're
      // seen. Those are the keys ['church', id, 'groups', 'list' or groupId]; a group's people and meetings under them
      // don't hold the name.
      if (isRetired === undefined) {
        void queryClient.invalidateQueries({ queryKey: ['church', churchId, 'groups'], predicate: query => query.queryKey.length === 4 })
      }

      await refresh()

      if (isRetired === undefined) {
        setEditing(current => (current === type.id ? null : current))
        enqueueSnackbar(`${type.name} renamed to ${updated.name}.`, { variant: 'success' })
      } else {
        enqueueSnackbar(isRetired ? `${type.name} retired.` : `${type.name} brought back.`, { variant: 'success' })
      }
    },
    onSettled: (_, error, { type, isRetired }) => {
      // A failed rename stays open with its reason; anything else goes back to the button that was used.
      if (error && isRetired === undefined) return

      focusTarget.current = { typeId: type.id, control: isRetired === undefined ? 'rename' : 'toggle' }
      setFocusRequests(count => count + 1)
    },
  })

  // Once the change is done, focus goes back to the button used, or to the section heading if that button is gone.
  // It is tried once, so a button that only appears later never takes focus by surprise.
  useEffect(() => {
    const target = focusTarget.current

    if (target === null || change.isPending) return

    focusTarget.current = null
    ;(controls.current.get(`${target.typeId}:${target.control}`) ?? heading.current)?.focus()
  }, [focusRequests, change.isPending])

  const submitAdd = () => {
    const trimmed = name.trim()

    if (!trimmed || adding.current) return

    adding.current = true
    change.reset()
    add.mutate(trimmed)
  }

  const startChange = (next: TypeChange) => {
    add.reset()
    change.mutate(next)
  }

  /** The change in progress or last failed for `type`, if any. */
  const changeFor = (type: GroupType) => (change.variables?.type.id === type.id ? change : null)

  return (
    <Box component="section" aria-labelledby={headingId}>
      <Typography ref={heading} id={headingId} tabIndex={-1} variant="h6" component="h2" sx={{ mt: 2, mb: 1, outline: 'none' }}>
        {labels.one} types
      </Typography>
      <Typography color="text.secondary" sx={{ mb: 2 }}>
        A retired type stays on the {labels.many.toLowerCase()} that have it but can't be given to another.
      </Typography>

      <Box
        component="form"
        onSubmit={event => {
          event.preventDefault()
          submitAdd()
        }}
        sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', mb: 2 }}
      >
        <TextField
          label={`New ${labels.one.toLowerCase()} type`}
          value={name}
          onChange={event => setName(event.target.value)}
          inputRef={nameField}
          size="small"
          error={add.isError}
          // Always present, so a reason appearing in it is a change that screen readers announce (after Enter focus
          // never leaves the field); blank while saving, so the same reason again is a change too.
          helperText={add.isError ? add.error.message : ' '}
          slotProps={{ htmlInput: { maxLength: MAX_TYPE_NAME }, formHelperText: { role: 'alert' } }}
          sx={{ flex: 1 }}
        />
        <Button type="submit" variant="contained" loading={add.isPending} disabled={!name.trim()}>
          Add
        </Button>
      </Box>

      {state.firstPageError && (
        <Alert severity="error" action={<RetryButton onClick={() => void result.refetch()} />}>
          {state.firstPageError}
        </Alert>
      )}
      {state.loaded && state.items.length === 0 && <Typography color="text.secondary">No types yet.</Typography>}
      {state.items.length > 0 && (
        <Paper variant="outlined">
          <List disablePadding aria-labelledby={headingId}>
            {state.items.map((type, index) => {
              const own = changeFor(type)
              const ownRename = own !== null && own.variables?.isRetired === undefined

              return (
                <GroupTypeRow
                  key={type.id}
                  type={type}
                  divider={index < state.items.length - 1}
                  editing={editing === type.id}
                  busy={change.isPending}
                  renaming={ownRename && own.isPending}
                  toggling={own !== null && !ownRename && own.isPending}
                  renameError={ownRename && own.isError ? own.error.message : null}
                  toggleError={own !== null && !ownRename && own.isError ? own.error.message : null}
                  controls={controls}
                  onRename={() => {
                    change.reset()
                    setEditing(type.id)
                  }}
                  onCancel={() => {
                    change.reset()
                    setEditing(null)
                    focusTarget.current = { typeId: type.id, control: 'rename' }
                    setFocusRequests(count => count + 1)
                  }}
                  onSave={newName => startChange({ type, name: newName })}
                  onToggle={() => startChange({ type, name: type.name, isRetired: !type.isRetired })}
                />
              )
            })}
          </List>
        </Paper>
      )}
      <PagedListFooter state={state} fetchNextPage={() => void result.fetchNextPage()} />
    </Box>
  )
}

interface GroupTypeRowProps {
  type: GroupType
  divider: boolean
  editing: boolean
  /** A change to some type is saving; one change at a time, so every row waits. */
  busy: boolean
  renaming: boolean
  toggling: boolean
  renameError: string | null
  toggleError: string | null
  /** Each row's Rename and Retire/Bring back buttons, by "id:control", so focus can return to them. */
  controls: RefObject<Map<string, HTMLButtonElement>>
  onRename: () => void
  onCancel: () => void
  onSave: (name: string) => void
  onToggle: () => void
}

function GroupTypeRow({ type, divider, editing, busy, renaming, toggling, renameError, toggleError, controls, onRename, onCancel, onSave, onToggle }: GroupTypeRowProps) {
  const register = (control: 'rename' | 'toggle') => (node: HTMLButtonElement | null) => {
    const key = `${type.id}:${control}`

    if (!node) return

    controls.current.set(key, node)

    return () => {
      controls.current.delete(key)
    }
  }

  return (
    <ListItem divider={divider} sx={{ flexWrap: 'wrap', gap: 1 }}>
      {editing ? (
        <RenameType type={type} saving={renaming} busy={busy} error={renameError} onSave={onSave} onCancel={onCancel} />
      ) : (
        <>
          <ListItemText primary={type.name} sx={{ flex: '1 1 160px' }} />
          {type.isRetired && <Chip label="Retired" size="small" />}
          {/* Kept together, so on a phone they wrap as a pair rather than one at a time. */}
          <Box sx={{ display: 'flex', gap: 1 }}>
            <Button size="small" aria-label={`Rename ${type.name}`} disabled={busy} ref={register('rename')} onClick={onRename}>
              Rename
            </Button>
            <Button
              size="small"
              aria-label={`${type.isRetired ? 'Bring back' : 'Retire'} ${type.name}`}
              loading={toggling}
              disabled={busy}
              ref={register('toggle')}
              onClick={onToggle}
            >
              {type.isRetired ? 'Bring back' : 'Retire'}
            </Button>
          </Box>
          {toggleError && (
            <Alert severity="error" sx={{ flexBasis: '100%' }}>
              {toggleError}
            </Alert>
          )}
        </>
      )}
    </ListItem>
  )
}

interface RenameTypeProps {
  type: GroupType
  saving: boolean
  busy: boolean
  /** Why the API refused the last rename; the field keeps what was typed and takes focus so it can be corrected. */
  error: string | null
  onSave: (name: string) => void
  onCancel: () => void
}

function RenameType({ type, saving, busy, error, onSave, onCancel }: RenameTypeProps) {
  const [name, setName] = useState(type.name)
  const field = useRef<HTMLInputElement>(null)
  const trimmed = name.trim()

  useEffect(() => {
    if (error) field.current?.focus()
  }, [error])

  return (
    <Box
      component="form"
      onSubmit={event => {
        event.preventDefault()

        if (trimmed && trimmed !== type.name && !busy) onSave(trimmed)
      }}
      sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', flex: 1, flexWrap: 'wrap' }}
    >
      <TextField
        label={`New name for ${type.name}`}
        value={name}
        onChange={event => setName(event.target.value)}
        inputRef={field}
        size="small"
        autoFocus
        error={error !== null}
        // Always present so the reason is announced when it appears, as for adding a type.
        helperText={error ?? ' '}
        slotProps={{ htmlInput: { maxLength: MAX_TYPE_NAME }, formHelperText: { role: 'alert' } }}
        sx={{ flex: '1 1 200px' }}
      />
      <Box sx={{ display: 'flex', gap: 1 }}>
        <Button type="submit" variant="contained" size="small" loading={saving} disabled={!trimmed || trimmed === type.name || busy}>
          Save
        </Button>
        <Button size="small" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </Box>
    </Box>
  )
}
