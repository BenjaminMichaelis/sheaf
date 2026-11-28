import { useId, useRef, useState } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSnackbar } from 'notistack'
import { Alert, Box, Button, Chip, List, ListItem, ListItemText, Paper, Stack, TextField, Typography } from '@mui/material'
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
    <Box sx={{ maxWidth: 720, mx: 'auto' }}>
      <Typography variant="h4" component="h1" gutterBottom>
        Church settings
      </Typography>
      {!manageTypes && !manageLabels && <Typography color="text.secondary">Only Staff can change church settings.</Typography>}
      {manageLabels && <GroupLabelsSection churchId={church.churchId} />}
      {manageTypes && <GroupTypesSection churchId={church.churchId} />}
    </Box>
  )
}

function GroupLabelsSection({ churchId }: { churchId: string }) {
  const headingId = useId()
  const settings = useQuery(churchSettingsQuery(churchId))

  return (
    <Box component="section" aria-labelledby={headingId} sx={{ mb: 4 }}>
      <Typography id={headingId} variant="h6" component="h2" sx={{ mt: 2, mb: 1 }}>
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
        // Keyed by what is saved, so the fields start again from it after a save here or elsewhere.
        <GroupLabelsForm key={`${settings.data.groupLabel}\n${settings.data.groupLabelPlural}`} churchId={churchId} settings={settings.data} />
      )}
    </Box>
  )
}

