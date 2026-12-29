import createClient from 'openapi-fetch'
import type { components, paths } from '@/api/schema'

/** The API asks the caller to verify their email before it signs them in. */
export const EMAIL_NOT_CONFIRMED = 'tag:sheaf,2026:problems/email-not-confirmed'

/** Problem type the API returns when a church request names a different church than the signed-in selection. */
export const CHURCH_CONFLICT_PROBLEM_TYPE = 'tag:sheaf,2026:problems/church-header-conflict'

/** Problem type the API returns when a save looks like a duplicate and must be resent with confirm to go ahead. */
export const CONFIRMATION_REQUIRED_PROBLEM_TYPE = 'urn:sheaf:problem:confirmation-required'

/** Problem type the API returns when a request names a different account than the one signed in. */
export const ACCOUNT_CONFLICT_PROBLEM_TYPE = 'tag:sheaf,2026:problems/account-header-conflict'

const CHURCH_HEADER = 'X-Sheaf-Church'
const ACCOUNT_HEADER = 'X-Sheaf-Account'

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
  constructor(message = 'The signed-in account changed before this finished. Check whether it was saved.') {
    super(message)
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

/** The current session, to compare later: a different object means the cookie may have been replaced since. */
export function currentSession(): object {
  return session
}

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
 * it) or clear it (a 401), so the browser may be back on the earlier sign-in. Also called when the API says a different
 * account is signed in, and when an answer that could have replaced the cookie can't be read. `sameAccount` says whether
 * the cookie must still be the current account's, if anyone's. Returns a function that stops listening.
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

const LOOKUP = '/api/auth/user'

const client = createClient<paths>({
  baseUrl: __API_BASE_URL__ || '',
  credentials: 'include',
  fetch: request => fetch(request),
})

/** What to check once a successful response's result is ready; see {@link refusingLateResults}. */
const lastCheck = new WeakMap<Response, () => void>()

client.use({
  onRequest({ request, schemaPath }) {
    sentIn.set(request, session)

    // Another tab can replace the cookie before this one hears of it, so each request says whose it is and the API
    // refuses it if someone else is signed in. Requests that ask or change who is signed in go through regardless.
    if (session.accountId && schemaPath !== LOOKUP && !CHANGES_ACCOUNT.has(schemaPath)) {
      request.headers.set(ACCOUNT_HEADER, session.accountId)
    }

    // A request that already names its church (see churchHeaders) keeps it, so cached data is always asked for by the
    // church it is cached under.
    if (activeChurchId && !request.headers.has(CHURCH_HEADER) && new URL(request.url, window.location.origin).pathname.startsWith('/api/church/')) {
      request.headers.set(CHURCH_HEADER, activeChurchId)
    }

    return request
  },
  async onResponse({ request, response, schemaPath }) {
    const sent = sentIn.get(request)
    const changesAccount = CHANGES_ACCOUNT.has(schemaPath)
    let checked = sent

    // Checked as soon as the headers are here, since they already changed the cookie and the body can take a while, and
    // again after it, in case the account changed meanwhile.
    const checkSession = () => {
      if (sent === undefined || checked === session) return

      checked = session
      const sameAccount = !changesAccount && sent.accountId === session.accountId
      lateResponseListeners.forEach(listener => listener(sameAccount))
    }

    checkSession()

    const read = await response.clone().text().then(
      text => ({ text }),
      (error: Error) => ({ error }),
    )

    const refuseIfAccountChanged = () => {
      checkSession()

      if (sent !== undefined && !changesAccount && sent.accountId !== session.accountId) throw new AccountChangedError()
    }

    refuseIfAccountChanged()

    if ('error' in read) {
      // The headers may have replaced the cookie, but not with whose. A read that broke off can only have renewed it.
      if (sent === session && request.method !== 'GET') lateResponseListeners.forEach(listener => listener(!changesAccount))

      throw read.error
    }

    if (response.ok) {
      lastCheck.set(response, refuseIfAccountChanged)

      return
    }

    // Every failure's body is read so Problem Details (recovery guidance, church conflicts) reach the user. A plain
    // body is only shown for writes; for reads it is often an HTML error page from a proxy.
    const body = read.text
    const problem = parseProblem(response, body)
    const fallback = (request.method !== 'GET' && body) || `HTTP error! status: ${response.status}`
    const validationMessages = Object.values(problem?.errors ?? {}).flat()
    const message = validationMessages.join('\n') || String(problem?.detail || problem?.title || fallback)

    if (problem?.type === ACCOUNT_CONFLICT_PROBLEM_TYPE) {
      lateResponseListeners.forEach(listener => listener(false))
      throw new AccountChangedError('A different account is signed in now, so this was not done.')
    }

    if (problem?.type === CHURCH_CONFLICT_PROBLEM_TYPE) {
      conflictListeners.forEach(listener => listener())
      throw new ChurchConflictError(message, response.status, problem)
    }

    throw new ApiError(message, response.status, problem)
  },
})

/**
 * Resolves in a new task, so what follows doesn't take turns with other promises that are already resolving. Unlike a
 * timer, a message isn't slowed down while the tab is in the background.
 */
function newTask() {
  return new Promise<void>(resolve => {
    const { port1, port2 } = new MessageChannel()

    port1.onmessage = () => {
      port1.close()
      resolve()
    }

    port2.postMessage(null)
  })
}

/**
 * openapi-fetch reads a successful body only after the middleware above is done, so the account can still change during
 * that read. This checks once more when the result is ready, in a task of its own: a caller that caches the result
 * without waiting for anything else does so in that same task, and a sign-in's result is handled in another.
 */
function refusingLateResults<Send extends (...args: never[]) => Promise<{ response: Response }>>(send: Send): Send {
  const checked = async (...args: Parameters<Send>) => {
    const result = await send(...args)
    await newTask()
    lastCheck.get(result.response)?.()

    return result
  }

  // SAFETY: Takes the same arguments and returns the same result; only the generic signature can't be inferred.
  return checked as Send
}

export const apiClient = {
  GET: refusingLateResults(client.GET),
  POST: refusingLateResults(client.POST),
  PUT: refusingLateResults(client.PUT),
}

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
