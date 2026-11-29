import { Route, Routes } from 'react-router-dom'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { components } from '@/api/schema'
import GroupMeetings from '@/pages/GroupMeetings'
import Groups from '@/pages/Groups'
import { json, mockApi, renderApp, signedInUser, type ChurchRole } from '@/test/renderApp'
import { churchDateOf, nextDate, startOfChurchDay } from '@/utils/dates'

type Group = components['schemas']['GroupResponse']

type GroupRequest = components['schemas']['GroupRequest']

type GroupType = components['schemas']['GroupTypeResponse']

type ProblemDetails = components['schemas']['HttpValidationProblemDetails']

const TIME_ZONE = 'America/Chicago'
const settings = { name: 'Church 1', timeZoneId: TIME_ZONE, groupLabel: 'Village', groupLabelPlural: 'Villages' }
const village: Group = { id: 'g1', name: 'Tuesday village', startsAt: '2025-01-01T12:00:00Z', endsAt: null, groupTypeId: null, version: 'v1' }
const youngAdults: GroupType = { id: 't1', name: 'Young adults', isRetired: false }
const freshmen: GroupType = { id: 't2', name: 'Freshmen', isRetired: true }
const seniors: GroupType = { id: 't3', name: 'Seniors', isRetired: true }

/** The API's title when it refuses tracker input (TrackerEndpoints). */
const INVALID_INPUT = 'Invalid tracker input.'

const problem = (status: number, body: ProblemDetails) =>
  new Response(JSON.stringify({ status, ...body }), { status, headers: { 'content-type': 'application/problem+json' } })

interface Sent {
  ifMatch: string | null
  body: GroupRequest | { endsAt: string }
}

interface ApiOptions {
  role?: ChurchRole
  group?: Partial<Group>
  /** Answers a create, edit or end instead of saving it, to model a refusal. */
  refuse?: () => Response
}

/** A stand-in that keeps the group and, as the API does, refuses a change sent with an old version (412). */
function mockGroupApi({ role = 'Staff', group = {}, refuse }: ApiOptions = {}) {
  let stored: Group = { ...village, ...group }
  let versions = 1
  const created: GroupRequest[] = []
  const edits: Sent[] = []
  const ends: Sent[] = []

  const change = async (request: Request, sent: Sent[], apply: (body: GroupRequest & { endsAt: string }) => Partial<Group>) => {
    const body = await request.json()
    const ifMatch = request.headers.get('If-Match')
    sent.push({ ifMatch, body })

    if (refuse) return refuse()

    if (ifMatch !== `"${stored.version}"`) return problem(412, { title: 'The group changed.' })

    versions += 1
    stored = { ...stored, ...apply(body), version: `v${versions}` }

    return json(stored)
  }

  mockApi({
    'GET /api/auth/user': () => json(signedInUser(role)),
    'GET /api/church/settings': () => json(settings),
    'GET /api/church/groups': () => json({ items: [stored], nextOffset: null }),
    'POST /api/church/groups': async request => {
      const body: GroupRequest = await request.json()
      created.push(body)

      return refuse ? refuse() : json({ ...body, id: 'g2', endsAt: null, groupTypeId: body.groupTypeId ?? null, version: 'v1' }, 201)
    },
    'GET /api/church/groups/g1': () => json(stored),
    'PUT /api/church/groups/g1': request => change(request, edits, body => ({ name: body.name, startsAt: body.startsAt, groupTypeId: body.groupTypeId ?? null })),
    'POST /api/church/groups/g1/end': request => change(request, ends, body => ({ endsAt: body.endsAt })),
    'GET /api/church/groups/g1/sessions': () => json({ items: [], nextOffset: null }),
    'GET /api/church/group-types': () => json({ items: [youngAdults, freshmen, seniors], nextOffset: null }),
  })

  /** Someone else changes the group, as another Staff member might. */
  const changeElsewhere = (changes: Partial<Group>) => {
    versions += 1
    stored = { ...stored, ...changes, version: `v${versions}` }
  }

  return { created, edits, ends, changeElsewhere }
}

function renderGroupsPage() {
  return renderApp(
    <Routes>
      <Route path="/groups" element={<Groups />} />
      <Route path="/groups/:groupId" element={<p>New group page</p>} />
    </Routes>,
    '/groups',
  )
}

function renderGroupPage() {
  return renderApp(
    <Routes>
      <Route path="/groups/:groupId" element={<GroupMeetings />} />
    </Routes>,
    '/groups/g1',
  )
}

/** Picks `option` in the dialog's Type menu. */
async function chooseType(user: ReturnType<typeof renderApp>['user'], option: string) {
  await user.click(screen.getByRole('combobox', { name: 'Type' }))
  await user.click(await screen.findByRole('option', { name: option }))
}

