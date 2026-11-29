import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { components } from '@/api/schema'
import { churchSettingsQuery, groupQuery, groupsQuery, meetingsQuery } from '@/services/churchQueries'
import { FIRST_CHURCH, json, mockApi, renderApp, signedInUser, type ChurchRole } from '@/test/renderApp'
import ChurchSettings from './ChurchSettings'

type GroupType = components['schemas']['GroupTypeResponse']

type GroupTypeRequest = components['schemas']['GroupTypeRequest']

type ChurchSettingsRequest = components['schemas']['ChurchSettingsRequest']

type ProblemDetails = components['schemas']['HttpValidationProblemDetails']

const villageSettings = { name: 'Church 1', timeZoneId: 'America/Chicago', groupLabel: 'Village', groupLabelPlural: 'Villages' }

/** The API's title when it refuses tracker input (TrackerEndpoints). */
const INVALID_INPUT = 'Invalid tracker input.'

const problem = (status: number, body: ProblemDetails) =>
  new Response(JSON.stringify({ status, ...body }), { status, headers: { 'content-type': 'application/problem+json' } })

/** The API trims a label and treats a blank one as left out (TrackerRules.Trimmed). */
const trimmed = (label: string | null | undefined) => label?.trim() || null

/** The routes mockApi answers, which this stand-in adds to as types are created. */
type ApiRoutes = Parameters<typeof mockApi>[0]

type Handler = ApiRoutes[string]

interface ApiOptions {
  role?: ChurchRole
  types?: GroupType[]
  /** Answers a type change instead of saving it, to model a refusal. */
  refuseTypeChange?: () => Response
  /** Answers adding a type instead of saving it, to model a refusal. */
  refuseAdd?: () => Response
  /** Answers reading the types instead of the stand-in, for example to fail or to hold a refresh after a type is changed or added. */
  readTypes?: (afterChange: boolean, answer: () => Response) => Response | Promise<Response>
  /** Answers reading the settings instead of the stand-in. */
  readSettings?: (answer: () => Response) => Response | Promise<Response>
}

/**
 * A small stand-in for the API that keeps what is saved and applies the same rules (ChurchSettingsEndpoints,
 * GroupService), so the page shows what it would after a real save.
 */
function mockSettingsApi({ role = 'Staff', types = [], refuseTypeChange, refuseAdd, readTypes, readSettings }: ApiOptions = {}) {
  let settings = villageSettings
  const stored = [...types]
  const settingsSaves: ChurchSettingsRequest[] = []
  const created: GroupTypeRequest[] = []
  const changes: { id: string; body: GroupTypeRequest }[] = []

  const changeRoute = (id: string): Handler => async request => {
    const body: GroupTypeRequest = await request.json()
    changes.push({ id, body })

    if (refuseTypeChange) return refuseTypeChange()

    const index = stored.findIndex(t => t.id === id)
    const current = stored[index]

    if (!current) return problem(404, { title: 'Not found.' })

    const updated = { ...current, name: body.name.trim(), isRetired: body.isRetired ?? current.isRetired }
    stored[index] = updated

    return json(updated)
  }

  const routes: ApiRoutes = {
    'GET /api/auth/user': () => json(signedInUser(role)),
    'GET /api/church/settings': () => (readSettings ? readSettings(() => json(settings)) : json(settings)),
    'PUT /api/church/settings': async request => {
      const body: ChurchSettingsRequest = await request.json()
      settingsSaves.push(body)
      const one = trimmed(body.groupLabel)
      const many = trimmed(body.groupLabelPlural)

      // Both words or neither, as the API requires.
      if ((one === null) !== (many === null)) {
        const field = one === null ? 'GroupLabel' : 'GroupLabelPlural'

        return problem(400, { title: 'One or more validation errors occurred.', errors: { [field]: [`Give the ${one === null ? 'singular' : 'plural'} label too, or neither label.`] } })
      }

      settings = { ...settings, timeZoneId: body.timeZoneId, groupLabel: one ?? 'Group', groupLabelPlural: many ?? 'Groups' }

      return json(settings)
    },
    'GET /api/church/group-types': request => {
      const answer = () =>
        Number(new URL(request.url).searchParams.get('limit')) > 200
          ? problem(400, { title: INVALID_INPUT })
          : json({ items: [...stored].sort((a, b) => a.name.localeCompare(b.name)), nextOffset: null })

      return readTypes ? readTypes(changes.length + created.length > 0, answer) : answer()
    },
    'POST /api/church/group-types': async request => {
      const body: GroupTypeRequest = await request.json()
      created.push(body)

      if (refuseAdd) return refuseAdd()

      const type = { id: `t${stored.length + 1}`, name: body.name.trim(), isRetired: false }
      stored.push(type)
      routes[`PUT /api/church/group-types/${type.id}`] = changeRoute(type.id)

      return json(type, 201)
    },
    ...Object.fromEntries(stored.map(type => [`PUT /api/church/group-types/${type.id}`, changeRoute(type.id)])),
  }

  mockApi(routes)

  return { settingsSaves, created, changes }
}

