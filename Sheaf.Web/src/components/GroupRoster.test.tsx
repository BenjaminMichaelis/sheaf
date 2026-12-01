import { Route, Routes } from 'react-router-dom'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { components } from '@/api/schema'
import GroupMeetings from '@/pages/GroupMeetings'
import { json, mockApi, renderApp, signedInUser, type ChurchRole } from '@/test/renderApp'
import { churchDateOf, formatChurchDate, nextDate, startOfChurchDay } from '@/utils/dates'

type Group = components['schemas']['GroupResponse']

type Assignment = components['schemas']['AssignmentResponse']

type ProblemDetails = components['schemas']['HttpValidationProblemDetails']

type User = ReturnType<typeof renderApp>['user']

const TIME_ZONE = 'America/Chicago'
const settings = { name: 'Church 1', timeZoneId: TIME_ZONE, groupLabel: 'Village', groupLabelPlural: 'Villages' }
const village: Group = { id: 'g1', name: 'Tuesday village', startsAt: '2025-01-01T06:00:00Z', endsAt: null, groupTypeId: null, groupTypeName: null, version: 'v1' }
const zoe = { id: 'p-zoe', name: 'Zoe Visitor', householdLabel: null, groups: null, inHousehold: false }

const lena: Assignment = { id: 'a1', personId: 'p-lena', personName: 'Lena Leader', role: 'Leader', startsAt: '2025-01-01T06:00:00Z', endsAt: null }
const max: Assignment = { id: 'a2', personId: 'p-max', personName: 'Max Member', role: 'Member', startsAt: '2025-02-01T06:00:00Z', endsAt: null }
const pat: Assignment = { id: 'a3', personId: 'p-pat', personName: 'Pat Past', role: 'Member', startsAt: '2025-01-01T06:00:00Z', endsAt: '2025-06-01T05:00:00Z' }

/** The API's titles (TrackerEndpoints). */
const INVALID_INPUT = 'Invalid tracker input.'
const CONFLICT = 'The resource changed or the group has ended.'
const NOT_FOUND = 'The tracker resource was not found.'

const problem = (status: number, title: string) =>
  new Response(JSON.stringify({ status, title } satisfies ProblemDetails), { status, headers: { 'content-type': 'application/problem+json' } })

const day = (instant: string) => formatChurchDate(instant, TIME_ZONE)

/** An instant as a number, so instants written differently (with or without milliseconds) compare as the API does. */
const at = (instant: string) => Date.parse(instant)
const today = () => churchDateOf(new Date(), TIME_ZONE)

interface ApiOptions {
  role?: ChurchRole
  group?: Partial<Group>
  assignments?: Assignment[]
  /** People the caller may add, as the API's TrackerScope.People decides; Staff may add anyone. */
  addable?: string[]
  /** Reading the roster fails until the returned function is called. */
  failReads?: boolean
  /** After a change, reading the roster waits until released, as on a slow connection. */
  slowRefresh?: boolean
  /** Adding someone waits to answer until released, as on a slow connection. */
  slowAdd?: boolean
}

