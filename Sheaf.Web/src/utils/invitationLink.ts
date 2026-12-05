/** The web page invitation emails link to; the API builds the link (InvitationEmails.AcceptPath). */
export const ACCEPT_INVITATION_PATH = '/invitations/accept'

const STORAGE_KEY = 'sheaf.invitationLink'

/** The church and secret token from an invitation email's link. */
export interface InvitationLink {
  churchId: string
  token: string
}

/**
 * Reads the link's church from the query string and its token from the fragment (`#token=…`), where the API puts it
 * so browsers never send it to a server or in a Referer header.
 */
export function parseInvitationLink(search: string, hash: string): InvitationLink | null {
  const churchId = new URLSearchParams(search).get('church')
  const token = new URLSearchParams(hash.replace(/^#/, '')).get('token')

  return churchId && token ? { churchId, token } : null
}

/**
 * Keeps the link for this tab while the person signs in, or creates and verifies an account, so they come back to it.
 * Session storage ends with the tab; if the browser refuses it, the link only works until the page changes.
 */
export function holdInvitationLink(link: InvitationLink) {
  try {
    sessionStorage.setItem(STORAGE_KEY, new URLSearchParams({ church: link.churchId, token: link.token }).toString())
  } catch {
    // Storage can be unavailable (private browsing, blocked site data); the page still works without it.
  }
}

export function heldInvitationLink(): InvitationLink | null {
  try {
    const held = new URLSearchParams(sessionStorage.getItem(STORAGE_KEY) ?? '')
    const churchId = held.get('church')
    const token = held.get('token')

    return churchId && token ? { churchId, token } : null
  } catch {
    return null
  }
}

export function releaseInvitationLink() {
  try {
    sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    // Nothing was held.
  }
}

/** Where to go after signing in: back to a held invitation, or home. */
export function pathAfterSignIn() {
  return heldInvitationLink() === null ? '/' : ACCEPT_INVITATION_PATH
}
