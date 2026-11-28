import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { components } from '@/api/schema'
import { json, mockApi, renderApp, signedInUser, type ChurchRole } from '@/test/renderApp'
import ChurchSettings from './ChurchSettings'

type GroupType = components['schemas']['GroupTypeResponse']

type GroupTypeRequest = components['schemas']['GroupTypeRequest']

type ChurchSettingsRequest = components['schemas']['ChurchSettingsRequest']

type ProblemDetails = components['schemas']['HttpValidationProblemDetails']

const villageSettings = { name: 'Church 1', timeZoneId: 'America/Chicago', groupLabel: 'Village', groupLabelPlural: 'Villages' }

const problem = (status: number, body: ProblemDetails) =>
  new Response(JSON.stringify({ status, ...body }), { status, headers: { 'content-type': 'application/problem+json' } })

interface ApiOptions {
  role?: ChurchRole
  types?: GroupType[]
  /** Answers a settings save; by default it saves as the API would. */
  saveSettings?: (body: ChurchSettingsRequest) => Response
  /** Answers a type change; by default it saves as the API would. */
  changeType?: (id: string, body: GroupTypeRequest) => Response | undefined
}

/** A small stand-in for the API that keeps what is saved, so the page shows it as it would after a real save. */
function mockSettingsApi({ role = 'Staff', types = [], saveSettings, changeType }: ApiOptions = {}) {
  let settings = villageSettings
  const stored = [...types]
  const settingsSaves: ChurchSettingsRequest[] = []
  const created: GroupTypeRequest[] = []
  const changes: { id: string; body: GroupTypeRequest }[] = []

  const fetchSpy = mockApi({
    'GET /api/auth/user': () => json(signedInUser(role)),
    'GET /api/church/settings': () => json(settings),
    'PUT /api/church/settings': async request => {
      const body: ChurchSettingsRequest = await request.json()
      settingsSaves.push(body)

      if (saveSettings) return saveSettings(body)

      settings = { ...settings, timeZoneId: body.timeZoneId, groupLabel: body.groupLabel ?? 'Group', groupLabelPlural: body.groupLabelPlural ?? 'Groups' }

      return json(settings)
    },
    'GET /api/church/group-types': () => json({ items: [...stored].sort((a, b) => a.name.localeCompare(b.name)), nextOffset: null }),
    'POST /api/church/group-types': async request => {
      const body: GroupTypeRequest = await request.json()
      created.push(body)
      const type = { id: `t${stored.length + 1}`, name: body.name, isRetired: false }
      stored.push(type)

      return json(type, 201)
    },
    ...Object.fromEntries(
      stored.map(type => [
        `PUT /api/church/group-types/${type.id}`,
        async (request: Request) => {
          const body: GroupTypeRequest = await request.json()
          changes.push({ id: type.id, body })
          const refused = changeType?.(type.id, body)

          if (refused) return refused

          const index = stored.findIndex(t => t.id === type.id)
          const updated = { ...type, name: body.name, isRetired: body.isRetired ?? stored[index]?.isRetired ?? false }
          stored[index] = updated

          return json(updated)
        },
      ]),
    ),
  })

  return { fetchSpy, settingsSaves, created, changes }
}

const freshmen: GroupType = { id: 't1', name: 'Freshmen', isRetired: false }
const seniors: GroupType = { id: 't2', name: 'Seniors', isRetired: true }

