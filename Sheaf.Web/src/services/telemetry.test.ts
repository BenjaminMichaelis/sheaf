import { ApplicationInsights, type ITelemetryItem } from '@microsoft/applicationinsights-web'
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

  it('stripUrlFragments_UncaughtErrorOnResetLinkPage_DropsTokenFromUrlAndErrorSource', () => {
    const item = {
      name: 'Microsoft.ApplicationInsights.Exception',
      baseData: {
        properties: {
          url: 'https://app.example/reset-password#user=u1&token=se%2Bcret',
          errorSrc: 'window.onerror@https://app.example/reset-password#user=u1&token=se%2Bcret:12:5',
          lineNumber: 12,
        },
      },
    }

    stripUrlFragments(item)

    expect(item.baseData.properties).toEqual({
      url: 'https://app.example/reset-password',
      errorSrc: 'window.onerror@https://app.example/reset-password:12:5',
      lineNumber: 12,
    })
  })

  it('stripUrlFragments_SdkLoadedOnResetLinkPage_NoItemCarriesToken', () => {
    // The SDK loads while the address bar still holds the link, as it does when the email's link opens the app. A page
    // view and an uncaught error go through the real SDK and are captured after this initializer instead of being sent.
    window.history.replaceState(null, '', '/reset-password#user=u1&token=se%2Bcret')
    const captured: ITelemetryItem[] = []

    const appInsights = new ApplicationInsights({
      config: { connectionString: 'InstrumentationKey=00000000-0000-0000-0000-000000000000' },
    })

    appInsights.addTelemetryInitializer(stripUrlFragments)
    appInsights.addTelemetryInitializer(item => {
      captured.push(item)

      return false
    })

    try {
      appInsights.loadAppInsights()
      appInsights.trackPageView()
      appInsights.appInsights._onerror({
        message: 'boom',
        url: window.location.href,
        lineNumber: 12,
        columnNumber: 5,
        error: new Error('boom'),
      })
    } finally {
      appInsights.unload(false)
      window.history.replaceState(null, '', '/')
    }

    expect(captured.map(item => item.baseType)).toEqual(['PageviewData', 'ExceptionData'])

    for (const item of captured) {
      // The SDK keeps tags as named keys on an array, which JSON.stringify skips, so they are spread into an object.
      const sent = JSON.stringify({ item, tags: { ...item.tags } })

      expect(sent).not.toContain('token')
      expect(sent).toContain('/reset-password')
      expect(item.ext?.trace?.name).toBe('/reset-password')
    }
  })

  it('stripUrlFragments_ItemWithoutAddresses_LeavesItUnchanged', () => {
    const item = { name: 'Microsoft.ApplicationInsights.Event', baseData: { name: 'clicked' } }

    stripUrlFragments(item)

    expect(item.baseData).toEqual({ name: 'clicked' })
  })
})
