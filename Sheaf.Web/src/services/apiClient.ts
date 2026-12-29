import createClient from 'openapi-fetch'
import type { components, paths } from '@/api/schema'

/** The API asks the caller to verify their email before it signs them in. */
export const EMAIL_NOT_CONFIRMED = 'tag:sheaf,2026:problems/email-not-confirmed'

/** Problem type the API returns when a church request names a different church than the signed-in selection. */
export const CHURCH_CONFLICT_PROBLEM_TYPE = 'tag:sheaf,2026:problems/church-header-conflict'

/** Problem type the API returns when a save looks like a duplicate and must be resent with confirm to go ahead. */
export const CONFIRMATION_REQUIRED_PROBLEM_TYPE = 'urn:sheaf:problem:confirmation-required'

const CHURCH_HEADER = 'X-Sheaf-Church'

type ProblemDetails = components['schemas']['HttpValidationProblemDetails']

/** Thrown for every failed API response. `problem` is set when the body was Problem Details, so callers can read its extensions. */
export class ApiError extends Error {
  readonly status: number
  readonly problem: ProblemDetails | null

  constructor(message: string, status: number, problem: ProblemDetails | null) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.problem = problem
  }
}

/** Thrown when the page is acting for a church other than the one the account now has selected (for example, after switching in another tab). */
export class ChurchConflictError extends ApiError {
  constructor(message: string, status: number, problem: ProblemDetails) {
    super(message, status, problem)
    this.name = 'ChurchConflictError'
  }
}

/**
 * What to tell the user about a failed request: a refusal's title and detail together, or otherwise the error's message,
 * which for a validation problem already lists each field's error.
 */
export function errorText(error: Error): string {
  if (error instanceof ApiError && error.problem?.title && !error.problem.errors) {
    return [error.problem.title, error.problem.detail].filter(Boolean).join(' ')
  }

  return error.message
}

/**
 * The body of a successful response. Failed responses already throw an {@link ApiError}, so a success without a body
 * means the API broke its contract; that is reported like any other error, naming `what` was expected.
 */
export function requireData<T>({ data }: { data?: T }, what: string): NonNullable<T> {
  if (!data) throw new Error(`${what} response is empty.`)

  return data
}

let activeChurchId: string | null = null
const conflictListeners = new Set<() => void>()

/** Sets the church this page acts for. Church requests carry it so the API can refuse writes meant for another church. */
export function setActiveChurch(churchId: string | null) {
  activeChurchId = churchId
}

/** Headers that make a church request act for `churchId` rather than the page's current church. */
export function churchHeaders(churchId: string) {
  return { [CHURCH_HEADER]: churchId }
}

/** Calls `listener` whenever the API reports a church conflict. Returns a function that stops listening. */
export function onChurchConflict(listener: () => void): () => void {
  conflictListeners.add(listener)

  return () => conflictListeners.delete(listener)
}

/**
 * Thrown instead of returning a response meant for an account that is no longer the one signed in, so nothing of theirs
 * reaches the page or its cache.
 */
export class AccountChangedError extends Error {
  constructor() {
    super('The signed-in account changed before this finished. Check whether it was saved.')
    this.name = 'AccountChangedError'
  }
}

/** One sign-in, as this tab knows it. A new object is made whenever the shared cookie may have been replaced. */
interface Session {
  /** The account's id, null for nobody, or undefined until it is known. */
  accountId: string | null | undefined
}

let session: Session = { accountId: undefined }
const sentIn = new WeakMap<Request, Session>()
const lateResponseListeners = new Set<(sameAccount: boolean) => void>()

/** The account this tab's requests should be running as; see {@link Session}. */
export function sessionAccountId() {
  return session.accountId
}

/** Records that the sign-in cookie was replaced (even for the same account), so requests already sent are from before. */
export function startSession(accountId: string | null | undefined) {
  session = { accountId }
}

/** Records who the API says is signed in. That starts a session only when it isn't who this tab thought. */
export function confirmSessionAccount(accountId: string | null) {
  if (session.accountId === undefined) session.accountId = accountId
  else if (session.accountId !== accountId) startSession(accountId)
}

/**
 * Calls `listener` when a request sent before the current session is answered. Any answer can set the cookie (renewing
 * it) or clear it (a 401), so the browser may be back on the earlier sign-in. `sameAccount` says whether that sign-in was
 * for the current account. Returns a function that stops listening.
 */
