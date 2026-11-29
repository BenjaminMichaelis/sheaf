/**
 * Formats an instant as a calendar date in the church's time zone, which is how the API defines church dates.
 * Callers wait for the church's zone rather than guessing with the browser's, which can show a different day.
 */
export function formatChurchDate(instant: string, timeZoneId: string): string {
  return new Date(instant).toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: timeZoneId })
}

/**
 * The church calendar date (YYYY-MM-DD, as the API's date fields use) that `instant` falls on in the church's zone.
 * The en-CA locale formats dates as YYYY-MM-DD.
 */
export function churchDateOf(instant: Date | string, timeZoneId: string): string {
  return new Date(instant).toLocaleDateString('en-CA', { timeZone: timeZoneId })
}

/** The year, month and day of a calendar date (YYYY-MM-DD). */
function partsOf(date: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)

  if (!match) throw new Error(`Not a calendar date: ${date}`)

  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }
}

/** How far ahead of UTC the zone's wall clock is at `instant`, in milliseconds. */
function zoneOffset(instant: number, timeZoneId: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timeZoneId,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(instant))

  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(p => p.type === type)?.value ?? 0)
  const wallClock = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'))

  return wallClock - Math.floor(instant / 1000) * 1000
}

/**
 * The instant a church calendar date (YYYY-MM-DD) begins in the church's zone, as an ISO string: the inverse of
 * churchDateOf, and the same instant as the API's ChurchCalendar.StartOf. Midnight there is found from the zone's
 * offset, read twice for days on which the clocks change. Where the clocks skip midnight (as in Santiago), the day
 * begins when they jump, the first instant on that date.
 */
export function startOfChurchDay(date: string, timeZoneId: string): string {
  const { year, month, day } = partsOf(date)
  const midnightUtc = Date.UTC(year, month - 1, day)
  const first = midnightUtc - zoneOffset(midnightUtc, timeZoneId)
  const midnight = midnightUtc - zoneOffset(first, timeZoneId)

  if (churchDateOf(new Date(midnight), timeZoneId) === date) return new Date(midnight).toISOString()

  // Midnight doesn't exist that day, so this is still the day before; the jump comes within a few hours.
  let before = midnight
  let after = midnight + 6 * 60 * 60 * 1000

  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2)

    if (churchDateOf(new Date(middle), timeZoneId) === date) after = middle
    else before = middle
  }

  return new Date(after).toISOString()
}

/** The calendar date after `date` (both YYYY-MM-DD). */
export function nextDate(date: string): string {
  const { year, month, day } = partsOf(date)

  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10)
}

/**
 * Formats a calendar date (YYYY-MM-DD, such as a meeting date). It has no time or zone, so it is formatted as that
 * date in UTC, which never shifts it to the day before or after.
 */
export function formatDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
}