/** A stand-in that keeps the group's assignments and applies the API's rules for changing them (AssignmentService). */
function mockRosterApi({ role = 'Staff', group = {}, assignments = [lena, max, pat], addable, failReads = false, slowRefresh = false, slowAdd = false }: ApiOptions = {}) {
  let stored = [...assignments]
  let currentGroup = { ...village, ...group }
  let readsFail = failReads
  const sent: { path: string; body: unknown }[] = []
  let ids = 10
  let versions = 1
  const groupEdits: (string | null)[] = []

  // As the API does, every roster change gives the group a new version, which a later edit of the group must send.
  const bumpVersion = () => {
    versions += 1
    currentGroup = { ...currentGroup, version: `v${versions}` }
  }

  let release = () => {}
  const held = new Promise<void>(resolve => (release = resolve))
  let releaseAdd = () => {}
  const addHeld = new Promise<void>(resolve => (releaseAdd = resolve))

  const listed = async (assignmentRole: Assignment['role']) => {
    if (slowRefresh && sent.length > 0) await held

    return readsFail
      ? problem(503, 'Unavailable.')
      : json({ items: stored.filter(a => a.role === assignmentRole).sort((a, b) => at(a.startsAt) - at(b.startsAt)), nextOffset: null })
  }

  const add = (assignmentRole: Assignment['role']) => async (request: Request) => {
    const body: { personId: string; startsAt: string } = await request.json()
    sent.push({ path: new URL(request.url).pathname, body })

    if (slowAdd) await addHeld

    if (currentGroup.endsAt !== null) return problem(409, CONFLICT)

    if (at(body.startsAt) < at(currentGroup.startsAt)) return problem(400, INVALID_INPUT)

    if (role !== 'Staff' && role !== 'Admin' && !(addable ?? []).includes(body.personId)) return problem(404, NOT_FOUND)

    if (stored.some(a => a.personId === body.personId && (a.endsAt === null || at(a.endsAt) > at(body.startsAt)))) return problem(409, CONFLICT)

    ids += 1
    const created: Assignment = { id: `a${ids}`, personId: body.personId, personName: zoe.name, role: assignmentRole, startsAt: body.startsAt, endsAt: null }
    stored = [...stored, created]
    routesFor(created)
    bumpVersion()

    return json(created, 201)
  }

  const end = (a: Assignment) => async (request: Request) => {
    const body: { endsAt: string } = await request.json()
    sent.push({ path: new URL(request.url).pathname, body })
    // Ended under its role's path only, as the API finds it by id and role.
    const current = stored.find(s => s.id === a.id && s.role === a.role)

    if (!current) return problem(404, NOT_FOUND)

    if ((currentGroup.endsAt !== null && at(body.endsAt) > at(currentGroup.endsAt)) || current.endsAt !== null || at(body.endsAt) < at(current.startsAt))
      return problem(400, INVALID_INPUT)

    const ended = { ...current, endsAt: body.endsAt }
    stored = stored.map(s => (s.id === a.id ? ended : s))
    bumpVersion()

    return json(ended)
  }

  const changeRole = (a: Assignment) => async (request: Request) => {
    const body: { role: Assignment['role']; startsAt: string } = await request.json()
    sent.push({ path: new URL(request.url).pathname, body })
    const current = stored.find(s => s.id === a.id)

    if (!current) return problem(404, NOT_FOUND)

    if (currentGroup.endsAt !== null) return problem(409, CONFLICT)

    if (body.role === current.role || current.endsAt !== null || at(body.startsAt) < at(current.startsAt)) return problem(400, INVALID_INPUT)

    // From the day they started, the role simply changes; later, the old stint ends and a new one begins.
    if (at(body.startsAt) === at(current.startsAt)) {
      const changed = { ...current, role: body.role }
      stored = stored.map(s => (s.id === a.id ? changed : s))
      bumpVersion()

      return json(changed)
    }

    ids += 1
    const next: Assignment = { ...current, id: `a${ids}`, role: body.role, startsAt: body.startsAt, endsAt: null }
    stored = [...stored.map(s => (s.id === a.id ? { ...s, endsAt: body.startsAt } : s)), next]
    routesFor(next)
    bumpVersion()

    return json(next)
  }

  const routes: Parameters<typeof mockApi>[0] = {
    'GET /api/auth/user': () => json(signedInUser(role)),
    'GET /api/church/settings': () => json(settings),
    'GET /api/church/groups/g1': () => json(currentGroup),
    'GET /api/church/groups/g1/sessions': () => json({ items: [], nextOffset: null }),
    'GET /api/church/groups/g1/members': () => listed('Member'),
    'GET /api/church/groups/g1/leaders': () => listed('Leader'),
    'GET /api/church/people/lookup': () => json([zoe]),
    'POST /api/church/groups/g1/members': add('Member'),
    'POST /api/church/groups/g1/leaders': add('Leader'),
    'GET /api/church/group-types': () => json({ items: [], nextOffset: null }),
    'PUT /api/church/groups/g1': async request => {
      const ifMatch = request.headers.get('If-Match')
      groupEdits.push(ifMatch)

      return ifMatch === `"${currentGroup.version}"` ? json(currentGroup) : problem(412, 'The resource changed since it was read. Reload it and retry.')
    },
  }

  // Each stint can be ended under its role's path, or have its role changed; one changed in place answers under both.
  function routesFor(a: Assignment) {
    for (const path of ['leaders', 'members']) routes[`POST /api/church/groups/g1/${path}/${a.id}/end`] = end({ ...a, role: path === 'leaders' ? 'Leader' : 'Member' })

    routes[`POST /api/church/groups/g1/assignments/${a.id}/role`] = changeRole(a)
  }

  assignments.forEach(routesFor)
  mockApi(routes)

  /** The group is deleted, or out of the caller's reach, from now on. */
  const removeGroup = () => {
    routes['GET /api/church/groups/g1'] = () => problem(404, NOT_FOUND)

    for (const key of Object.keys(routes)) if (key.startsWith('POST ')) routes[key] = () => problem(404, NOT_FOUND)
  }

  /** Another Staff member ends the group meanwhile. */
  const endGroupElsewhere = (endsAt: string) => {
    currentGroup = { ...currentGroup, endsAt, version: 'v2' }
  }

  const fixReads = () => {
    readsFail = false
  }

  /** Someone else changes a stint's role from its first day meanwhile, so it no longer exists under its old role. */
  const changeRoleElsewhere = (id: string, newRole: Assignment['role']) => {
    stored = stored.map(s => (s.id === id ? { ...s, role: newRole } : s))
  }

  /** Someone else records the end of a stint meanwhile. */
  const endStintElsewhere = (id: string, endsAt: string) => {
    stored = stored.map(s => (s.id === id ? { ...s, endsAt } : s))
  }

  return { sent, groupEdits, endGroupElsewhere, fixReads, endStintElsewhere, changeRoleElsewhere, removeGroup, releaseRefresh: () => release(), releaseAdd: () => releaseAdd() }
}

