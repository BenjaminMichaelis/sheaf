import { afterEach, describe, expect, it } from 'vitest'
import {
  ACCEPT_INVITATION_PATH,
  heldInvitationLink,
  holdInvitationLink,
  parseInvitationLink,
  pathAfterSignIn,
  releaseInvitationLink,
} from './invitationLink'

afterEach(() => releaseInvitationLink())

describe('parseInvitationLink', () => {
  it('parseInvitationLink_ChurchInQueryAndTokenInFragment_ReadsBoth', () => {
    expect(parseInvitationLink('?church=c-1', '#token=abc_-1')).toEqual({ churchId: 'c-1', token: 'abc_-1' })
  })

  it.each([
    ['', '#token=abc'],
    ['?church=c-1', ''],
    ['?church=c-1&token=abc', ''],
  ])('parseInvitationLink_MissingPart_%s%s_ReturnsNull', (search, hash) => {
    expect(parseInvitationLink(search, hash)).toBeNull()
  })
})

describe('held invitation link', () => {
  it('pathAfterSignIn_LinkHeld_ReturnsToTheInvitationUntilReleased', () => {
    expect(pathAfterSignIn()).toBe('/')

    holdInvitationLink({ churchId: 'c-1', token: 'abc' })

    expect(heldInvitationLink()).toEqual({ churchId: 'c-1', token: 'abc' })
    expect(pathAfterSignIn()).toBe(ACCEPT_INVITATION_PATH)

    releaseInvitationLink()

    expect(heldInvitationLink()).toBeNull()
    expect(pathAfterSignIn()).toBe('/')
  })
})