function renderSettings() {
  return renderApp(<ChurchSettings />, '/settings')
}

const typesList = () => screen.findByRole('list', { name: 'Village types' })

/** The alert, among those on the page (each field's reason line is one too), that says `text`. */
const alertWith = (text: string) =>
  waitFor(() => {
    const alert = screen.getAllByRole('alert').find(element => element.textContent?.includes(text))

    if (!alert) throw new Error(`No alert says ${text}.`)

    return alert
  })

/** The list item that shows `name`. */
const rowOf = (name: string) => {
  const row = screen.getAllByRole('listitem').find(item => within(item).queryByText(name))

  if (!row) throw new Error(`No row shows ${name}.`)

  return row
}

/** A readTypes stub that holds the first read after a type is changed or added until released, as on a slow connection. */
function holdFirstRefreshAfterChange() {
  let release = () => {}
  let held = false

  return {
    readTypes: (afterChange: boolean, answer: () => Response) => {
      if (!afterChange || held) return answer()

      held = true

      return new Promise<Response>(resolve => (release = () => resolve(answer())))
    },
    release: () => release(),
    isHeld: () => held,
  }
}

const freshmen: GroupType = { id: 't1', name: 'Freshmen', isRetired: false }
const seniors: GroupType = { id: 't2', name: 'Seniors', isRetired: true }