function renderGroupPage() {
  return renderApp(
    <Routes>
      <Route path="/groups/:groupId" element={<GroupMeetings />} />
    </Routes>,
    '/groups/g1',
  )
}

const list = (name: string) => screen.findByRole('list', { name })

/** Finds Zoe with the name search and picks her. */
async function pickZoe(user: User) {
  await user.type(await screen.findByRole('combobox', { name: 'Add someone to this village' }), 'Zoe')
  await user.click(await screen.findByRole('option', { name: /^Zoe Visitor/ }))
}

/** Opens a row's action, sets the dialog's date, and saves. */
async function saveWithDate(user: User, button: string | null, label: RegExp, date?: string) {
  if (button !== null) await user.click(await screen.findByRole('button', { name: button }))

  const dialog = await screen.findByRole('dialog')

  if (date !== undefined) {
    await user.clear(within(dialog).getByLabelText(label))
    await user.type(within(dialog).getByLabelText(label), date)
  }

  await user.click(within(dialog).getByRole('button', { name: /^(Save|Add)$/ }))

  return dialog
}

describe('GroupRoster', () => {
  it('GroupRoster_CurrentAndPastPeople_ListsEachWithDatesLinkingToThem', async () => {
    const later: Assignment = { ...max, id: 'a4', personId: 'p-new', personName: 'Nia New', startsAt: '2099-01-01T06:00:00Z' }
    const pastLeader: Assignment = { ...lena, id: 'a5', personId: 'p-ola', personName: 'Ola Old', endsAt: '2025-03-01T06:00:00Z' }
    mockRosterApi({ assignments: [lena, max, pat, later, pastLeader] })
    renderGroupPage()

    const leaders = await list('Leaders')
    expect(within(leaders).getByRole('link', { name: 'Lena Leader' })).toHaveAttribute('href', '/people/p-lena')
    expect(within(leaders).getByText(`Since ${day(lena.startsAt)}`)).toBeInTheDocument()
    const members = await list('Members')
    expect(within(members).getByText('Max Member')).toBeInTheDocument()
    // Someone added to start later is listed with when they start.
    expect(within(members).getByText(`Starts ${day(later.startsAt)}`)).toBeInTheDocument()
    // Those who left stay as history with their role and last day, the most recent first (UI-GRP-06).
    const past = await list('Past')
    expect(within(past).getAllByRole('link').map(link => link.textContent)).toEqual(['Pat Past', 'Ola Old'])
    expect(within(past).getByText(`Member since ${day(pat.startsAt)}, last day ${day('2025-05-31T12:00:00Z')}`)).toBeInTheDocument()
    expect(within(past).getByText(`Leader since ${day(lena.startsAt)}, last day ${day('2025-02-28T12:00:00Z')}`)).toBeInTheDocument()
  })

  it('GroupRoster_GroupEnded_ListsEveryoneAsPastUpToItsLastDayWithNoChanges', async () => {
    mockRosterApi({ group: { endsAt: '2025-09-01T05:00:00Z' } })
    renderGroupPage()

    // Ending a group leaves people's assignments open; their time in it ends with it.
    const past = await list('Past')
    expect(within(past).getByText(`Leader since ${day(lena.startsAt)}, last day ${day('2025-08-31T12:00:00Z')}`)).toBeInTheDocument()
    expect(within(past).getByText('Max Member')).toBeInTheDocument()
    expect(screen.getByText('No leaders.')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Add someone to this village' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^(Left|Stepped down|Make)/ })).not.toBeInTheDocument()
  })

  it('GroupRoster_GroupEndingLater_RecordsLeavesUpToItsLastDayButAddsNoOne', async () => {
    const { sent } = mockRosterApi({ group: { endsAt: '2099-06-01T05:00:00Z' } })
    const { user } = renderGroupPage()

    expect(await screen.findByRole('button', { name: 'Left: Max Member' })).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Add someone to this village' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Make leader: Max Member' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Left: Max Member' }))

    expect(within(await screen.findByRole('dialog')).getByLabelText(/Last day/)).toHaveAttribute('max', '2099-05-31')
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(sent).toHaveLength(1))
  })

  it.each(['Staff', 'Admin'] as const)('GroupRoster_%s_ManagesLeadersAndMembers', async role => {
    mockRosterApi({ role })
    renderGroupPage()

    expect(await screen.findByRole('button', { name: 'Make member: Lena Leader' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Stepped down: Lena Leader' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Make leader: Max Member' })).toBeInTheDocument()
    expect(screen.queryByText(/You can add people who are already in one of your villages/)).not.toBeInTheDocument()
  })

  it('GroupRoster_Leader_ManagesMembersOnlyAndIsToldWhoTheyCanAdd', async () => {
    mockRosterApi({ role: 'Leader' })
    renderGroupPage()

    expect(await screen.findByRole('button', { name: 'Left: Max Member' })).toBeInTheDocument()
    // Read out with the search box, as its description.
    expect(screen.getByRole('combobox', { name: 'Add someone to this village' })).toHaveAccessibleDescription('You can add people who are already in one of your villages.')
    expect(screen.queryByRole('button', { name: 'Make leader: Max Member' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Lena Leader/ })).not.toBeInTheDocument()
  })

  it('GroupRoster_RosterFailsToLoad_RetriesBothLists', async () => {
    const { fixReads } = mockRosterApi({ failReads: true })
    const { user } = renderGroupPage()

    const alert = await screen.findByText('Unavailable.')
    fixReads()
    await user.click(within(alert.closest('[role="alert"]') ?? alert).getByRole('button', { name: 'Retry' }))

    expect(within(await list('Leaders')).getByText('Lena Leader')).toBeInTheDocument()
    expect(within(await list('Members')).getByText('Max Member')).toBeInTheDocument()
  })

  it('AddPerson_StaffAddsALeader_SendsStartOfTheirFirstDayAndFocusesTheSearch', async () => {
    const { sent } = mockRosterApi()
    const { user } = renderGroupPage()

    await pickZoe(user)
    const dialog = await screen.findByRole('dialog', { name: 'Add Zoe Visitor' })
    await user.click(within(dialog).getByRole('combobox', { name: 'As' }))
    await user.click(await screen.findByRole('option', { name: 'Leader' }))
    await user.clear(within(dialog).getByLabelText(/Joined/))
    await user.type(within(dialog).getByLabelText(/Joined/), '2026-03-01')
    await user.click(within(dialog).getByRole('button', { name: 'Add' }))

    expect(await within(await list('Leaders')).findByText('Zoe Visitor')).toBeInTheDocument()
    expect(sent).toEqual([{ path: '/api/church/groups/g1/leaders', body: { personId: 'p-zoe', startsAt: startOfChurchDay('2026-03-01', TIME_ZONE) } }])
    expect(screen.getByText('Zoe Visitor added as a leader.')).toBeInTheDocument()
    // Ready for the next person.
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Add someone to this village' })).toHaveFocus())
  })

  it('AddPerson_LeaderAddsSomeoneFromTheirGroups_AddsThemAsAMemberWithNoRoleChoice', async () => {
    const { sent } = mockRosterApi({ role: 'Leader', addable: [zoe.id] })
    const { user } = renderGroupPage()

    await pickZoe(user)
    const dialog = await screen.findByRole('dialog', { name: 'Add Zoe Visitor' })
    expect(within(dialog).queryByRole('combobox', { name: 'As' })).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Add' }))

    expect(await within(await list('Members')).findByText('Zoe Visitor')).toBeInTheDocument()
    expect(sent).toEqual([{ path: '/api/church/groups/g1/members', body: { personId: 'p-zoe', startsAt: startOfChurchDay(today(), TIME_ZONE) } }])
  })

  it('AddPerson_LeaderAddsSomeoneOutsideTheirGroups_SaysWhoTheyCanAdd', async () => {
    mockRosterApi({ role: 'Leader' })
    const { user } = renderGroupPage()

    await pickZoe(user)
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Add' }))

    expect(await screen.findByText('You can add only people already in one of your villages. Staff can add anyone.')).toBeInTheDocument()
  })

  it('AddPerson_SomeoneWhoLeftAddedBackTooEarly_SaysWhenTheyLeft', async () => {
    mockRosterApi({ assignments: [lena, { ...pat, personId: zoe.id, personName: zoe.name }] })
    const { user } = renderGroupPage()

    await pickZoe(user)
    const dialog = await screen.findByRole('dialog')
    await user.clear(within(dialog).getByLabelText(/Joined/))
    await user.type(within(dialog).getByLabelText(/Joined/), '2025-03-01')
    await user.click(within(dialog).getByRole('button', { name: 'Add' }))

    expect(await screen.findByText(`Zoe Visitor was in this village until ${day('2025-05-31T12:00:00Z')}. Pick a day after that.`)).toBeInTheDocument()
  })

  it('AddPerson_GroupEndedElsewhere_SaysSoAndStopsOfferingAdds', async () => {
    const { endGroupElsewhere } = mockRosterApi()
    const { user } = renderGroupPage()

    await pickZoe(user)
    endGroupElsewhere('2099-06-01T05:00:00Z')
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Add' }))

    expect(await screen.findByText("Zoe Visitor can't be added: this village has ended.")).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // The page now shows the end, so adding is no longer offered.
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'Add someone to this village' })).not.toBeInTheDocument())
    expect(screen.getByText(/^Last day: /)).toBeInTheDocument()
  })

  it('AddPerson_SomeoneWhoLeftAddedBackTheDayAfter_AddsThem', async () => {
    const { sent } = mockRosterApi({ assignments: [lena, { ...pat, personId: zoe.id, personName: zoe.name }] })
    const { user } = renderGroupPage()

    await pickZoe(user)
    // Their last day was May 31, so June 1 is free.
    await saveWithDate(user, null, /Joined/, '2025-06-01')

    expect(await within(await list('Members')).findByText('Zoe Visitor')).toBeInTheDocument()
    expect(sent).toHaveLength(1)
  })

  it('AddPerson_SomeoneInItNowWithEarlierTimeToo_SaysTheyreAlreadyIn', async () => {
    mockRosterApi({
      assignments: [
        { ...pat, id: 'a6', personId: zoe.id, personName: zoe.name, role: 'Leader', endsAt: '2025-03-01T06:00:00Z' },
        { ...max, id: 'a7', personId: zoe.id, personName: zoe.name, startsAt: '2025-03-01T06:00:00Z' },
      ],
    })

    const { user } = renderGroupPage()

    await pickZoe(user)
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Add' }))

    expect(await screen.findByText('Zoe Visitor is already in this village. To change their role, use the buttons beside their name.')).toBeInTheDocument()
  })

  it('AddPerson_SomeoneLeavingLaterAddedBackToday_SaysTheirLastDay', async () => {
    mockRosterApi({ assignments: [lena, { ...max, personId: zoe.id, personName: zoe.name, endsAt: '2099-01-01T06:00:00Z' }] })
    const { user } = renderGroupPage()

    await pickZoe(user)
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Add' }))

    // Their stint already has an end, so no buttons beside their name can help: a later start can.
    expect(await screen.findByText(`Zoe Visitor is in this village until ${day('2098-12-31T12:00:00Z')}. Pick a day after that.`)).toBeInTheDocument()
  })

  it('AddPerson_SomeoneWithTwoEndedStintsAddedBackToday_SaysTheLatestLastDay', async () => {
    mockRosterApi({
      assignments: [
        lena,
        { ...pat, personId: zoe.id, personName: zoe.name },
        { ...max, id: 'a8', personId: zoe.id, personName: zoe.name, startsAt: '2025-06-01T05:00:00Z', endsAt: '2099-01-01T06:00:00Z' },
      ],
    })

    const { user } = renderGroupPage()

    await pickZoe(user)
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Add' }))

    expect(await screen.findByText(`Zoe Visitor is in this village until ${day('2098-12-31T12:00:00Z')}. Pick a day after that.`)).toBeInTheDocument()
  })

  it('AddPerson_SomeoneStartingLaterAddedAgain_SaysTheyreAlreadyIn', async () => {
    mockRosterApi({ assignments: [lena, { ...max, personId: zoe.id, personName: zoe.name, startsAt: '2099-01-01T06:00:00Z' }] })
    const { user } = renderGroupPage()

    await pickZoe(user)
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Add' }))

    expect(await screen.findByText('Zoe Visitor is already in this village. To change their role, use the buttons beside their name.')).toBeInTheDocument()
  })

  it('RosterChange_ThenEditTheGroup_SendsItsNewVersion', async () => {
    const { groupEdits } = mockRosterApi()
    const { user } = renderGroupPage()

    await saveWithDate(user, 'Left: Max Member', /Last day/, '2025-03-01')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // The roster change gave the group a new version, which the page picks up, so editing it isn't refused.
    await waitFor(async () => {
      await user.click(screen.getByRole('button', { name: 'Edit' }))
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }))
      await waitFor(() => expect(groupEdits.length).toBeGreaterThan(0))
    })

    expect(groupEdits[groupEdits.length - 1]).toBe('"v2"')
  })

  it('AddPerson_StaffRefused404_SaysItChanged', async () => {
    const { removeGroup } = mockRosterApi()
    const { user } = renderGroupPage()

    await pickZoe(user)
    removeGroup()
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Add' }))

    // Since the group is gone, the page is cleared and says so.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await screen.findByText(NOT_FOUND)).toBeInTheDocument()
  })

  it('AddPerson_DoubleClicked_AddsOnce', async () => {
    const { sent } = mockRosterApi()
    const { user } = renderGroupPage()

    await pickZoe(user)
    const add = within(await screen.findByRole('dialog')).getByRole('button', { name: 'Add' })
    fireEvent.click(add)
    fireEvent.click(add)

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(sent).toHaveLength(1)
  })

  it('AddPerson_EscapeWhileSaving_StaysOpenUntilSaved', async () => {
    const { sent, releaseAdd } = mockRosterApi({ slowAdd: true })
    const { user } = renderGroupPage()

    await pickZoe(user)
    const dialog = await screen.findByRole('dialog', { name: 'Add Zoe Visitor' })
    await user.click(within(dialog).getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    await user.keyboard('{Escape}')

    expect(screen.getByRole('dialog', { name: 'Add Zoe Visitor' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled()
    expect(within(dialog).getByLabelText(/Joined/)).toBeDisabled()
    releaseAdd()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await within(await list('Members')).findByText('Zoe Visitor')).toBeInTheDocument()
  })

  it.each([
    ['member', 'Left: Max Member', '/api/church/groups/g1/members/a2/end', 'Max Member'],
    ['leader', 'Stepped down: Lena Leader', '/api/church/groups/g1/leaders/a1/end', 'Lena Leader'],
  ])('EndStint_A%sWithAPastLastDay_EndsWhenTheNextDayBeginsAndMovesThemToPast', async (_, button, path, name) => {
    const { sent } = mockRosterApi()
    const { user } = renderGroupPage()

    await saveWithDate(user, button, /Last day/, '2025-03-01')

    expect(await within(await list('Past')).findByText(name)).toBeInTheDocument()
    expect(sent).toEqual([{ path, body: { endsAt: startOfChurchDay(nextDate('2025-03-01'), TIME_ZONE) } }])
    expect(screen.getByText(`${name}'s last day recorded.`)).toBeInTheDocument()
    // Their row has moved to Past, so focus goes to the section.
    await waitFor(() => expect(screen.getByRole('heading', { name: 'People' })).toHaveFocus())
  })

  it('EndStint_LastDayToday_StaysListedWithNoMoreActionsAndFocusesTheSection', async () => {
    mockRosterApi()
    const { user } = renderGroupPage()

    await saveWithDate(user, 'Left: Max Member', /Last day/)

    // They are a member until today is over, showing when their time ends; nothing more can change on that stint.
    expect(await within(await list('Members')).findByText(new RegExp(`last day ${day(startOfChurchDay(today(), TIME_ZONE))}$`))).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Left: Max Member' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Make leader: Max Member' })).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('heading', { name: 'People' })).toHaveFocus())
  })

  it('EndStint_EndedElsewhereMeanwhile_SaysWhatToCheckAndShowsTheList', async () => {
    const { endStintElsewhere } = mockRosterApi()
    const { user } = renderGroupPage()

    await user.click(await screen.findByRole('button', { name: 'Left: Max Member' }))
    endStintElsewhere('a2', '2025-03-01T06:00:00Z')
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }))

    expect(await screen.findByText("Pick a day on or after they joined, and no later than the village's last day.")).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    // The page was refreshed, so it shows their time as already over.
    expect(await within(await list('Past')).findByText('Max Member')).toBeInTheDocument()
  })

  it('EndStint_RoleChangedElsewhereMeanwhile_SaysItChangedAndShowsTheList', async () => {
    const { changeRoleElsewhere } = mockRosterApi()
    const { user } = renderGroupPage()

    await user.click(await screen.findByRole('button', { name: 'Left: Max Member' }))
    changeRoleElsewhere('a2', 'Leader')
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('This has changed since it was shown.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await within(await list('Leaders')).findByText('Max Member')).toBeInTheDocument()
  })

  it('EndStint_RefusedThenReopened_ShowsNoOldReason', async () => {
    const { endStintElsewhere } = mockRosterApi({ group: { endsAt: '2099-06-01T05:00:00Z' } })
    const { user } = renderGroupPage()

    await user.click(await screen.findByRole('button', { name: 'Stepped down: Lena Leader' }))
    endStintElsewhere('a1', '2099-03-01T06:00:00Z')
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/Pick a day on or after they joined/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'Left: Max Member' }))

    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(screen.queryByText(/Pick a day on or after they joined/)).not.toBeInTheDocument()
  })

  it('ChangeRole_MemberMadeALeader_MovesThemToLeadersKeepingTheirTimeAsAMember', async () => {
    const { sent } = mockRosterApi()
    const { user } = renderGroupPage()

    await saveWithDate(user, 'Make leader: Max Member', /From/, '2025-04-01')

    expect(await within(await list('Leaders')).findByText('Max Member')).toBeInTheDocument()
    expect(sent).toEqual([{ path: '/api/church/groups/g1/assignments/a2/role', body: { role: 'Leader', startsAt: startOfChurchDay('2025-04-01', TIME_ZONE) } }])
    // Their time as a member is kept as history.
    expect(within(await list('Past')).getByText('Max Member')).toBeInTheDocument()
    expect(screen.getByText('Max Member is now a leader.')).toBeInTheDocument()
  })

  it('ChangeRole_FromTheDayTheyStarted_ChangesTheRoleWithNoPastStint', async () => {
    mockRosterApi({ assignments: [lena, max] })
    const { user } = renderGroupPage()

    await saveWithDate(user, 'Make leader: Max Member', /From/, '2025-02-01')

    expect(await within(await list('Leaders')).findByText('Max Member')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Past' })).not.toBeInTheDocument()
  })

  it('ChangeRole_GroupEndedMeanwhile_SaysRolesCantChange', async () => {
    const { endGroupElsewhere } = mockRosterApi()
    const { user } = renderGroupPage()

    await user.click(await screen.findByRole('button', { name: 'Make leader: Max Member' }))
    endGroupElsewhere('2099-06-01T05:00:00Z')
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }))

    expect(await screen.findByText("This village has ended, so roles can't change.")).toBeInTheDocument()
  })

  it('ChangeRole_LeaderMadeAMember_MovesThemToMembers', async () => {
    const { sent } = mockRosterApi()
    const { user } = renderGroupPage()

    await saveWithDate(user, 'Make member: Lena Leader', /From/, '2025-04-01')

    expect(await within(await list('Members')).findByText('Lena Leader')).toBeInTheDocument()
    expect(sent[0]?.body).toEqual({ role: 'Member', startsAt: startOfChurchDay('2025-04-01', TIME_ZONE) })
    expect(within(await list('Past')).getByText(/^Leader since /)).toBeInTheDocument()
  })

  it('RosterDialog_StintStartingLater_DefaultsToAndCannotPrecedeItsStart', async () => {
    mockRosterApi({ assignments: [lena, { ...max, startsAt: startOfChurchDay('2099-02-01', TIME_ZONE) }] })
    const { user } = renderGroupPage()

    await user.click(await screen.findByRole('button', { name: 'Left: Max Member' }))
    const lastDay = within(await screen.findByRole('dialog')).getByLabelText(/Last day/)

    expect(lastDay).toHaveValue('2099-02-01')
    expect(lastDay).toHaveAttribute('min', '2099-02-01')
  })

  it('RosterDialog_SlowRefreshAfterSaving_StaysOpenUntilTheListShowsIt', async () => {
    const { sent, releaseRefresh } = mockRosterApi({ slowRefresh: true })
    const { user } = renderGroupPage()

    await saveWithDate(user, 'Make leader: Max Member', /From/, '2025-04-01')
    await waitFor(() => expect(sent).toHaveLength(1))

    // Until the lists show the change, the dialog stays, so focus never goes to a row that is about to move.
    await expect(screen.findByText('Max Member is now a leader.', {}, { timeout: 500 })).rejects.toThrow()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    releaseRefresh()

    expect(await within(await list('Leaders')).findByText('Max Member')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('heading', { name: 'People' })).toHaveFocus())
  })

  it('RosterDialog_Cancelled_ReturnsFocusToTheButtonUsed', async () => {
    mockRosterApi()
    const { user } = renderGroupPage()

    await user.click(await screen.findByRole('button', { name: 'Left: Max Member' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Left: Max Member' })).toHaveFocus())
  })
})