export function onLateResponse(listener: (sameAccount: boolean) => void): () => void {
  lateResponseListeners.add(listener)

  return () => lateResponseListeners.delete(listener)
}

/** These answer with the account they signed in (or out), whichever one was signed in when they were sent. */
const CHANGES_ACCOUNT: ReadonlySet<string> = new Set([
  '/api/auth/login',
  '/api/auth/confirm-email',
  '/api/auth/reset-password',
  '/api/auth/logout',
])

export const apiClient = createClient<paths>({
  baseUrl: __API_BASE_URL__ || '',
  credentials: 'include',
  fetch: request => fetch(request),
})

apiClient.use({
  onRequest({ request }) {
    sentIn.set(request, session)

    // A request that already names its church (see churchHeaders) keeps it, so cached data is always asked for by the
    // church it is cached under.
    if (activeChurchId && !request.headers.has(CHURCH_HEADER) && new URL(request.url, window.location.origin).pathname.startsWith('/api/church/')) {
      request.headers.set(CHURCH_HEADER, activeChurchId)
    }

    return request
  },
  async onResponse({ request, response, schemaPath }) {
    // Read before checking the session, so an account change while the body arrives is noticed too. A body that breaks
    // off is thrown only after the check: its headers may already have changed the cookie.
    const read = await response.clone().text().then(
      text => ({ text }),
      (error: Error) => ({ error }),
    )

    const sent = sentIn.get(request)

    if (sent !== undefined && sent !== session) {
      const sameAccount = sent.accountId === session.accountId
      lateResponseListeners.forEach(listener => listener(sameAccount))

      if (!sameAccount && !CHANGES_ACCOUNT.has(schemaPath)) throw new AccountChangedError()
    }

    if ('error' in read) throw read.error

    if (response.ok) return

    // Every failure's body is read so Problem Details (recovery guidance, church conflicts) reach the user. A plain
    // body is only shown for writes; for reads it is often an HTML error page from a proxy.
    const body = read.text
    const problem = parseProblem(response, body)
    const fallback = (request.method !== 'GET' && body) || `HTTP error! status: ${response.status}`
    const validationMessages = Object.values(problem?.errors ?? {}).flat()
    const message = validationMessages.join('\n') || String(problem?.detail || problem?.title || fallback)

    if (problem?.type === CHURCH_CONFLICT_PROBLEM_TYPE) {
      conflictListeners.forEach(listener => listener())
      throw new ChurchConflictError(message, response.status, problem)
    }

    throw new ApiError(message, response.status, problem)
  },
})

/** The response's Problem Details, or null when the body is not Problem Details JSON. */
function parseProblem(response: Response, body: string): ProblemDetails | null {
  if (!body || !response.headers.get('content-type')?.includes('application/problem+json')) return null

  try {
    // SAFETY: This response uses the generated Problem Details contract; malformed JSON falls through to the catch.
    return JSON.parse(body) as ProblemDetails
  } catch {
    return null
  }
}

type PersonMatch = components['schemas']['PersonLookupResponse']

/**
 * People who may already exist for the new person at `index` in the request. Mirrors the API's SimilarPeopleResponse,
 * which reaches the client as a Problem Details extension that the OpenAPI document does not describe.
 */
export interface SimilarPeople {
  index: number
  matches: PersonMatch[]
}

/** What a "confirm to save anyway" response warns about. */
export interface ConfirmationReasons {
  /** Meetings already recorded for the group on the same date. */
  existingSessionIds: string[]
  similarPeople: SimilarPeople[]
}

/** The warnings in `error` when the API asked for confirmation, or null for any other failure. */
export function confirmationReasons(error: Error): ConfirmationReasons | null {
  if (!(error instanceof ApiError) || error.problem?.type !== CONFIRMATION_REQUIRED_PROBLEM_TYPE) return null

  // SAFETY: The problem type is the API's confirmation problem, whose extensions are these optional members (they are
  // top-level members the generated type does not list). Each is still checked to be an array before use.
  const { existingSessionIds, similarPeople } = error.problem as ProblemDetails & Partial<ConfirmationReasons>

  return {
    existingSessionIds: Array.isArray(existingSessionIds) ? existingSessionIds : [],
    similarPeople: Array.isArray(similarPeople) ? similarPeople : [],
  }
}
