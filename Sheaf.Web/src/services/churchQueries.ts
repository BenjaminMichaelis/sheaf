import { infiniteQueryOptions, queryOptions, skipToken, type QueryKey } from '@tanstack/react-query'
import type { components } from '@/api/schema'
import { apiClient, churchHeaders } from './apiClient'

const GROUPS_PAGE_SIZE = 50

// Every church query's key is ['church', churchId, ...], and each request sends that church explicitly, so data cached
// for one church can never be shown, or asked for, under another.

/** One page of a paged API response, as the API sends it. */
interface PageResponse<T> {
  items: T[]
  nextOffset: null | number | string
}

/** A page for TanStack Query's infinite queries: an empty page when the body is missing, and the next offset as a number. */
function toPage<T>(data: PageResponse<T> | undefined) {
  return { items: data?.items ?? [], nextOffset: data?.nextOffset == null ? null : Number(data.nextOffset) }
}

/** True for a cached query that belongs to a church other than `churchId` (or to any church, when `churchId` is null). */
export function isOtherChurchQuery(queryKey: QueryKey, churchId: string | null) {
  return queryKey[0] === 'church' && queryKey[1] !== churchId
}

/** The church's settings; nothing is requested while no church is selected. */
export function churchSettingsQuery(churchId: string | null) {
  return queryOptions({
    queryKey: ['church', churchId, 'settings'],
    queryFn:
      churchId === null
        ? skipToken
        : async ({ signal }) => {
            const { data } = await apiClient.GET('/api/church/settings', { headers: churchHeaders(churchId), signal })

            if (!data) throw new Error('Church settings response is empty.')

            return data
          },
  })
}

type ChurchSettingsRequest = components['schemas']['ChurchSettingsRequest']

/** Replaces the church's settings (Admins only). Labels left out go back to Group and Groups. */
export async function updateChurchSettings(churchId: string, request: ChurchSettingsRequest) {
  const { data } = await apiClient.PUT('/api/church/settings', { headers: churchHeaders(churchId), body: request })

  if (!data) throw new Error('Church settings response is empty.')

  return data
}

const GROUP_TYPES_PAGE_SIZE = 200

/** The church's group types, retired ones included, by name, one page at a time. */
export function groupTypesQuery(churchId: string) {
  return infiniteQueryOptions({
    queryKey: ['church', churchId, 'group-types'],
    queryFn: async ({ pageParam, signal }) => {
      const { data } = await apiClient.GET('/api/church/group-types', {
        params: { query: { offset: pageParam, limit: GROUP_TYPES_PAGE_SIZE } },
        headers: churchHeaders(churchId),
        signal,
      })

      return toPage(data)
    },
    initialPageParam: 0,
    getNextPageParam: lastPage => lastPage.nextOffset,
  })
}

type GroupTypeRequest = components['schemas']['GroupTypeRequest']

export async function createGroupType(churchId: string, request: GroupTypeRequest) {
  const { data } = await apiClient.POST('/api/church/group-types', { headers: churchHeaders(churchId), body: request })

  if (!data) throw new Error('Group type response is empty.')

  return data
}

/** Renames a group type, and retires it or brings it back when `isRetired` is given (left out, it stays as it is). */
export async function updateGroupType(churchId: string, groupTypeId: string, request: GroupTypeRequest) {
  const { data } = await apiClient.PUT('/api/church/group-types/{id}', {
    params: { path: { id: groupTypeId } },
    headers: churchHeaders(churchId),
    body: request,
  })

  if (!data) throw new Error('Group type response is empty.')

  return data
}

/** The groups the user can reach, one page at a time. */
export function groupsQuery(churchId: string) {
  return infiniteQueryOptions({
    // Ends in 'list', so refreshing the list never also refetches each group's details and meetings under it.
    queryKey: ['church', churchId, 'groups', 'list'],
    queryFn: async ({ pageParam, signal }) => {
      const { data } = await apiClient.GET('/api/church/groups', {
        params: { query: { offset: pageParam, limit: GROUPS_PAGE_SIZE } },
        headers: churchHeaders(churchId),
        signal,
      })

      return toPage(data)
    },
    initialPageParam: 0,
    getNextPageParam: lastPage => lastPage.nextOffset,
  })
}