describe('ChurchSettings', () => {
  it('ChurchSettings_Staff_ManagesTypesInTheChurchsWordsButNotTheWordsThemselves', async () => {
    mockSettingsApi({ types: [freshmen, seniors] })
    renderSettings()

    const list = await typesList()
    expect(within(list).getByText('Freshmen')).toBeInTheDocument()
    // Retired types stay listed, marked as such (UI-GT-01).
    expect(within(rowOf('Seniors')).getByText('Retired')).toBeInTheDocument()
    expect(within(rowOf('Freshmen')).queryByText('Retired')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Words for groups' })).not.toBeInTheDocument()
  })

  it('ChurchSettings_Admin_ManagesBothWordsAndTypes', async () => {
    mockSettingsApi({ role: 'Admin', types: [freshmen] })
    renderSettings()

    expect(await screen.findByRole('heading', { name: 'Words for groups' })).toBeInTheDocument()
    expect(within(await typesList()).getByText('Freshmen')).toBeInTheDocument()
  })

  it('ChurchSettings_Leader_OffersNothingToChange', async () => {
    mockSettingsApi({ role: 'Leader' })
    renderSettings()

    expect(await screen.findByText('Only Staff can change church settings.')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('GroupLabels_AdminSavesNewWords_KeepsTimeZoneUsesThemEverywhereAndReturnsFocus', async () => {
    const { settingsSaves } = mockSettingsApi({ role: 'Admin' })
    const { user } = renderSettings()

    const one = await screen.findByLabelText('One group')
    await user.clear(one)
    await user.type(one, ' Circle ')
    await user.clear(screen.getByLabelText('Several groups'))
    await user.type(screen.getByLabelText('Several groups'), 'Circles')
    await user.click(screen.getByRole('button', { name: 'Save words' }))

    // The page's own heading reads the church's words, so it shows the new ones once saved.
    expect(await screen.findByRole('heading', { name: 'Circle types' })).toBeInTheDocument()
    expect(settingsSaves).toEqual([{ timeZoneId: 'America/Chicago', groupLabel: 'Circle', groupLabelPlural: 'Circles' }])
    expect(screen.getByText('Words for groups saved.')).toBeInTheDocument()
    expect(screen.getByLabelText('One group')).toHaveValue('Circle')
    expect(screen.getByRole('heading', { name: 'Words for groups' })).toHaveFocus()
  })

  it('GroupLabels_BothWordsCleared_SendsNoWords', async () => {
    const { settingsSaves } = mockSettingsApi({ role: 'Admin' })
    const { user } = renderSettings()

    await user.clear(await screen.findByLabelText('One group'))
    await user.type(screen.getByLabelText('One group'), '   ')
    await user.clear(screen.getByLabelText('Several groups'))
    await user.click(screen.getByRole('button', { name: 'Save words' }))

    expect(await screen.findByRole('heading', { name: 'Group types' })).toBeInTheDocument()
    expect(settingsSaves).toEqual([{ timeZoneId: 'America/Chicago', groupLabel: null, groupLabelPlural: null }])
  })

  it('GroupLabels_UseDefaults_SendsNoWords', async () => {
    const { settingsSaves } = mockSettingsApi({ role: 'Admin' })
    const { user } = renderSettings()

    await user.click(await screen.findByRole('button', { name: 'Use Group and Groups' }))

    expect(await screen.findByRole('heading', { name: 'Group types' })).toBeInTheDocument()
    expect(settingsSaves).toEqual([{ timeZoneId: 'America/Chicago', groupLabel: null, groupLabelPlural: null }])
  })

  it('GroupLabels_OnlyOneWordGiven_ShowsTheApisReason', async () => {
    mockSettingsApi({ role: 'Admin' })
    const { user } = renderSettings()

    await user.clear(await screen.findByLabelText('Several groups'))
    await user.click(screen.getByRole('button', { name: 'Save words' }))

    expect(await screen.findByText('Give the plural label too, or neither label.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Village types' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Words for groups' })).toHaveFocus()
  })

  it('GroupLabels_SettingsRefreshWhileTyping_KeepsWhatIsTyped', async () => {
    mockSettingsApi({ role: 'Admin' })
    const { user, queryClient } = renderSettings()

    const one = await screen.findByLabelText('One group')
    await user.clear(one)
    await user.type(one, 'Circle')
    // Another Admin's change reaches this page in the background, as on a window refocus.
    queryClient.setQueryData(churchSettingsQuery(FIRST_CHURCH).queryKey, { ...villageSettings, groupLabel: 'Pod', groupLabelPlural: 'Pods' })

    expect(await screen.findByRole('heading', { name: 'Pod types' })).toBeInTheDocument()
    expect(screen.getByLabelText('One group')).toHaveValue('Circle')
  })

  it('GroupLabels_SettingsFailToLoad_OffersRetry', async () => {
    let failing = true
    mockSettingsApi({ role: 'Admin', readSettings: answer => (failing ? problem(500, { title: 'Settings unavailable.' }) : answer()) })
    const { user } = renderSettings()

    const alert = await alertWith('Settings unavailable.')
    failing = false
    await user.click(within(alert).getByRole('button', { name: 'Retry' }))

    expect(await screen.findByLabelText('One group')).toHaveValue('Village')
  })

  it('GroupTypes_Add_CreatesTheTrimmedNameListsItAndReturnsFocus', async () => {
    const { created } = mockSettingsApi({ types: [freshmen] })
    const { user } = renderSettings()

    const name = await screen.findByLabelText('New village type')
    await user.type(name, '  Juniors ')
    await user.click(screen.getByRole('button', { name: 'Add' }))

    expect(await within(await typesList()).findByText('Juniors')).toBeInTheDocument()
    expect(created).toEqual([{ name: 'Juniors' }])
    expect(name).toHaveValue('')
    await waitFor(() => expect(name).toHaveFocus())
  })

  it('GroupTypes_AddRefused_ShowsTheReasonAndKeepsTheName', async () => {
    mockSettingsApi({ refuseAdd: () => problem(400, { title: INVALID_INPUT }) })
    const { user } = renderSettings()

    const name = await screen.findByLabelText('New village type')
    await user.type(name, 'Juniors')
    await user.click(screen.getByRole('button', { name: 'Add' }))

    // Announced as it appears, and kept as the field's description.
    expect(await alertWith(INVALID_INPUT)).toBeInTheDocument()
    expect(name).toHaveAccessibleDescription(INVALID_INPUT)
    expect(name).toHaveValue('Juniors')
    expect(name).toHaveFocus()
  })

  it('GroupTypes_AddRefusedThenAnotherChange_ClearsTheAddsReason', async () => {
    mockSettingsApi({ types: [freshmen], refuseAdd: () => problem(400, { title: INVALID_INPUT }) })
    const { user } = renderSettings()

    await user.type(await screen.findByLabelText('New village type'), 'Juniors')
    await user.click(screen.getByRole('button', { name: 'Add' }))
    expect(await screen.findByText(INVALID_INPUT)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retire Freshmen' }))

    expect(await screen.findByText('Freshmen retired.')).toBeInTheDocument()
    expect(screen.queryByText(INVALID_INPUT)).not.toBeInTheDocument()
  })

  it('GroupTypes_RefreshFailsAfterAdd_StillListsTheNewType', async () => {
    mockSettingsApi({ types: [freshmen], readTypes: (afterChange, answer) => (afterChange ? problem(503, { title: 'Unavailable.' }) : answer()) })
    const { user } = renderSettings()

    await user.type(await screen.findByLabelText('New village type'), 'Juniors')
    await user.click(screen.getByRole('button', { name: 'Add' }))

    expect(await screen.findByText('Juniors added.')).toBeInTheDocument()
    expect(within(await typesList()).getByText('Juniors')).toBeInTheDocument()
  })

  it('GroupTypes_AddDoubleClicked_CreatesOneType', async () => {
    const { created } = mockSettingsApi()
    const { user } = renderSettings()

    await user.type(await screen.findByLabelText('New village type'), 'Juniors')
    // Two clicks in the same tick, before the save can report that it is under way.
    const add = screen.getByRole('button', { name: 'Add' })
    fireEvent.click(add)
    fireEvent.click(add)

    expect(await screen.findByText('Juniors added.')).toBeInTheDocument()
    expect(created).toHaveLength(1)
  })

  it('GroupTypes_TypesFailToLoad_OffersRetry', async () => {
    let failing = true
    mockSettingsApi({ types: [freshmen], readTypes: (_, answer) => (failing ? problem(500, { title: 'Types unavailable.' }) : answer()) })
    const { user } = renderSettings()

    const alert = await alertWith('Types unavailable.')
    failing = false
    await user.click(within(alert).getByRole('button', { name: 'Retry' }))

    expect(within(await typesList()).getByText('Freshmen')).toBeInTheDocument()
  })

  it('GroupTypes_Rename_SendsOnlyTheTrimmedNameAndReturnsFocusToTheRow', async () => {
    const { changes } = mockSettingsApi({ types: [seniors] })
    const { user } = renderSettings()

    await user.click(await screen.findByRole('button', { name: 'Rename Seniors' }))
    const field = screen.getByLabelText('New name for Seniors')
    expect(field).toHaveFocus()
    await user.clear(field)
    await user.type(field, ' Class of 2026 {Enter}')

    // Leaving out whether it is retired keeps it as it was, so renaming never brings a retired type back.
    expect(changes).toEqual([{ id: 't2', body: { name: 'Class of 2026' } }])
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rename Class of 2026' })).toHaveFocus())
    expect(within(rowOf('Class of 2026')).getByText('Retired')).toBeInTheDocument()
  })

  it('GroupTypes_Rename_MarksGroupsShownEarlierForRefresh', async () => {
    mockSettingsApi({ types: [seniors] })
    const { user, queryClient } = renderSettings()
    // Groups carry their type's name, as if the groups list and a group's page were opened before coming here.
    const listKey = groupsQuery(FIRST_CHURCH).queryKey
    const groupKey = groupQuery(FIRST_CHURCH, 'g1').queryKey
    queryClient.setQueryData(listKey, { pages: [], pageParams: [] })
    queryClient.setQueryData(groupKey, { id: 'g1', name: 'Tuesday village', startsAt: '2025-01-01T12:00:00Z', endsAt: null, groupTypeId: 't2', groupTypeName: 'Seniors', version: 'v1' })
    // A group's meetings don't hold the type's name.
    const meetingsKey = meetingsQuery(FIRST_CHURCH, 'g1').queryKey
    queryClient.setQueryData(meetingsKey, { pages: [], pageParams: [] })

    await user.click(await screen.findByRole('button', { name: 'Rename Seniors' }))
    await user.clear(screen.getByLabelText('New name for Seniors'))
    await user.type(screen.getByLabelText('New name for Seniors'), 'Class of 2026{Enter}')

    // Seen again, they're fetched afresh and show the new name.
    await waitFor(() => expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true))
    expect(queryClient.getQueryState(groupKey)?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(meetingsKey)?.isInvalidated).toBe(false)
  })

  it('GroupTypes_Retire_LeavesGroupsShownEarlierAsTheyAre', async () => {
    mockSettingsApi({ types: [freshmen] })
    const { user, queryClient } = renderSettings()
    const groupKey = groupQuery(FIRST_CHURCH, 'g1').queryKey
    queryClient.setQueryData(groupKey, { id: 'g1', name: 'Tuesday village', startsAt: '2025-01-01T12:00:00Z', endsAt: null, groupTypeId: 't1', groupTypeName: 'Freshmen', version: 'v1' })

    await user.click(await screen.findByRole('button', { name: 'Retire Freshmen' }))

    // Retiring keeps the name, so groups showing it needn't be fetched again.
    expect(await screen.findByText('Freshmen retired.')).toBeInTheDocument()
    expect(queryClient.getQueryState(groupKey)?.isInvalidated).toBe(false)
  })

  it('GroupTypes_RenameRefused_KeepsTheRowOpenWithTheReason', async () => {
    mockSettingsApi({ types: [freshmen], refuseTypeChange: () => problem(400, { title: INVALID_INPUT }) })
    const { user } = renderSettings()

    await user.click(await screen.findByRole('button', { name: 'Rename Freshmen' }))
    const field = screen.getByLabelText('New name for Freshmen')
    await user.clear(field)
    await user.type(field, 'Juniors')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    // Announced as it appears, and kept as the field's description.
    expect(await alertWith(INVALID_INPUT)).toBeInTheDocument()
    expect(field).toHaveValue('Juniors')
    expect(field).toHaveAccessibleDescription(INVALID_INPUT)
    await waitFor(() => expect(field).toHaveFocus())
  })

  it('GroupTypes_RenameCancelled_SendsNothingAndReturnsFocus', async () => {
    const { changes } = mockSettingsApi({ types: [freshmen] })
    const { user } = renderSettings()

    await user.click(await screen.findByRole('button', { name: 'Rename Freshmen' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Rename Freshmen' })).toHaveFocus())
    expect(changes).toEqual([])
  })

  it('GroupTypes_RenamedThenRetired_RetiresUnderTheNewName', async () => {
    const refresh = holdFirstRefreshAfterChange()


    const { changes } = mockSettingsApi({
      types: [freshmen],
      // The first refresh after the rename is slow, as on a poor connection.
      readTypes: refresh.readTypes,

    })

    const { user } = renderSettings()

    await user.click(await screen.findByRole('button', { name: 'Rename Freshmen' }))
    await user.clear(screen.getByLabelText('New name for Freshmen'))
    await user.type(screen.getByLabelText('New name for Freshmen'), 'Juniors{Enter}')
    await waitFor(() => expect(changes).toHaveLength(1))

    // Until the list shows the new name, nothing can act on the old one.
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
    refresh.release()
    await user.click(await screen.findByRole('button', { name: 'Retire Juniors' }))

    await waitFor(() => expect(changes).toHaveLength(2))
    expect(changes[1]).toEqual({ id: 't1', body: { name: 'Juniors', isRetired: true } })
  })

  it('GroupTypes_RefreshFailsAfterRename_RetiresUnderTheNewName', async () => {
    const { changes } = mockSettingsApi({
      types: [freshmen],
      readTypes: (afterChange, answer) => (afterChange ? problem(503, { title: 'Unavailable.' }) : answer()),
    })

    const { user } = renderSettings()

    await user.click(await screen.findByRole('button', { name: 'Rename Freshmen' }))
    await user.clear(screen.getByLabelText('New name for Freshmen'))
    await user.type(screen.getByLabelText('New name for Freshmen'), 'Juniors{Enter}')
    await user.click(await screen.findByRole('button', { name: 'Retire Juniors' }))

    await waitFor(() => expect(changes).toHaveLength(2))
    expect(changes[1]).toEqual({ id: 't1', body: { name: 'Juniors', isRetired: true } })
  })

  it('GroupTypes_Retire_ReturnsFocusToTheButtonOnceTheListShowsIt', async () => {
    const refresh = holdFirstRefreshAfterChange()


    mockSettingsApi({
      types: [freshmen],
      readTypes: refresh.readTypes,

    })

    const { user } = renderSettings()

    await user.click(await screen.findByRole('button', { name: 'Retire Freshmen' }))
    await waitFor(() => expect(refresh.isHeld()).toBe(true))
    // A browser moves focus off a button once it is disabled while saving; jsdom does not, so this does it here.
    act(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined))
    refresh.release()

    await waitFor(() => expect(screen.getByRole('button', { name: 'Bring back Freshmen' })).toHaveFocus())
  })

  it('GroupTypes_RetireThenBringBack_KeepsTheNameAndFocus', async () => {
    const { changes } = mockSettingsApi({ types: [freshmen] })
    const { user } = renderSettings()

    await user.click(await screen.findByRole('button', { name: 'Retire Freshmen' }))
    expect(await within(await typesList()).findByText('Retired')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Bring back Freshmen' })).toHaveFocus())
    await user.click(screen.getByRole('button', { name: 'Bring back Freshmen' }))

    await waitFor(() => expect(screen.queryByText('Retired')).not.toBeInTheDocument())
    expect(changes).toEqual([
      { id: 't1', body: { name: 'Freshmen', isRetired: true } },
      { id: 't1', body: { name: 'Freshmen', isRetired: false } },
    ])
  })

  it('GroupTypes_ChangeRefused_ShowsTheReasonOnItsRowUntilAnotherChange', async () => {
    mockSettingsApi({ types: [freshmen, seniors], refuseTypeChange: () => problem(400, { title: INVALID_INPUT }) })
    const { user } = renderSettings()

    await user.click(await screen.findByRole('button', { name: 'Retire Freshmen' }))

    expect(await within(rowOf('Freshmen')).findByText(INVALID_INPUT)).toBeInTheDocument()
    expect(within(rowOf('Freshmen')).queryByText('Retired')).not.toBeInTheDocument()
    expect(within(rowOf('Seniors')).queryByText(INVALID_INPUT)).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('New village type'), 'Juniors')
    await user.click(screen.getByRole('button', { name: 'Add' }))

    expect(await screen.findByText('Juniors added.')).toBeInTheDocument()
    expect(screen.queryByText(INVALID_INPUT)).not.toBeInTheDocument()
  })
})