describe('Group management', () => {
  it('Groups_Leader_OffersNoNewGroup', async () => {
    mockGroupApi({ role: 'Leader' })
    renderGroupsPage()

    expect(await screen.findByRole('heading', { name: 'Villages' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'New village' })).not.toBeInTheDocument()
  })

  it('NewGroup_Create_SendsTrimmedNameStartOfChurchDayAndTypeThenOpensIt', async () => {
    const { created } = mockGroupApi()
    const { user } = renderGroupsPage()

    await user.click(await screen.findByRole('button', { name: 'New village' }))
    const dialog = await screen.findByRole('dialog', { name: 'New village' })
    await user.type(within(dialog).getByLabelText(/Name/), '  Thursday village ')
    await user.clear(within(dialog).getByLabelText(/Starts/))
    await user.type(within(dialog).getByLabelText(/Starts/), '2026-02-01')
    // Retired types can't be given to a new group, so only active ones are offered.
    await user.click(within(dialog).getByRole('combobox', { name: 'Type' }))
    expect(screen.queryByRole('option', { name: /Freshmen/ })).not.toBeInTheDocument()
    await user.click(screen.getByRole('option', { name: 'Young adults' }))
    await user.click(within(dialog).getByRole('button', { name: 'Create village' }))

    expect(await screen.findByText('New group page')).toBeInTheDocument()
    // The group starts when February 1 begins in the church's zone.
    expect(created).toEqual([{ name: 'Thursday village', startsAt: '2026-02-01T06:00:00.000Z', groupTypeId: 't1' }])
  })

  it('NewGroup_NoTypeChosen_SendsNone', async () => {
    const { created } = mockGroupApi()
    const { user } = renderGroupsPage()

    await user.click(await screen.findByRole('button', { name: 'New village' }))
    await user.type(await screen.findByLabelText(/Name/), 'Thursday village')
    await user.click(screen.getByRole('button', { name: 'Create village' }))

    expect(await screen.findByText('New group page')).toBeInTheDocument()
    expect(created[0]).toMatchObject({ groupTypeId: null, startsAt: startOfChurchDay(churchDateOf(new Date(), TIME_ZONE), TIME_ZONE) })
  })

  it('NewGroup_Refused_ShowsTheReasonAndStaysOpen', async () => {
    mockGroupApi({ refuse: () => problem(400, { title: INVALID_INPUT }) })
    const { user } = renderGroupsPage()

    await user.click(await screen.findByRole('button', { name: 'New village' }))
    await user.type(await screen.findByLabelText(/Name/), 'Thursday village')
    await user.click(screen.getByRole('button', { name: 'Create village' }))

    expect(await screen.findByText(INVALID_INPUT)).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'New village' })).toBeInTheDocument()
    expect(screen.getByLabelText(/Name/)).toHaveValue('Thursday village')
  })

  it('NewGroup_DoubleClicked_CreatesOneGroup', async () => {
    const { created } = mockGroupApi()
    const { user } = renderGroupsPage()

    await user.click(await screen.findByRole('button', { name: 'New village' }))
    await user.type(await screen.findByLabelText(/Name/), 'Thursday village')
    // Two clicks in the same tick, before the save can report that it is under way.
    const create = screen.getByRole('button', { name: 'Create village' })
    fireEvent.click(create)
    fireEvent.click(create)

    expect(await screen.findByText('New group page')).toBeInTheDocument()
    expect(created).toHaveLength(1)
  })

  it('GroupPage_Leader_OffersNoEditOrEnd', async () => {
    mockGroupApi({ role: 'Leader' })
    renderGroupPage()

    expect(await screen.findByRole('heading', { name: 'Tuesday village' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'End village' })).not.toBeInTheDocument()
  })

  it('GroupPage_EndedGroup_OffersEditButNotEnd', async () => {
    mockGroupApi({ group: { endsAt: '2025-06-01T05:00:00Z' } })
    renderGroupPage()

    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'End village' })).not.toBeInTheDocument()
  })

  it('EditGroup_RenameAndRetype_KeepsTheStartAndSendsTheVersion', async () => {
    const { edits } = mockGroupApi()
    const { user } = renderGroupPage()

    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit Tuesday village' })
    await user.clear(within(dialog).getByLabelText(/Name/))
    await user.type(within(dialog).getByLabelText(/Name/), 'Wednesday village')
    await chooseType(user, 'Young adults')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('heading', { name: 'Wednesday village' })).toBeInTheDocument()
    expect(screen.getByText('Village · Young adults')).toBeInTheDocument()
    // An unchanged start keeps its exact instant, though 12:00 UTC isn't the start of a day in Chicago.
    expect(edits).toEqual([{ ifMatch: '"v1"', body: { name: 'Wednesday village', startsAt: village.startsAt, groupTypeId: 't1' } }])
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('EditGroup_NewStartDate_StartsWhenThatChurchDayBegins', async () => {
    const { edits } = mockGroupApi()
    const { user } = renderGroupPage()

    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    const starts = await screen.findByLabelText(/Starts/)
    expect(starts).toHaveValue('2025-01-01')
    await user.clear(starts)
    await user.type(starts, '2024-12-01')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(edits).toHaveLength(1))
    expect(edits[0]?.body).toMatchObject({ startsAt: '2024-12-01T06:00:00.000Z' })
  })

  it('EditGroup_GroupWithRetiredType_KeepsOfferingItsOwnTypeOnly', async () => {
    mockGroupApi({ group: { groupTypeId: 't2' } })
    const { user } = renderGroupPage()

    expect(await screen.findByText('Village · Freshmen')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Edit' }))
    await user.click(await screen.findByRole('combobox', { name: 'Type' }))

    expect(screen.getByRole('option', { name: 'Freshmen (retired)' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Seniors/ })).not.toBeInTheDocument()
  })

  it('EditGroup_ChangedElsewhere_SaysSoAndSavesAfterReload', async () => {
    const { edits, changeElsewhere } = mockGroupApi()
    const { user } = renderGroupPage()

    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    changeElsewhere({ name: 'Tuesday evening village' })
    await user.clear(await screen.findByLabelText(/Name/))
    await user.type(screen.getByLabelText(/Name/), 'Wednesday village')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText(/Someone changed this village since you opened it/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reload' }))
    // The form starts again from the group as it is now.
    expect(await screen.findByRole('dialog', { name: 'Edit Tuesday evening village' })).toBeInTheDocument()
    expect(screen.getByLabelText(/Name/)).toHaveValue('Tuesday evening village')
    await user.clear(screen.getByLabelText(/Name/))
    await user.type(screen.getByLabelText(/Name/), 'Wednesday village')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByRole('heading', { name: 'Wednesday village' })).toBeInTheDocument()
    expect(edits.map(edit => edit.ifMatch)).toEqual(['"v1"', '"v2"'])
  })

  it('EndGroup_LastDayChosen_EndsWhenTheNextChurchDayBeginsAndShowsItEnded', async () => {
    const { ends } = mockGroupApi()
    const { user } = renderGroupPage()
    const yesterday = churchDateOf(new Date(Date.now() - 24 * 60 * 60 * 1000), TIME_ZONE)

    await user.click(await screen.findByRole('button', { name: 'End village' }))
    const dialog = await screen.findByRole('dialog', { name: 'End Tuesday village?' })
    // It says the history is kept (UI-GRP-04).
    expect(within(dialog).getByText(/meetings, members and leaders stay as history/)).toBeInTheDocument()
    expect(within(dialog).getByLabelText(/Last day/)).toHaveValue(churchDateOf(new Date(), TIME_ZONE))
    await user.clear(within(dialog).getByLabelText(/Last day/))
    await user.type(within(dialog).getByLabelText(/Last day/), yesterday)
    await user.click(within(dialog).getByRole('button', { name: 'End village' }))

    expect(await screen.findByText('Ended')).toBeInTheDocument()
    expect(ends).toEqual([{ ifMatch: '"v1"', body: { endsAt: startOfChurchDay(nextDate(yesterday), TIME_ZONE) } }])
    expect(screen.queryByRole('button', { name: 'End village' })).not.toBeInTheDocument()
  })

  it('EndGroup_Refused_ShowsTheReasonAndStaysOpen', async () => {
    mockGroupApi({ refuse: () => problem(400, { title: INVALID_INPUT }) })
    const { user } = renderGroupPage()

    await user.click(await screen.findByRole('button', { name: 'End village' }))
    const dialog = await screen.findByRole('dialog', { name: 'End Tuesday village?' })
    await user.click(within(dialog).getByRole('button', { name: 'End village' }))

    expect(await within(dialog).findByText(INVALID_INPUT)).toBeInTheDocument()
    expect(screen.queryByText('Ended')).not.toBeInTheDocument()
  })

  it('EndGroup_DoubleClicked_SendsOneEnd', async () => {
    const { ends } = mockGroupApi()
    const { user } = renderGroupPage()

    await user.click(await screen.findByRole('button', { name: 'End village' }))
    const dialog = await screen.findByRole('dialog', { name: 'End Tuesday village?' })
    const end = within(dialog).getByRole('button', { name: 'End village' })
    fireEvent.click(end)
    fireEvent.click(end)

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(ends).toHaveLength(1)
    expect(screen.queryByText(/Someone changed this village/)).not.toBeInTheDocument()
  })
})
