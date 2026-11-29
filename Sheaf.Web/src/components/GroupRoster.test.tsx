import { Route, Routes } from 'react-router-dom'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { components } from '@/api/schema'
import GroupMeetings from '@/pages/GroupMeetings'
import Groups from '@/pages/Groups'
import { json, mockApi, renderApp, signedInUser, type ChurchRole } from '@/test/renderApp'
import { churchDateOf, formatChurchDate, nextDate, startOfChurchDay } from '@/utils/dates'

type Group = components['schemas']['GroupResponse']

type Assignment = components['schemas']['AssignmentResponse']

type ProblemDetails = components['schemas']['HttpValidationProblemDetails']

const TIME_ZONE = 'America/Chicago'
const settings = { name: 'Church 1', timeZoneId: TIME_ZONE, groupLabel: 'Village', groupLabelPlural: 'Villages' }
const village: Group = { id: 'g1', name: 'Tuesday village', startsAt: '2025-01-01T06:00:00Z', endsAt: null, groupTypeId: null, version: 'v1' }
const zoe = { id: 'p-zoe', name: 'Zoe Visitor', householdLabel: null, groups: null, inHousehold: false }

const lena: Assignment = { id: 'a1', personId: 'p-lena', personName: 'Lena Leader', role: 'Leader', startsAt: '2025-01-01T06:00:00Z', endsAt: null }
const max: Assignment = { id: 'a2', personId: 'p-max', personName: 'Max Member', role: 'Member', startsAt: '2025-02-01T06:00:00Z', endsAt: null }
const pat: Assignment = { id: 'a3', personId: 'p-pat', personName: 'Pat Past', role: 'Member', startsAt: '2025-01-01T06:00:00Z', endsAt: '2025-06-01T05:00:00Z' }

const problem = (status: number, body: ProblemDetails) =>
  new Response(JSON.stringify({ status, ...body }), { status, headers: { 'content-type': 'application/problem+json' } })

const day = (instant: string) => formatChurchDate(instant, TIME_ZONE)
const today = () => churchDateOf(new Date(), TIME_ZONE)

interface ApiOptions {
  role?: ChurchRole
  group?: Partial<Group>
  assignments?: Assignment[]
  /** Answers an add, end or role change instead of saving it, to model a refusal. */
  refuse?: () => Response
}