export function groupQuery(churchId: string, groupId: string) {
  return queryOptions({
    queryKey: ['church', churchId, 'groups', groupId],
    queryFn: async ({ signal }) => {
      const { data } = await apiClient.GET('/api/church/groups/{id}', {
        params: { path: { id: groupId } },
        headers: churchHeaders(churchId),
        signal,
      })

      if (!data) throw new Error('Group response is empty.')

      return data
    },
  })
}

type GroupRequest = components['schemas']['GroupRequest']

/** Creates a group (Staff). */
export async function createGroup(churchId: string, request: GroupRequest) {
  const { data } = await apiClient.POST('/api/church/groups', { headers: churchHeaders(churchId), body: request })

  if (!data) throw new Error('Group response is empty.')

  return data
}

/**
 * Renames a group, changes its type or start (Staff). `version` is the group as the user last saw it: if it changed
 * since (including people joining or leaving), the API refuses with 412.
 */
export async function updateGroup(churchId: string, groupId: string, version: string, request: GroupRequest) {
  const { data } = await apiClient.PUT('/api/church/groups/{id}', {
    params: { path: { id: groupId }, header: { 'If-Match': `"${version}"` } },
    headers: churchHeaders(churchId),
    body: request,
  })

  if (!data) throw new Error('Group response is empty.')

  return data
}

/** Ends a group at `endsAt` (Staff); its history is kept. `version` is checked as for updateGroup. */
export async function endGroup(churchId: string, groupId: string, version: string, endsAt: string) {
  const { data } = await apiClient.POST('/api/church/groups/{id}/end', {
    params: { path: { id: groupId }, header: { 'If-Match': `"${version}"` } },
    headers: churchHeaders(churchId),
    body: { endsAt },
  })

  if (!data) throw new Error('Group response is empty.')

  return data
}

/** A group role whose assignments the API lists and changes under its own path. */
export type AssignmentRole = 'members' | 'leaders'

const ASSIGNMENTS_PAGE_SIZE = 200

export function assignmentsKey(churchId: string, groupId: string) {
  return ['church', churchId, 'groups', groupId, 'assignments'] as const
}

/** Everyone who has held `role` in the group, past, present and future, by when they started, one page at a time. */
export function assignmentsQuery(churchId: string, groupId: string, role: AssignmentRole) {
  return infiniteQueryOptions({
    queryKey: [...assignmentsKey(churchId, groupId), role],
    queryFn: async ({ pageParam, signal }) => {
      const params = { path: { groupId }, query: { offset: pageParam, limit: ASSIGNMENTS_PAGE_SIZE } }

      const { data } =
        role === 'members'
          ? await apiClient.GET('/api/church/groups/{groupId}/members', { params, headers: churchHeaders(churchId), signal })
          : await apiClient.GET('/api/church/groups/{groupId}/leaders', { params, headers: churchHeaders(churchId), signal })

      return toPage(data)
    },
    initialPageParam: 0,
    getNextPageParam: lastPage => lastPage.nextOffset,
  })
}

/** Adds someone not already in the group, in `role`, from `startsAt`. */
export async function addAssignment(churchId: string, groupId: string, role: AssignmentRole, personId: string, startsAt: string) {
  const options = { params: { path: { groupId } }, headers: churchHeaders(churchId), body: { personId, startsAt } }

  const { data } =
    role === 'members'
      ? await apiClient.POST('/api/church/groups/{groupId}/members', options)
      : await apiClient.POST('/api/church/groups/{groupId}/leaders', options)

  if (!data) throw new Error('Assignment response is empty.')

  return data
}

