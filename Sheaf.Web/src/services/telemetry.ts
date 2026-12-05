import { ApplicationInsights, type ITelemetryItem } from '@microsoft/applicationinsights-web'

let appInsights: ApplicationInsights | undefined

export function initTelemetry(): void {
  const connectionString = __APPLICATIONINSIGHTS_CONNECTION_STRING__

  if (!connectionString) {
    return
  }

  appInsights = new ApplicationInsights({
    config: {
      connectionString,
      enableAutoRouteTracking: true,
      enableCorsCorrelation: true,
      enableRequestHeaderTracking: true,
      enableResponseHeaderTracking: true,
    },
  })

  appInsights.loadAppInsights()
  appInsights.addTelemetryInitializer(stripUrlFragments)
}

export function getAppInsights(): ApplicationInsights | undefined {
  return appInsights
}

/** The page and referring page addresses that page views carry. */
const URL_FIELDS = ['uri', 'refUri'] as const

/**
 * Drops the fragment from the addresses an item reports. Invitation links carry their secret token there
 * (utils/invitationLink.ts), and route tracking would otherwise send the landing address as the next page view's
 * referrer. The SDK's own URL redaction only covers query parameters.
 */
export function stripUrlFragments(item: ITelemetryItem): void {
  const data = item.baseData

  if (data === undefined) return

  for (const field of URL_FIELDS) {
    // SAFETY: the SDK types baseData loosely; a page view's uri and refUri are strings when present.
    const value = data[field] as string | undefined

    if (value) data[field] = withoutFragment(value)
  }
}

function withoutFragment(url: string) {
  const start = url.indexOf('#')

  return start === -1 ? url : url.slice(0, start)
}
