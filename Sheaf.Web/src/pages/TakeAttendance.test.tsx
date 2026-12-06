import { Route, Routes } from 'react-router-dom'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { components } from '@/api/schema'
import { clickTwiceInOneTick, confirmation, json, mockApi, problem, renderApp, signedInUser } from '@/test/renderApp'
import { churchDateOf } from '@/utils/dates'
import TakeAttendance from './TakeAttendance'

type SessionRequest = components['schemas']['SessionRequest']

type PersonMatch = components['schemas']['PersonLookupResponse']

type SessionPerson = components['schemas']['SessionPersonResponse']

const TIME_ZONE = 'America/Chicago'
const settings = { name: 'Church 1', timeZoneId: TIME_ZONE, groupLabel: 'Village', groupLabelPlural: 'Villages' }
const village = { id: 'g1', name: 'Tuesday village', startsAt: '2025-01-01T12:00:00Z', endsAt: null, groupTypeId: null, groupTypeName: null, version: 'v1' }
const lena = { id: 'p-lena', name: 'Lena Leader' }
const max = { id: 'p-max', name: 'Max Member' }
const zoe: PersonMatch = { id: 'p-zoe', name: 'Zoe Visitor', householdLabel: 'Visitor household', groups: null, inHousehold: true }

const savedMeeting: components['schemas']['SessionResponse'] = {
  id: 's1',
  groupId: 'g1',
  occurredOn: '2026-11-27',
  description: null,
  attendees: [],
  absent: [],
  canEdit: true,
  version: 'v',
}

interface ApiOptions {
  role?: 'Leader' | 'Staff'
  group?: { endsAt: string }
  /** The roster for each date. Defaults to Lena and Max on every date. */
  roster?: (occurredOn: string) => SessionPerson[] | Promise<SessionPerson[]>
  lookup?: (name: string) => Response | Promise<Response>
  save?: (request: SessionRequest, attempt: number) => Response | Promise<Response>
}

/** Stubs the API for one group and records the meetings saved and the names searched. */
function mockAttendanceApi({
  role = 'Leader',
  group,
  roster = () => [lena, max],
  lookup = () => json([zoe]),
  save = () => json(savedMeeting, 201),
}: ApiOptions = {}) {
  const saved: SessionRequest[] = []
  const searched: string[] = []
  mockApi({
    'GET /api/auth/user': () => json(signedInUser(role)),
    'GET /api/church/settings': () => json(settings),
    'GET /api/church/groups/g1': () => json({ ...village, ...group }),
    'GET /api/church/groups/g1/roster': async request => json(await roster(new URL(request.url).searchParams.get('occurredOn') ?? '')),
    'GET /api/church/people/lookup': request => {
      const name = new URL(request.url).searchParams.get('name') ?? ''
      searched.push(name)

      return lookup(name)
    },
    'POST /api/church/groups/g1/sessions': async request => {
      const body: SessionRequest = await request.json()
      saved.push(body)

      return save(body, saved.length)
    },
  })

  return { saved, searched }
}

function renderAttendance() {
  return renderApp(
    <Routes>
      <Route path="/groups/:groupId/attendance" element={<TakeAttendance />} />
      <Route path="/groups/:groupId" element={<p>Group page</p>} />
    </Routes>,
    '/groups/g1/attendance',
  )
}

// Found asynchronously: after a dialog closes, the page stays hidden from assistive tech until the close finishes.
const saveButton = () => screen.findByRole('button', { name: 'Save attendance' })
const nameBox = () => screen.findByRole('combobox', { name: 'Find or add a person' })

/** "Create new person", offered once the search for the typed name has finished. */
const createOption = () => screen.findByRole('option', { name: /Create new person/ })

