import { describe, expect, it } from 'vitest'
import { parseResetLink } from './resetLink'

describe('parseResetLink', () => {
  it('parseResetLink_AccountAndEncodedTokenInFragment_ReadsBoth', () => {
    expect(parseResetLink('#user=u-1&token=a%2Bb%2Fc%3D')).toEqual({ userId: 'u-1', token: 'a+b/c=' })
  })

  it.each(['', '#user=u-1', '#token=abc'])('parseResetLink_MissingPart_%s_ReturnsNull', hash => {
    expect(parseResetLink(hash)).toBeNull()
  })
})
