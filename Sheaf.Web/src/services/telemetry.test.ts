import { describe, expect, it } from 'vitest'
import { stripUrlFragments } from './telemetry'

describe('stripUrlFragments', () => {
  it('stripUrlFragments_PageViewFromInvitationLink_DropsTokenFromUriAndReferrer', () => {
    const item = {
      name: 'Microsoft.ApplicationInsights.PageView',
      baseData: {
        uri: 'https://app.example/invitations/accept',
        refUri: 'https://app.example/invitations/accept?church=c1#token=secret',
      },
    }

    stripUrlFragments(item)

    expect(item.baseData).toEqual({
      uri: 'https://app.example/invitations/accept',
      refUri: 'https://app.example/invitations/accept?church=c1',
    })
  })

  it('stripUrlFragments_ItemWithoutAddresses_LeavesItUnchanged', () => {
    const item = { name: 'Microsoft.ApplicationInsights.Event', baseData: { name: 'clicked' } }

    stripUrlFragments(item)

    expect(item.baseData).toEqual({ name: 'clicked' })
  })
})