/** A stand-in that keeps the group's assignments and changes them as the API does. */
function mockRosterApi({ role = 'Staff', group = {}, assignments = [lena, max, pat], refuse }: ApiOptions = {}) {
  let stored = [...assignments]
  const sent: { path: string; body: unknown }[] = []
  let ids = 10

  const listed = (assignmentRole: Assignment['role']) =>
    json({ items: stored.filter(a => a.role === assignmentRole).sort((a, b) => a.startsAt.localeCompare(b.startsAt)), nextOffset: null })

  const write = (apply: (body: { personId: string; startsAt: string; endsAt: string; role: Assignment['role'] }, path: string) => Assignment) =>
    async (request: Request) => {
      const body = await request.json()
      const path = new URL(request.url).pathname
      sent.push({ path, body })

      if (refuse) return refuse()

      return json(apply(body, path), path.endsWith('/members') || path.endsWith('/leaders') ? 201 : 200)
    }

  const add = (assignmentRole: Assignment['role']) =>
    write(body => {
      ids += 1
      const person = body.personId === zoe.id ? zoe.name : body.personId
      const created: Assignment = { id: `a${ids}`, personId: body.personId, personName: person, role: assignmentRole, startsAt: body.startsAt, endsAt: null }
      stored = [...stored, created]

      return created
    })

  const end = (id: string) =>
    write(body => {
      const ended = { ...(stored.find(a => a.id === id) ?? lena), endsAt: body.endsAt }
      stored = stored.map(a => (a.id === id ? ended : a))

      return ended
    })

  const changeRole = (id: string) =>
    write(body => {
      const current = stored.find(a => a.id === id) ?? lena
      ids += 1
      const next: Assignment = { ...current, id: `a${ids}`, role: body.role, startsAt: body.startsAt, endsAt: null }
      stored = [...stored.map(a => (a.id === id ? { ...a, endsAt: body.startsAt } : a)), next]

      return next
    })

  mockApi({
    'GET /api/auth/user': () => json(signedInUser(role)),
    'GET /api/church/settings': () => json(settings),
    'GET /api/church/groups/g1': () => json({ ...village, ...group }),
    'GET /api/church/groups/g1/sessions': () => json({ items: [], nextOffset: null }),
    'GET /api/church/groups/g1/members': () => listed('Member'),
    'GET /api/church/groups/g1/leaders': () => listed('Leader'),
    'GET /api/church/people/lookup': () => json([zoe]),
    'POST /api/church/groups/g1/members': add('Member'),
    'POST /api/church/groups/g1/leaders': add('Leader'),
    'POST /api/church/groups/g1/members/a2/end': end('a2'),
    'POST /api/church/groups/g1/leaders/a1/end': end('a1'),
    'POST /api/church/groups/g1/assignments/a2/role': changeRole('a2'),
    'POST /api/church/groups/g1/assignments/a1/role': changeRole('a1'),
  })

  return { sent }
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
async function pickZoe(user: ReturnType<typeof renderApp>['user']) {
  await user.type(await screen.findByRole('combobox', { name: 'Add someone to this village' }), 'Zoe')
  await user.click(await screen.findByRole('option', { name: /^Zoe Visitor/ }))
}

describe('GroupRoster', () => {
  it('GroupRoster_CurrentAndPastPeople_ListsEachWithDatesLinkingToThem', async () => {
    mockRosterApi({ assignments: [lena, max, pat, { ...max, id: 'a4', personId: 'p-new', personName: 'Nia New', startsAt: '2099-01-01T06:00:00Z' }] })
    renderGroupPage()

    const leaders = await list('Leaders')
    expect(within(leaders).getByRole('link', { name: 'Lena Leader' })).toHaveAttribute('href', '/people/p-lena')
    expect(within(leaders).getByText(`Since ${day(lena.startsAt)}`)).toBeInTheDocument()
    const members = await list('Members')
    expect(within(members).getByText('Max Member')).toBeInTheDocument()
    // Someone added to start later is listed with when they start.
    expect(within(members).getByText(`Starts ${day('2099-01-01T06:00:00Z')}`)).toBeInTheDocument()
    // Those who left stay as history with their role and last day (UI-GRP-06).
    const past = await list('Past')
    expect(within(past).getByText('Pat Past')).toBeInTheDocument()
    expect(within(past).getByText(`Member, Since ${day(pat.startsAt)}, last day ${day('2025-05-31T12:00:00Z')}`)).toBeInTheDocument()
    expect(within(members).queryByText('Pat Past')).not.toBeInTheDocument()
  })

  it('GroupRoster_Leader_ManagesMembersButNotLeaders', async () => {
    mockRosterApi({ role: 'Leader' })
    renderGroupPage()

    expect(await screen.findByRole('button', { name: 'Max Member left' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Add someone to this village' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Make Max Member a leader' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Lena Leader stepped down' })).not.toBeInTheDocument()
  })

  it('GroupRoster_GroupHasAnEnd_OffersNoChanges', async () => {
    mockRosterApi({ group: { endsAt: '2099-06-01T05:00:00Z' } })
    renderGroupPage()

    expect(await list('Members')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Add someone to this village' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Max Member left' })).not.toBeInTheDocument()
  })

  it('AddPerson_StaffAddsALeader_SendsStartOfTheirFirstDay', async () => {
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
  })

  it('AddPerson_LeaderAddsAMember_HasNoRoleChoice', async () => {
    const { sent } = mockRosterApi({ role: 'Leader' })
    const { user } = renderGroupPage()

    await pickZoe(user)
    const dialog = await screen.findByRole('dialog', { name: 'Add Zoe Visitor' })
    expect(within(dialog).queryByRole('combobox', { name: 'As' })).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Add' }))

    expect(await within(await list('Members')).findByText('Zoe Visitor')).toBeInTheDocument()
    expect(sent).toEqual([{ path: '/api/church/groups/g1/members', body: { personId: 'p-zoe', startsAt: startOfChurchDay(today(), TIME_ZONE) } }])
  })

  it.each([
    [404, 'You can add only people already in one of your villages. Staff can add anyone.'],
    [409, 'Zoe Visitor is already in this village. To change their role, use the buttons beside their name.'],
    [400, 'Pick a day on or after the village started and after they joined.'],
  ])('AddPerson_Refused%s_SaysWhatToFix', async (status, reason) => {
    mockRosterApi({ refuse: () => problem(status, { title: 'Refused.' }) })
    const { user } = renderGroupPage()

    await pickZoe(user)
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Add' }))

    expect(await screen.findByText(reason)).toBeInTheDocument()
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

  it('MemberLeft_LastDayChosen_EndsWhenTheNextDayBeginsMovesThemToPastAndFocusesTheSection', async () => {
    const { sent } = mockRosterApi()
    const { user } = renderGroupPage()

    await user.click(await screen.findByRole('button', { name: 'Max Member left' }))
    const dialog = await screen.findByRole('dialog', { name: 'Max Member left' })
    await user.clear(within(dialog).getByLabelText(/Last day/))
    await user.type(within(dialog).getByLabelText(/Last day/), '2025-03-01')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(await within(await list('Past')).findByText('Max Member')).toBeInTheDocument()
    expect(sent).toEqual([{ path: '/api/church/groups/g1/members/a2/end', body: { endsAt: startOfChurchDay(nextDate('2025-03-01'), TIME_ZONE) } }])
    // Their row has moved to Past, so focus goes to the section.
    await waitFor(() => expect(screen.getByRole('heading', { name: 'People' })).toHaveFocus())
  })

  it('MemberLeft_Refused_SaysWhatToFix', async () => {
    mockRosterApi({ refuse: () => problem(400, { title: 'Refused.' }) })
    const { user } = renderGroupPage()

    await user.click(await screen.findByRole('button', { name: 'Max Member left' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Pick a day on or after they joined.')).toBeInTheDocument()
  })

  it('MakeLeader_Staff_MovesThemToLeadersFromTheChosenDay', async () => {
    const { sent } = mockRosterApi()
    const { user } = renderGroupPage()

    await user.click(await screen.findByRole('button', { name: 'Make Max Member a leader' }))
    const dialog = await screen.findByRole('dialog', { name: 'Make Max Member a leader' })
    await user.clear(within(dialog).getByLabelText(/From/))
    await user.type(within(dialog).getByLabelText(/From/), '2025-04-01')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(await within(await list('Leaders')).findByText('Max Member')).toBeInTheDocument()
    expect(sent).toEqual([{ path: '/api/church/groups/g1/assignments/a2/role', body: { role: 'Leader', startsAt: startOfChurchDay('2025-04-01', TIME_ZONE) } }])
    // Their time as a member is kept as history.
    expect(within(await list('Past')).getByText('Max Member')).toBeInTheDocument()
  })

  it('LeaderSteppedDown_Staff_EndsTheirLeadership', async () => {
    const { sent } = mockRosterApi()
    const { user } = renderGroupPage()

    await user.click(await screen.findByRole('button', { name: 'Lena Leader stepped down' }))
    const dialog = await screen.findByRole('dialog', { name: 'Lena Leader stepped down' })
    await user.clear(within(dialog).getByLabelText(/Last day/))
    await user.type(within(dialog).getByLabelText(/Last day/), '2025-03-01')
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))

    expect(await within(await list('Past')).findByText('Lena Leader')).toBeInTheDocument()
    expect(sent[0]?.path).toBe('/api/church/groups/g1/leaders/a1/end')
  })

  it('MemberLeft_LastDayToday_StaysListedWithTheirLastDay', async () => {
    mockRosterApi()
    const { user } = renderGroupPage()

    await user.click(await screen.findByRole('button', { name: 'Max Member left' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save' }))

    // They are still a member until today is over, so they stay listed, showing when their time ends.
    expect(await within(await list('Members')).findByText(new RegExp(`last day ${day(startOfChurchDay(today(), TIME_ZONE))}$`))).toBeInTheDocument()
  })

  it('RosterDialog_Cancelled_ReturnsFocusToTheButtonUsed', async () => {
    mockRosterApi()
    const { user } = renderGroupPage()

    await user.click(await screen.findByRole('button', { name: 'Max Member left' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Max Member left' })).toHaveFocus())
  })

  it('Groups_ListsEachGroupsTypeAndLeaders', async () => {
    mockApi({
      'GET /api/auth/user': () => json(signedInUser('Staff')),
      'GET /api/church/settings': () => json(settings),
      'GET /api/church/groups': () =>
        json({
          items: [
            {
              ...village,
              groupTypeId: 't1',
              leaders: [
                { id: 'p-amy', name: 'Amy' },
                { id: 'p-ben', name: 'Ben Leader' },
                { id: 'p-cy', name: 'Cy' },
              ],
            },
          ],
          nextOffset: null,
        }),
      'GET /api/church/group-types': () => json({ items: [{ id: 't1', name: 'Young adults', isRetired: false }], nextOffset: null }),
    })

    renderApp(<Groups />, '/groups')

    expect(await screen.findByText(/Young adults · Led by Amy, Ben Leader and Cy$/)).toBeInTheDocument()
  })
})