/** Records when someone stopped holding `role` in the group: `endsAt` is when their time in it ended. */
export async function endAssignment(churchId: string, groupId: string, role: AssignmentRole, assignmentId: string, endsAt: string) {
  const options = { params: { path: { groupId, assignmentId } }, headers: churchHeaders(churchId), body: { endsAt } }

  const { data } =
    role === 'members'
      ? await apiClient.POST('/api/church/groups/{groupId}/members/{assignmentId}/end', options)
      : await apiClient.POST('/api/church/groups/{groupId}/leaders/{assignmentId}/end', options)

  if (!data) throw new Error('Assignment response is empty.')

  return data
}

/** Moves someone's current assignment to `role` from `startsAt`, keeping the time in their old role as history. */
export async function changeRole(churchId: string, groupId: string, assignmentId: string, role: components['schemas']['GroupRole'], startsAt: string) {
  const { data } = await apiClient.POST('/api/church/groups/{groupId}/assignments/{assignmentId}/role', {
    params: { path: { groupId, assignmentId } },
    headers: churchHeaders(churchId),
    body: { role, startsAt },
  })

  if (!data) throw new Error('Assignment response is empty.')

  return data
}

/** The active people on the group's roster on `occurredOn` (YYYY-MM-DD in the church's zone), by name. */
export function rosterQuery(churchId: string, groupId: string, occurredOn: string) {
  return queryOptions({
    queryKey: ['church', churchId, 'groups', groupId, 'roster', occurredOn],
    queryFn: async ({ signal }) => {
      const { data } = await apiClient.GET('/api/church/groups/{groupId}/roster', {
        params: { path: { groupId }, query: { occurredOn } },
        headers: churchHeaders(churchId),
        signal,
      })

      return data ?? []
    },
  })
}

/** The minimum name length the lookup API searches for. */
export const LOOKUP_MIN_LENGTH = 2

/** Active people whose name matches `name`; nothing is requested for a shorter name than the API searches for. */
export function peopleLookupQuery(churchId: string, name: string) {
  return queryOptions({
    queryKey: ['church', churchId, 'people', 'lookup', name],
    // Results aren't kept once no box shows them, so a name searched again is searched afresh rather than answered from
    // what may be out of date (someone added since could otherwise be created twice).
    gcTime: 0,
    queryFn:
      name.length < LOOKUP_MIN_LENGTH
        ? skipToken
        : async ({ signal }) => {
            const { data } = await apiClient.GET('/api/church/people/lookup', {
              params: { query: { name } },
              headers: churchHeaders(churchId),
              signal,
            })

            return data ?? []
          },
  })
}

type SessionRequest = components['schemas']['SessionRequest']

/** Records a meeting and who came, creating new people in the same save. */
export async function recordMeeting(churchId: string, groupId: string, request: SessionRequest) {
  const { data } = await apiClient.POST('/api/church/groups/{groupId}/sessions', {
    params: { path: { groupId } },
    headers: churchHeaders(churchId),
    body: request,
  })

  if (!data) throw new Error('Meeting response is empty.')

  return data
}

const MEETINGS_PAGE_SIZE = 50

/** The prefix shared by everything cached about one group's meetings, so a save can refresh all of it at once. */
export function meetingsKey(churchId: string, groupId: string) {
  return ['church', churchId, 'groups', groupId, 'meetings'] as const
}

/** A group's meetings, newest first, with how many came; one page at a time. */
export function meetingsQuery(churchId: string, groupId: string) {
  return infiniteQueryOptions({
    queryKey: [...meetingsKey(churchId, groupId), 'list'],
    queryFn: async ({ pageParam, signal }) => {
      const { data } = await apiClient.GET('/api/church/groups/{groupId}/sessions', {
        params: { path: { groupId }, query: { offset: pageParam, limit: MEETINGS_PAGE_SIZE } },
        headers: churchHeaders(churchId),
        signal,
      })

      return toPage(data)
    },
    initialPageParam: 0,
    getNextPageParam: lastPage => lastPage.nextOffset,
  })
}