function GroupLabelsForm({ churchId, settings }: { churchId: string; settings: ChurchSettingsResponse }) {
  const queryClient = useQueryClient()
  const { enqueueSnackbar } = useSnackbar()
  const [one, setOne] = useState(settings.groupLabel)
  const [many, setMany] = useState(settings.groupLabelPlural)

  const save = useMutation({
    // The time zone is sent back unchanged: the API replaces the whole set of settings.
    mutationFn: (labels: { groupLabel: string | null; groupLabelPlural: string | null }) =>
      updateChurchSettings(churchId, { timeZoneId: settings.timeZoneId, ...labels }),
    onSuccess: updated => {
      // The whole app reads the labels from this query, so every page uses the new words at once.
      queryClient.setQueryData(churchSettingsQuery(churchId).queryKey, updated)
      enqueueSnackbar('Words for groups saved.', { variant: 'success' })
    },
  })

  const changed = one.trim() !== settings.groupLabel || many.trim() !== settings.groupLabelPlural

  return (
    <Stack spacing={2} component="form" onSubmit={event => {
      event.preventDefault()
      // Blank means the default word, as the API treats it.
      save.mutate({ groupLabel: one.trim() || null, groupLabelPlural: many.trim() || null })
    }}>
      <Typography color="text.secondary">What the church calls one group and several, used everywhere in place of "Group" and "Groups".</Typography>
      <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
        <TextField
          label="One group"
          value={one}
          onChange={event => setOne(event.target.value)}
          helperText="For example, Village"
          slotProps={{ htmlInput: { maxLength: MAX_LABEL } }}
          sx={{ flex: '1 1 200px' }}
        />
        <TextField
          label="Several groups"
          value={many}
          onChange={event => setMany(event.target.value)}
          helperText="For example, Villages"
          slotProps={{ htmlInput: { maxLength: MAX_LABEL } }}
          sx={{ flex: '1 1 200px' }}
        />
      </Box>
      {save.error && <Alert severity="error">{save.error.message}</Alert>}
      <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
        <Button type="submit" variant="contained" loading={save.isPending} disabled={!changed}>
          Save words
        </Button>
        <Button onClick={() => save.mutate({ groupLabel: null, groupLabelPlural: null })} disabled={save.isPending}>
          Use Group and Groups
        </Button>
      </Box>
    </Stack>
  )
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
  // The Rename button to focus once its row stops being edited, since the field that had focus is gone.
  const [returnFocus, setReturnFocus] = useState<string | null>(null)
  // Set on the click itself, so a quick double click can't add the type twice before the mutation reports it is pending.
  const adding = useRef(false)

  const refresh = () => queryClient.invalidateQueries({ queryKey: groupTypesQuery(churchId).queryKey })

  const add = useMutation({
    mutationFn: (typeName: string) => createGroupType(churchId, { name: typeName }),
    onSuccess: created => {
      setName('')
      enqueueSnackbar(`${created.name} added.`, { variant: 'success' })
      void refresh()
    },
    onSettled: () => {
      adding.current = false
    },
  })

  const change = useMutation({
    // Left out, isRetired keeps the type as it is, so a rename never brings a retired type back.
    mutationFn: ({ type, name: newName, isRetired }: { type: GroupType; name: string; isRetired?: boolean; done: string }) =>
      updateGroupType(churchId, type.id, { name: newName, isRetired }),
    onSuccess: (_, { type, isRetired, done }) => {
      // A rename closes its row and returns focus to the row's Rename button.
      if (isRetired === undefined) {
        setEditing(current => (current === type.id ? null : current))
        setReturnFocus(type.id)
      }

      enqueueSnackbar(done, { variant: 'success' })
      void refresh()
    },
  })

  const submitAdd = () => {
    const trimmed = name.trim()

    if (!trimmed || adding.current) return

    adding.current = true
    add.mutate(trimmed)
  }

  const error = add.error ?? change.error

  return (
    <Box component="section" aria-labelledby={headingId}>
      <Typography id={headingId} variant="h6" component="h2" sx={{ mt: 2, mb: 1 }}>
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
          size="small"
          slotProps={{ htmlInput: { maxLength: MAX_TYPE_NAME } }}
          sx={{ flex: 1 }}
        />
        <Button type="submit" variant="contained" loading={add.isPending} disabled={!name.trim()}>
          Add
        </Button>
      </Box>

      {error && !add.isPending && !change.isPending && <Alert severity="error" sx={{ mb: 2 }}>{error.message}</Alert>}

      {state.firstPageError && (
        <Alert severity="error" action={<RetryButton onClick={() => void result.refetch()} />}>
          {state.firstPageError}
        </Alert>
      )}
      {state.loaded && state.items.length === 0 && <Typography color="text.secondary">No types yet.</Typography>}
      {state.items.length > 0 && (
        <Paper variant="outlined">
          <List disablePadding aria-labelledby={headingId}>
            {state.items.map((type, index) => (
              <ListItem key={type.id} divider={index < state.items.length - 1} sx={{ flexWrap: 'wrap', gap: 1 }}>
                {editing === type.id ? (
                  <RenameType
                    type={type}
                    saving={change.isPending}
                    onSave={newName => change.mutate({ type, name: newName, done: `${type.name} renamed to ${newName}.` })}
                    onCancel={() => {
                      setEditing(null)
                      setReturnFocus(type.id)
                    }}
                  />
                ) : (
                  <>
                    <ListItemText primary={type.name} sx={{ flex: '1 1 160px' }} />
                    {type.isRetired && <Chip label="Retired" size="small" />}
                    <Button
                      size="small"
                      aria-label={`Rename ${type.name}`}
                      disabled={change.isPending}
                      ref={node => {
                        if (node && returnFocus === type.id) {
                          node.focus()
                          setReturnFocus(null)
                        }
                      }}
                      onClick={() => setEditing(type.id)}
                    >
                      Rename
                    </Button>
                    <Button
                      size="small"
                      aria-label={`${type.isRetired ? 'Bring back' : 'Retire'} ${type.name}`}
                      disabled={change.isPending}
                      onClick={() =>
                        change.mutate({
                          type,
                          name: type.name,
                          isRetired: !type.isRetired,
                          done: type.isRetired ? `${type.name} brought back.` : `${type.name} retired.`,
                        })
                      }
                    >
                      {type.isRetired ? 'Bring back' : 'Retire'}
                    </Button>
                  </>
                )}
              </ListItem>
            ))}
          </List>
        </Paper>
      )}
      <PagedListFooter state={state} fetchNextPage={() => void result.fetchNextPage()} />
    </Box>
  )
}

interface RenameTypeProps {
  type: GroupType
  saving: boolean
  onSave: (name: string) => void
  onCancel: () => void
}

function RenameType({ type, saving, onSave, onCancel }: RenameTypeProps) {
  const [name, setName] = useState(type.name)
  const trimmed = name.trim()

  return (
    <Box
      component="form"
      onSubmit={event => {
        event.preventDefault()

        if (trimmed && trimmed !== type.name) onSave(trimmed)
      }}
      sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', flex: 1, flexWrap: 'wrap' }}
    >
      <TextField
        label={`New name for ${type.name}`}
        value={name}
        onChange={event => setName(event.target.value)}
        size="small"
        autoFocus
        slotProps={{ htmlInput: { maxLength: MAX_TYPE_NAME } }}
        sx={{ flex: '1 1 200px' }}
      />
      <Button type="submit" variant="contained" size="small" loading={saving} disabled={!trimmed || trimmed === type.name}>
        Save
      </Button>
      <Button size="small" onClick={onCancel} disabled={saving}>
        Cancel
      </Button>
    </Box>
  )
}