describe('ChurchSettings', () => {
  it('ChurchSettings_Staff_ManagesTypesInTheChurchsWordsButNotTheWordsThemselves', async () => {
    mockSettingsApi({ types: [freshmen, seniors] })
    renderApp(<ChurchSettings />, '/settings')

    const list = await screen.findByRole('list', { name: 'Village types' })
    expect(within(list).getByText('Freshmen')).toBeInTheDocument()
    // Retired types stay listed, marked as such (UI-GT-01).
    expect(within(within(list).getByText('Seniors').closest('li') ?? list).getByText('Retired')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Words for groups' })).not.toBeInTheDocument()
  })

  it('ChurchSettings_Leader_OffersNothingToChange', async () => {
    const { fetchSpy } = mockSettingsApi({ role: 'Leader' })
    renderApp(<ChurchSettings />, '/settings')

    expect(await screen.findByText('Only Staff can change church settings.')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(fetchSpy.mock.calls.some(([input]) => new Request(input).url.includes('/group-types'))).toBe(false)
  })

  it('GroupLabels_AdminSavesNewWords_KeepsTimeZoneAndUsesThemEverywhere', async () => {
    const { settingsSaves } = mockSettingsApi({ role: 'Admin' })
    const { user } = renderApp(<ChurchSettings />, '/settings')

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
  })

  it('GroupLabels_UseDefaults_SendsNoWords', async () => {
    const { settingsSaves } = mockSettingsApi({ role: 'Admin' })
    const { user } = renderApp(<ChurchSettings />, '/settings')

    await user.click(await screen.findByRole('button', { name: 'Use Group and Groups' }))

    expect(await screen.findByRole('heading', { name: 'Group types' })).toBeInTheDocument()
    expect(settingsSaves).toEqual([{ timeZoneId: 'America/Chicago', groupLabel: null, groupLabelPlural: null }])
  })

  it('GroupLabels_OnlyOneWordGiven_ShowsTheApisReason', async () => {
    mockSettingsApi({
      role: 'Admin',
      saveSettings: () => problem(400, { title: 'One or more validation errors occurred.', errors: { GroupLabelPlural: ['Give the plural label too, or neither label.'] } }),
    })
    const { user } = renderApp(<ChurchSettings />, '/settings')

    await user.clear(await screen.findByLabelText('Several groups'))
    await user.click(screen.getByRole('button', { name: 'Save words' }))

    expect(await screen.findByText('Give the plural label too, or neither label.')).toBeInTheDocument()
  })

  it('GroupTypes_Add_CreatesTheTrimmedNameAndListsIt', async () => {
    const { created } = mockSettingsApi({ types: [freshmen] })
    const { user } = renderApp(<ChurchSettings />, '/settings')

    const name = await screen.findByLabelText('New village type')
    await user.type(name, '  Juniors ')
    await user.click(screen.getByRole('button', { name: 'Add' }))

    expect(await within(screen.getByRole('list', { name: 'Village types' })).findByText('Juniors')).toBeInTheDocument()
    expect(created).toEqual([{ name: 'Juniors' }])
    expect(name).toHaveValue('')
  })

  it('GroupTypes_AddDoubleClicked_CreatesOneType', async () => {
    const { created } = mockSettingsApi()
    const { user } = renderApp(<ChurchSettings />, '/settings')

    await user.type(await screen.findByLabelText('New village type'), 'Juniors')
    // Two clicks in the same tick, before the save can report that it is under way.
    const add = screen.getByRole('button', { name: 'Add' })
    fireEvent.click(add)
    fireEvent.click(add)

    expect(await screen.findByText('Juniors added.')).toBeInTheDocument()
    expect(created).toHaveLength(1)
  })

  it('GroupTypes_Rename_SendsOnlyTheNameAndReturnsFocusToTheRow', async () => {
    const { changes } = mockSettingsApi({ types: [seniors] })
    const { user } = renderApp(<ChurchSettings />, '/settings')

    await user.click(await screen.findByRole('button', { name: 'Rename Seniors' }))
    const field = screen.getByLabelText('New name for Seniors')
    expect(field).toHaveFocus()
    await user.clear(field)
    await user.type(field, 'Class of 2026{Enter}')

    // Leaving out whether it is retired keeps it as it was, so renaming never brings a retired type back.
    expect(changes).toEqual([{ id: 't2', body: { name: 'Class of 2026' } }])
    await waitFor(() => expect(screen.getByRole('button', { name: 'Rename Class of 2026' })).toHaveFocus())
    expect(screen.getByText('Retired')).toBeInTheDocument()
  })

  it('GroupTypes_RenameCancelled_SendsNothingAndReturnsFocus', async () => {
    const { changes } = mockSettingsApi({ types: [freshmen] })
    const { user } = renderApp(<ChurchSettings />, '/settings')

    await user.click(await screen.findByRole('button', { name: 'Rename Freshmen' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.getByRole('button', { name: 'Rename Freshmen' })).toHaveFocus()
    expect(changes).toEqual([])
  })

  it('GroupTypes_RetireThenBringBack_KeepsTheNameEachTime', async () => {
    const { changes } = mockSettingsApi({ types: [freshmen] })
    const { user } = renderApp(<ChurchSettings />, '/settings')

    await user.click(await screen.findByRole('button', { name: 'Retire Freshmen' }))
    expect(await screen.findByText('Retired')).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Bring back Freshmen' }))

    await waitFor(() => expect(screen.queryByText('Retired')).not.toBeInTheDocument())
    expect(changes).toEqual([
      { id: 't1', body: { name: 'Freshmen', isRetired: true } },
      { id: 't1', body: { name: 'Freshmen', isRetired: false } },
    ])
  })

  it('GroupTypes_ChangeRefused_ShowsTheApisReason', async () => {
    mockSettingsApi({ types: [freshmen], changeType: () => problem(400, { title: 'The request was invalid.' }) })
    const { user } = renderApp(<ChurchSettings />, '/settings')

    await user.click(await screen.findByRole('button', { name: 'Retire Freshmen' }))

    expect(await screen.findByText('The request was invalid.')).toBeInTheDocument()
    expect(screen.queryByText('Retired')).not.toBeInTheDocument()
  })
})