/** One meeting: who came, who on the roster did not, and whether the user may still correct it. */
export function meetingQuery(churchId: string, groupId: string, sessionId: string) {
  return queryOptions({
    queryKey: [...meetingsKey(churchId, groupId), sessionId],
    queryFn: async ({ signal }) => {
      const { data } = await apiClient.GET('/api/church/groups/{groupId}/sessions/{sessionId}', {
        params: { path: { groupId, sessionId } },
        headers: churchHeaders(churchId),
        signal,
      })

      if (!data) throw new Error('Meeting response is empty.')

      return data
    },
  })
}

type AttendeesRequest = components['schemas']['AttendeesRequest']

/**
 * Replaces who came to a meeting and its description. `version` is the meeting as the user last saw it: if someone
 * changed it since, the API refuses with 412 rather than overwrite their change.
 */
export async function correctMeeting(churchId: string, groupId: string, sessionId: string, version: string, request: AttendeesRequest) {
  const { data } = await apiClient.PUT('/api/church/groups/{groupId}/sessions/{sessionId}', {
    params: { path: { groupId, sessionId }, header: { 'If-Match': `"${version}"` } },
    headers: churchHeaders(churchId),
    body: request,
  })

  if (!data) throw new Error('Meeting response is empty.')

  return data
}

const PERSON_ATTENDANCE_PAGE_SIZE = 50

/** The prefix shared by everything cached about one person, so an update can refresh all of it at once. */
export function personKey(churchId: string, personId: string) {
  return ['church', churchId, 'people', personId] as const
}

/** A person's profile: name, contacts, household, and whether the user may edit them. */
export function personQuery(churchId: string, personId: string) {
  return queryOptions({
    queryKey: [...personKey(churchId, personId), 'profile'],
    queryFn: async ({ signal }) => {
      const { data } = await apiClient.GET('/api/church/people/{id}', {
        params: { path: { id: personId } },
        headers: churchHeaders(churchId),
        signal,
      })

      if (!data) throw new Error('Person response is empty.')

      return data
    },
  })
}

/** The groups a person is or was in or led, current first; only for those who may edit them. */
export function personGroupsQuery(churchId: string, personId: string) {
  return queryOptions({
    queryKey: [...personKey(churchId, personId), 'groups'],
    queryFn: async ({ signal }) => {
      const { data } = await apiClient.GET('/api/church/people/{id}/groups', {
        params: { path: { id: personId } },
        headers: churchHeaders(churchId),
        signal,
      })

      return data ?? []
    },
  })
}

/** The meetings a person came to, newest first, one page at a time; only for those who may edit them. */
export function personAttendanceQuery(churchId: string, personId: string) {
  return infiniteQueryOptions({
    queryKey: [...personKey(churchId, personId), 'attendance'],
    queryFn: async ({ pageParam, signal }) => {
      const { data } = await apiClient.GET('/api/church/people/{id}/attendance', {
        params: { path: { id: personId }, query: { offset: pageParam, limit: PERSON_ATTENDANCE_PAGE_SIZE } },
        headers: churchHeaders(churchId),
        signal,
      })

      return toPage(data)
    },
    initialPageParam: 0,
    getNextPageParam: lastPage => lastPage.nextOffset,
  })
}

type PersonRequest = components['schemas']['PersonRequest']

/**
 * Updates a person's name and contacts. `version` is the profile as the user last saw it: if someone changed it since,
 * the API refuses with 412 rather than overwrite their change.
 */
export async function updatePerson(churchId: string, personId: string, version: string, request: PersonRequest) {
  const { data } = await apiClient.PUT('/api/church/people/{id}', {
    params: { path: { id: personId }, header: { 'If-Match': `"${version}"` } },
    headers: churchHeaders(churchId),
    body: request,
  })

  if (!data) throw new Error('Person response is empty.')

  return data
}

