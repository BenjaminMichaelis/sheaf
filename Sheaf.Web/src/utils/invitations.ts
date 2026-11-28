import type { components } from '@/api/schema'
import { formatChurchDate } from './dates'

export type Invitation = components['schemas']['InvitationResponse']

/**
 * One line on where an invitation stands, from its audit record. Dates are church dates, so nothing is said about
 * them until the church's time zone is known.
 */
export function describeInvitation(invitation: Invitation, timeZoneId: string | null): string {
  const on = (instant: string | null | undefined) =>
    instant != null && timeZoneId !== null ? ` on ${formatChurchDate(instant, timeZoneId)}` : ''

  const by = (name: string | null | undefined) => (name ? ` by ${name}` : '')

  switch (invitation.status) {
    case 'Pending':
      return `Sent to ${invitation.email}${on(invitation.invitedAt)}${by(invitation.invitedByName)}. Expires${on(invitation.expiresAt)}.`
    case 'Accepted':
      return `Accepted by ${invitation.email}${on(invitation.acceptedAt)}.`
    case 'Expired':
      return `Sent to ${invitation.email}${by(invitation.invitedByName)}; expired${on(invitation.expiresAt)}.`
    case 'Revoked':
      return `Sent to ${invitation.email}; revoked${on(invitation.revokedAt)}${by(invitation.revokedByName)}.`
  }
}
