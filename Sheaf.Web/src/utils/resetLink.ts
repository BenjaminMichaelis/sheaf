/** The web page reset emails link to; the API builds the link (AccountEmails.ResetPasswordPath). */
export const RESET_PASSWORD_PATH = '/reset-password'

/** The account and secret token from a password reset email's link. */
export interface ResetLink {
  userId: string
  token: string
}

/**
 * Reads the account and token from the link's fragment (`#user=…&token=…`), where the API puts them so browsers never
 * send them to a server or in a Referer header.
 */
export function parseResetLink(hash: string): ResetLink | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  const userId = params.get('user')
  const token = params.get('token')

  return userId && token ? { userId, token } : null
}