export function householdKey(churchId: string, householdId: string) {
  return ['church', churchId, 'households', householdId] as const
}

/** A household's label and members (first names only), with the version an update is checked against. */
export function householdQuery(churchId: string, householdId: string) {
  return queryOptions({
    queryKey: householdKey(churchId, householdId),
    queryFn: async ({ signal }) => {
      const { data } = await apiClient.GET('/api/church/households/{id}', {
        params: { path: { id: householdId } },
        headers: churchHeaders(churchId),
        signal,
      })

      if (!data) throw new Error('Household response is empty.')

      return data
    },
  })
}

type HouseholdRequest = components['schemas']['HouseholdRequest']

/** Starts a household. Without a label, the API names it after the first member's last name. */
export async function createHousehold(churchId: string, request: HouseholdRequest) {
  const { data } = await apiClient.POST('/api/church/households', { headers: churchHeaders(churchId), body: request })

  if (!data) throw new Error('Household response is empty.')

  return data
}

/**
 * Replaces a household's members, and its label when one is given (null keeps the current label). `version` is the
 * household as the user last saw it: if someone changed it since, the API refuses with 412.
 */
export async function updateHousehold(churchId: string, householdId: string, version: string, request: HouseholdRequest) {
  const { data } = await apiClient.PUT('/api/church/households/{id}', {
    params: { path: { id: householdId }, header: { 'If-Match': `"${version}"` } },
    headers: churchHeaders(churchId),
    body: request,
  })

  if (!data) throw new Error('Household response is empty.')

  return data
}

const INVITATIONS_PAGE_SIZE = 50

type InvitationRequest = components['schemas']['InvitationRequest']

/** The key every invitation query starts with, so invalidating it refreshes them all. */
export function invitationsKey(churchId: string) {
  return ['church', churchId, 'invitations'] as const
}

/** The church's invitations, newest first, one page at a time, with who sent, accepted or revoked each; Admins only. */
export function invitationsQuery(churchId: string) {
  return infiniteQueryOptions({
    queryKey: [...invitationsKey(churchId), 'list'],
    queryFn: async ({ pageParam, signal }) => {
      const { data } = await apiClient.GET('/api/church/invitations', {
        params: { query: { offset: pageParam, limit: INVITATIONS_PAGE_SIZE } },
        headers: churchHeaders(churchId),
        signal,
      })

      return { items: data?.items ?? [], nextOffset: data?.nextOffset == null ? null : Number(data.nextOffset) }
    },
    initialPageParam: 0,
    getNextPageParam: lastPage => lastPage.nextOffset,
  })
}

/** A person's most recent invitation, or null if they have none; Admins only. */
export function latestInvitationQuery(churchId: string, personId: string) {
  return queryOptions({
    // Under the church's invitations key, so refreshing invitations also refreshes this.
    queryKey: [...invitationsKey(churchId), 'latest', personId],
    queryFn: async ({ signal }) => {
      const { data } = await apiClient.GET('/api/church/invitations', {
        params: { query: { personId, limit: 1 } },
        headers: churchHeaders(churchId),
        signal,
      })

      return data?.items[0] ?? null
    },
  })
}

/** Emails `request.email` a link to use the church as this person; any earlier open invitation for them is revoked. */
export async function invitePerson(churchId: string, personId: string, request: InvitationRequest) {
  const { data } = await apiClient.POST('/api/church/people/{personId}/invitations', {
    params: { path: { personId } },
    headers: churchHeaders(churchId),
    body: request,
  })

  if (!data) throw new Error('Invitation response is empty.')

  return data
}

/** Revokes a pending invitation so its link stops working. */
export async function revokeInvitation(churchId: string, invitationId: string) {
  const { data } = await apiClient.POST('/api/church/invitations/{invitationId}/revoke', {
    params: { path: { invitationId } },
    headers: churchHeaders(churchId),
  })

  if (!data) throw new Error('Invitation response is empty.')

  return data
}