describe('TakeAttendance', () => {
  it('TakeAttendance_TickRosterAndSave_RecordsChurchDateAndOpensTheGroup', async () => {
    // 03:00 UTC on March 1 is still February 28 in Chicago, so a meeting recorded then belongs to February 28.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-03-01T03:00:00Z'))

    try {
      const { saved } = mockAttendanceApi({ roster: occurredOn => (occurredOn === '2026-02-28' ? [lena, max] : []) })
      const { user } = renderAttendance()

      const roster = await screen.findByRole('list', { name: 'Roster' })
      expect(await saveButton()).toBeDisabled()
      await user.click(within(roster).getByRole('checkbox', { name: 'Lena Leader' }))
      expect(screen.getByRole('status')).toHaveTextContent('1 present')
      await user.type(screen.getByLabelText('Description (optional)'), 'Potluck')
      await user.click(await saveButton())

      expect(await screen.findByText('Group page')).toBeInTheDocument()
      expect(screen.getByText('Attendance saved.')).toBeInTheDocument()
      expect(saved).toHaveLength(1)
      expect(saved[0]).toMatchObject({ occurredOn: '2026-02-28', personIds: [lena.id], confirm: false, description: 'Potluck' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('TakeAttendance_SearchSomeoneOffTheRoster_SearchesTypedNameAndMarksThemPresent', async () => {
    const { saved, searched } = mockAttendanceApi()
    const { user } = renderAttendance()

    // The API matches names its own way (here a nickname), so every result it returns is offered, then Create last.
    await user.type(await nameBox(), 'Zoey')
    const zoeOption = await screen.findByRole('option', { name: /^Zoe Visitor/ })
    // Each result shows what tells similar names apart (UI-LKP-02), and Create comes last.
    expect(zoeOption).toHaveAccessibleName(/Visitor household/)
    expect(screen.getAllByRole('option').slice(-1)[0]).toHaveAccessibleName(/Create new person “Zoey”/)
    expect(searched).toContain('Zoey')
    await user.click(zoeOption)
    expect(within(screen.getByRole('list', { name: 'Also came' })).getByText('Zoe Visitor')).toBeInTheDocument()
    await user.click(await saveButton())

    expect(await screen.findByText('Group page')).toBeInTheDocument()
    expect(saved[0]?.personIds).toEqual([zoe.id])
  })

  it('TakeAttendance_SearchFindsSomeoneOnTheRoster_TicksThemOnTheRoster', async () => {
    mockAttendanceApi({ lookup: () => json([{ ...max, householdLabel: null, groups: null }]) })
    const { user } = renderAttendance()

    await user.type(await nameBox(), 'Max')
    await user.click(await screen.findByRole('option', { name: /^Max Member/ }))

    expect(screen.getByRole('checkbox', { name: 'Max Member' })).toBeChecked()
    expect(screen.queryByRole('list', { name: 'Also came' })).not.toBeInTheDocument()
  })

  it('TakeAttendance_EnterBeforeSearchFinishes_DoesNotCreateSomeoneWhoMayBeFound', async () => {
    const { searched } = mockAttendanceApi({ lookup: () => new Promise<Response>(() => {}) })
    const { user } = renderAttendance()

    // Both before the search is sent and while it is under way.
    await user.type(await nameBox(), 'Zoe Visitor{Enter}')
    await waitFor(() => expect(searched).toContain('Zoe Visitor'))
    await user.keyboard('{Enter}')

    expect(screen.queryByRole('dialog', { name: 'New person' })).not.toBeInTheDocument()
  })

  it('TakeAttendance_EnterOnceSearchFindsNoOne_OffersToCreateThem', async () => {
    mockAttendanceApi({ lookup: () => json([]) })
    const { user } = renderAttendance()

    // Typing a new name and pressing Enter is how someone new is added from the keyboard, as on a phone.
    await user.type(await nameBox(), 'Nina Newcomer')
    await createOption()
    await user.keyboard('{Enter}')

    expect(within(await screen.findByRole('dialog', { name: 'New person' })).getByLabelText(/Name/)).toHaveValue('Nina Newcomer')
  })

  it('TakeAttendance_EnterOnNameSearchedEarlier_WaitsForAFreshSearch', async () => {
    let ninaLookups = 0

    // The first search for Nina finds no one; by the time her name is typed again, she may have been added.
    const { searched } = mockAttendanceApi({
      lookup: name => (name === 'Nina' && ++ninaLookups > 1 ? new Promise<Response>(() => {}) : json([])),
    })

    const { user } = renderAttendance()

    const box = await nameBox()
    await user.type(box, 'Nina')
    await createOption()
    await user.clear(box)
    await user.type(box, 'Max')
    await screen.findByRole('option', { name: /Create new person “Max”/ })
    await user.clear(box)
    await user.type(box, 'Nina')
    await waitFor(() => expect(searched.filter(n => n === 'Nina')).toHaveLength(2))
    await user.keyboard('{Enter}')

    expect(screen.queryByRole('dialog', { name: 'New person' })).not.toBeInTheDocument()
  })

  it('TakeAttendance_EnterOnCreateWhileResultsRefresh_CreatesRatherThanPickingAMatch', async () => {
    let lookups = 0

    const { searched } = mockAttendanceApi({
      // The first search answers at once; a refresh of it is still under way when Enter is pressed.
      lookup: () => (++lookups === 1 ? json([zoe]) : new Promise<Response>(() => {})),
    })

    const { user, queryClient } = renderAttendance()

    await user.type(await nameBox(), 'Zoey')
    await createOption()
    await user.keyboard('{ArrowDown}')
    // Results can refresh in the background, for example when the window regains focus.
    void queryClient.invalidateQueries()
    await waitFor(() => expect(searched).toHaveLength(2))
    await user.keyboard('{Enter}')

    expect(within(await screen.findByRole('dialog', { name: 'New person' })).getByLabelText(/Name/)).toHaveValue('Zoey')
    expect(screen.queryByRole('list', { name: 'Also came' })).not.toBeInTheDocument()
  })

  it('TakeAttendance_EnterInEmptyNameBox_DoesNotSave', async () => {
    const { saved } = mockAttendanceApi()
    const { user } = renderAttendance()

    await user.click(await screen.findByRole('checkbox', { name: 'Lena Leader' }))
    await user.click(await nameBox())
    await user.keyboard('{Enter}')

    expect(saved).toEqual([])
    expect(screen.queryByText('Group page')).not.toBeInTheDocument()
  })

  it('TakeAttendance_SearchFails_SaysSoInsteadOfOnlyOfferingToCreate', async () => {
    mockAttendanceApi({ lookup: () => problem(429, { title: 'Too many requests.' }) })
    const { user } = renderAttendance()

    await user.type(await nameBox(), 'Zo')

    expect(await screen.findByText('Search failed: Too many requests.')).toBeInTheDocument()
  })

  it('TakeAttendance_CreateNewPersonFromSearch_SavesThemWithNameSplitAndOptionalContacts', async () => {
    const { saved } = mockAttendanceApi()
    const { user } = renderAttendance()

    await user.type(await nameBox(), 'Mary Ann Smith')
    await user.click(await createOption())
    const dialog = screen.getByRole('dialog', { name: 'New person' })
    expect(within(dialog).getByLabelText(/Name/)).toHaveValue('Mary Ann Smith')
    await user.type(within(dialog).getByLabelText('Phone (optional)'), '555-0100')
    await user.click(within(dialog).getByRole('button', { name: 'Add' }))
    await user.click(await saveButton())

    expect(await screen.findByText('Group page')).toBeInTheDocument()
    expect(saved[0]?.newPeople).toEqual([{ firstName: 'Mary Ann', lastName: 'Smith', email: null, phone: '555-0100' }])
  })

  it('TakeAttendance_NewPersonMayAlreadyExist_UsesChosenExistingPersonInstead', async () => {
    const { saved } = mockAttendanceApi({
      save: (_, attempt) => (attempt === 1 ? confirmation({ similarPeople: [{ index: 0, matches: [zoe] }] }) : json(savedMeeting, 201)),
    })

    const { user } = renderAttendance()

    await user.type(await nameBox(), 'Zoe Visiter')
    await user.click(await createOption())
    await user.click(screen.getByRole('button', { name: 'Add' }))
    await user.click(await saveButton())

    const dialog = await screen.findByRole('dialog', { name: 'Check before saving' })
    expect(within(dialog).getByText('“Zoe Visiter” may already be here')).toBeInTheDocument()
    expect(within(dialog).queryByText(/already recorded for this date/)).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Use this person: Zoe Visitor' }))
    await user.click(await saveButton())

    expect(await screen.findByText('Group page')).toBeInTheDocument()
    expect(saved[1]).toMatchObject({ personIds: [zoe.id], newPeople: [], confirm: false })
  })

  it('TakeAttendance_MeetingAlreadyRecordedThatDay_SavesAnotherOnlyWhenConfirmed', async () => {
    const { saved } = mockAttendanceApi({
      save: (_, attempt) => (attempt === 1 ? confirmation({ existingSessionIds: ['s0'] }) : json(savedMeeting, 201)),
    })

    const { user } = renderAttendance()

    await user.click(await screen.findByRole('checkbox', { name: 'Max Member' }))
    await user.click(await saveButton())
    const dialog = await screen.findByRole('dialog', { name: 'Check before saving' })
    expect(within(dialog).getByText(/only if the village met twice/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Save anyway' }))

    expect(await screen.findByText('Group page')).toBeInTheDocument()
    expect(saved.map(request => request.confirm)).toEqual([false, true])
  })

  it('TakeAttendance_SaveAnywayInFlight_StaysOpenAndSendsOnlyOneConfirmedRequest', async () => {
    const { saved } = mockAttendanceApi({
      save: (_, attempt) => (attempt === 1 ? confirmation({ existingSessionIds: ['s0'] }) : new Promise<Response>(() => {})),
    })

    const { user } = renderAttendance()

    await user.click(await screen.findByRole('checkbox', { name: 'Max Member' }))
    await user.click(await saveButton())
    const dialog = await screen.findByRole('dialog', { name: 'Check before saving' })
    const saveAnyway = within(dialog).getByRole('button', { name: 'Save anyway' })
    clickTwiceInOneTick(saveAnyway)
    await waitFor(() => expect(saveAnyway).toBeDisabled())
    // In a browser, focus leaves the disabled button and the dialog's focus trap moves it to the dialog's wrapper, so
    // Escape still reaches the dialog. jsdom leaves focus on the disabled button, so the key is sent to the dialog here.
    fireEvent.keyDown(dialog, { key: 'Escape' })

    // The dialog stays until the save is done, so it can't be closed, answered differently or sent twice meanwhile.
    // Visible, not just present: a closing dialog stays in the page, faded out, until its exit transition ends.
    expect(screen.getByRole('dialog', { name: 'Check before saving' })).toBeVisible()
    expect(within(dialog).getByRole('button', { name: 'Go back' })).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Save anyway' })).toBeDisabled()
    expect(saved.map(request => request.confirm)).toEqual([false, true])
  })

  it('TakeAttendance_SaveAnywayFails_ClosesTheCheckShowsTheServerMessageAndFocusesSave', async () => {
    const { saved } = mockAttendanceApi({
      save: (_, attempt) =>
        attempt === 1 ? confirmation({ existingSessionIds: ['s0'] }) : problem(400, { title: 'Invalid tracker input.' }),
    })

    const { user } = renderAttendance()

    await user.click(await screen.findByRole('checkbox', { name: 'Max Member' }))
    await user.click(await saveButton())
    const dialog = await screen.findByRole('dialog', { name: 'Check before saving' })
    await user.click(within(dialog).getByRole('button', { name: 'Save anyway' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid tracker input.')
    expect(saved.map(request => request.confirm)).toEqual([false, true])
    expect(screen.getByRole('checkbox', { name: 'Max Member' })).toBeChecked()
    // In a browser Save is still disabled as the dialog starts closing, so focus is moved once it has closed. jsdom has
    // already enabled Save by then, so this checks where focus ends up, not that timing.
    expect(await saveButton()).toHaveFocus()
  })

  it('TakeAttendance_GoBackFromTheCheck_KeepsTheWarningsWhileClosingThenFocusesSave', async () => {
    const { saved } = mockAttendanceApi({
      save: () => confirmation({ existingSessionIds: ['s0'], similarPeople: [{ index: 0, matches: [zoe] }] }),
    })

    const { user } = renderAttendance()

    await user.type(await nameBox(), 'Zoe Visiter')
    await user.click(await createOption())
    await user.click(screen.getByRole('button', { name: 'Add' }))
    await user.click(await saveButton())
    const dialog = await screen.findByRole('dialog', { name: 'Check before saving' })
    await user.click(within(dialog).getByRole('button', { name: 'Go back' }))

    // A closing dialog stays in the page, fading out, until its exit transition ends; it keeps its text meanwhile.
    expect(within(dialog).getByText(/only if the village met twice/)).toBeInTheDocument()
    expect(within(dialog).getByText('“Zoe Visiter” may already be here')).toBeInTheDocument()
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    expect(await saveButton()).toHaveFocus()
    expect(saved.map(request => request.confirm)).toEqual([false])
  })

  it('TakeAttendance_SaveAnywayInFlightWithPossibleDuplicate_CannotUseTheMatchMeanwhile', async () => {
    mockAttendanceApi({
      save: (_, attempt) => (attempt === 1 ? confirmation({ similarPeople: [{ index: 0, matches: [zoe] }] }) : new Promise<Response>(() => {})),
    })

    const { user } = renderAttendance()

    await user.type(await nameBox(), 'Zoe Visiter')
    await user.click(await createOption())
    await user.click(screen.getByRole('button', { name: 'Add' }))
    await user.click(await saveButton())
    const dialog = await screen.findByRole('dialog', { name: 'Check before saving' })
    await user.click(within(dialog).getByRole('button', { name: 'Save anyway' }))

    // Swapping in the match now would change the attendees after the save has already sent them.
    expect(within(dialog).getByRole('button', { name: 'Use this person: Zoe Visitor' })).toBeDisabled()
  })

  it('TakeAttendance_SaveAnywayAnsweredWithNewWarnings_ShowsThemInTheCheck', async () => {
    const { saved } = mockAttendanceApi({
      save: (_, attempt) =>
        attempt === 1
          ? confirmation({ existingSessionIds: ['s0'] })
          : attempt === 2
            ? confirmation({ similarPeople: [{ index: 0, matches: [zoe] }] })
            : json(savedMeeting, 201),
    })

    const { user } = renderAttendance()

    await user.type(await nameBox(), 'Zoe Visiter')
    await user.click(await createOption())
    await user.click(screen.getByRole('button', { name: 'Add' }))
    await user.click(await saveButton())
    const dialog = await screen.findByRole('dialog', { name: 'Check before saving' })
    expect(within(dialog).queryByText('“Zoe Visiter” may already be here')).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Save anyway' }))

    const again = await screen.findByRole('dialog', { name: 'Check before saving' })
    expect(await within(again).findByText('“Zoe Visiter” may already be here')).toBeVisible()
    // The open dialog hides the page from the accessibility tree, so look for the error's text itself.
    expect(screen.queryByText('This looks like a duplicate.')).not.toBeInTheDocument()
    expect(saved.map(request => request.confirm)).toEqual([false, true])
  })

  it('TakeAttendance_DateChangedToOneWithoutThem_DoesNotSaveRosterTicksNoLongerShown', async () => {
    const today = churchDateOf(new Date(), TIME_ZONE)
    const { saved } = mockAttendanceApi({ roster: occurredOn => (occurredOn === today ? [lena, max] : []) })
    const { user } = renderAttendance()

    await user.click(await screen.findByRole('checkbox', { name: 'Max Member' }))
    const date = screen.getByLabelText(/Meeting date/)
    await user.clear(date)
    await user.type(date, '2025-06-01')
    expect(await screen.findByText('Nobody was on the roster that day.')).toBeInTheDocument()
    await user.type(await nameBox(), 'Zo')
    await user.click(await screen.findByRole('option', { name: /^Zoe Visitor/ }))
    await user.click(await saveButton())

    expect(await screen.findByText('Group page')).toBeInTheDocument()
    expect(saved[0]).toMatchObject({ occurredOn: '2025-06-01', personIds: [zoe.id] })
  })

  it('TakeAttendance_FoundPersonIsOnTheNewDatesRoster_ShowsThemOnceOnTheRoster', async () => {
    const today = churchDateOf(new Date(), TIME_ZONE)
    const zoeOnRoster = { id: zoe.id, name: zoe.name }
    const { saved } = mockAttendanceApi({ roster: occurredOn => (occurredOn === today ? [lena] : [lena, zoeOnRoster]) })
    const { user } = renderAttendance()

    await user.type(await nameBox(), 'Zo')
    await user.click(await screen.findByRole('option', { name: /^Zoe Visitor/ }))
    expect(within(screen.getByRole('list', { name: 'Also came' })).getByText('Zoe Visitor')).toBeInTheDocument()
    const date = screen.getByLabelText(/Meeting date/)
    await user.clear(date)
    await user.type(date, '2025-06-01')

    // On that date Zoe was on the roster, so she is ticked there rather than listed again under "Also came".
    expect(await screen.findByRole('checkbox', { name: 'Zoe Visitor', checked: true })).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Also came' })).not.toBeInTheDocument()
    await user.click(await saveButton())
    expect(await screen.findByText('Group page')).toBeInTheDocument()
    expect(saved[0]?.personIds).toEqual([zoe.id])
  })

  it('TakeAttendance_SaveInFlight_SendsOnlyOneRequest', async () => {
    const { saved } = mockAttendanceApi({ save: () => new Promise<Response>(() => {}) })
    const { user } = renderAttendance()

    await user.click(await screen.findByRole('checkbox', { name: 'Max Member' }))
    clickTwiceInOneTick(await saveButton())

    // Once disabled, the button can't be pressed again either.
    expect(await saveButton()).toBeDisabled()
    expect(saved).toHaveLength(1)
  })

  it('TakeAttendance_SaveFails_ShowsServerMessageAndKeepsTheForm', async () => {
    mockAttendanceApi({ save: () => problem(400, { title: 'Invalid tracker input.' }) })
    const { user } = renderAttendance()

    await user.click(await screen.findByRole('checkbox', { name: 'Max Member' }))
    await user.click(await saveButton())

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid tracker input.')
    expect(screen.getByRole('checkbox', { name: 'Max Member' })).toBeChecked()
  })

  it('TakeAttendance_LeaderOpensEndedGroup_SaysOnlyStaffCanRecordIt', async () => {
    mockAttendanceApi({ group: { endsAt: '2025-06-01T05:00:00Z' } })
    renderAttendance()

    expect(await screen.findByText('This village has ended, so only Staff can record its meetings.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save attendance' })).not.toBeInTheDocument()
  })

  it('TakeAttendance_StaffOpensGroupEndedAtMidnight_DefaultsToItsLastDay', async () => {
    // Midnight in Chicago on June 1: the group's last day was May 31.
    mockAttendanceApi({ role: 'Staff', group: { endsAt: '2025-06-01T05:00:00Z' } })
    renderAttendance()

    expect(await screen.findByLabelText(/Meeting date/)).toHaveValue('2025-05-31')
  })

  it.each([
    ['BeforeGroupStarted', '2024-12-31'],
    ['InTheFuture', '2099-01-01'],
  ])('TakeAttendance_Date%s_ExplainsTheAllowedDatesAndCannotSave', async (_, outside) => {
    mockAttendanceApi()
    const { user } = renderAttendance()

    await user.click(await screen.findByRole('checkbox', { name: 'Max Member' }))
    const date = screen.getByLabelText(/Meeting date/)
    await user.clear(date)
    await user.type(date, outside)

    expect(await screen.findByText('Choose a date from when the village started up to today.')).toBeInTheDocument()
    expect(await saveButton()).toBeDisabled()
  })

  it('TakeAttendance_RosterStillLoading_CannotSaveEvenWithSomeoneFromSearch', async () => {
    mockAttendanceApi({ roster: () => new Promise<SessionPerson[]>(() => {}) })
    const { user } = renderAttendance()

    await user.type(await nameBox(), 'Zo')
    await user.click(await screen.findByRole('option', { name: /^Zoe Visitor/ }))

    expect(screen.getByRole('status')).toHaveTextContent('1 present')
    expect(await saveButton()).toBeDisabled()
  })

  it('TakeAttendance_LeaderOpensGroupEndingLater_CanRecordIt', async () => {
    mockAttendanceApi({ group: { endsAt: '2099-01-01T06:00:00Z' } })
    renderAttendance()

    expect(await screen.findByRole('list', { name: 'Roster' })).toBeInTheDocument()
    expect(await saveButton()).toBeInTheDocument()
  })

  it('TakeAttendance_EnterOnHighlightedResult_PicksThatPersonWithoutSaving', async () => {
    const { saved } = mockAttendanceApi()
    const { user } = renderAttendance()

    await user.click(await screen.findByRole('checkbox', { name: 'Lena Leader' }))
    await user.type(await nameBox(), 'Zo')
    // Waits for the search to finish, so the first result (Zoe) is the highlighted option.
    await createOption()
    await user.keyboard('{Enter}')

    expect(within(screen.getByRole('list', { name: 'Also came' })).getByText('Zoe Visitor')).toBeInTheDocument()
    expect(saved).toEqual([])
  })
})
