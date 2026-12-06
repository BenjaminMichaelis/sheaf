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

  // Added before loading, so nothing tracked during load skips it.
  appInsights.addTelemetryInitializer(stripUrlFragments)
  appInsights.loadAppInsights()
}

export function getAppInsights(): ApplicationInsights | undefined {
  return appInsights
}

/** The page and referring page addresses that page views carry. */
const URL_FIELDS = ['uri', 'refUri'] as const

/**
 * Drops the fragment from the addresses an item reports. Invitation and password reset links carry their secret token
 * there (utils/invitationLink.ts, utils/resetLink.ts), and route tracking would otherwise send the landing address as
 * the next page view's referrer. The SDK's own URL redaction only covers query parameters.
 */
export function stripUrlFragments(item: ITelemetryItem): void {
  const data = item.baseData

  if (data) {
    for (const field of URL_FIELDS) {
      // SAFETY: the SDK types baseData loosely; a page view's uri and refUri are strings when present.
      const value = data[field] as string | undefined

      if (value) data[field] = withoutFragment(value)
    }
  }

  // An uncaught error reports the page address as url, and inside errorSrc as "window.onerror@<address>:<line>:<column>"
  // (AnalyticsPlugin._onerror), so a landing page's error would carry it. trackException puts these custom properties
  // both in baseData.properties and in item.data, and the sender copies item.data over baseData.properties, so both
  // copies are cleaned.
  // SAFETY: the SDK types baseData.properties loosely; url and errorSrc are strings when present.
  stripErrorAddresses(data?.properties as ErrorAddresses | undefined)
  // SAFETY: item.data holds the same custom properties, typed just as loosely.
  stripErrorAddresses(item.data as ErrorAddresses | undefined)

  // Every item names its operation after the page, pathname plus hash (core's createDistributedTraceContext), and the
  // sender sends that name as the ai.operation.name tag.
  // SAFETY: the SDK types ext loosely; the trace context's name is a string when present.
  const trace = item.ext?.trace as { name?: string } | undefined

  if (trace?.name) trace.name = withoutFragment(trace.name)

  // SAFETY: the SDK types tags loosely; ai.operation.name is a string when present.
  const operationName = item.tags?.[OPERATION_NAME_TAG] as string | undefined

  if (item.tags && operationName) item.tags[OPERATION_NAME_TAG] = withoutFragment(operationName)
}

const OPERATION_NAME_TAG = 'ai.operation.name'

function stripErrorAddresses(properties: ErrorAddresses | undefined) {
  if (properties === undefined) return

  if (properties.url) properties.url = withoutFragment(properties.url)

  if (properties.errorSrc) properties.errorSrc = properties.errorSrc.replace(FRAGMENT_BEFORE_POSITION, '')
}

/** The address fields an uncaught error's telemetry properties carry. */
interface ErrorAddresses {
  url?: string
  errorSrc?: string
}

/** A fragment up to the ":line:column" that follows the address in errorSrc. Links URL-encode their values, so a fragment has no ':' or spaces. */
const FRAGMENT_BEFORE_POSITION = /#[^\s:]*/g

function withoutFragment(url: string) {
  const start = url.indexOf('#')

  return start === -1 ? url : url.slice(0, start)
}
