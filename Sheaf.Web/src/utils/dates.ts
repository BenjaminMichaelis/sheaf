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

const HOUR_MS = 60 * 60 * 1000

const DAY_MS = 24 * HOUR_MS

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
 * churchDateOf, and the same instant as the API's ChurchCalendar.StartOf for the clock changes checked since 1990 (Samoa's 2011\n * jump across the date line aside). Midnight is tried at the offset in force
 * before the day and at the one after it, and the earlier one that exists is the start: where midnight happens twice
 * that is its first occurrence. Where midnight doesn't happen at all (the clocks skip it, or even the whole date), the
 * day begins with its first instant, or the next date's if it has none.
 */
export function startOfChurchDay(date: string, timeZoneId: string): string {
  const { year, month, day } = partsOf(date)
  const midnightUtc = Date.UTC(year, month - 1, day)

  const midnights = [zoneOffset(midnightUtc - DAY_MS, timeZoneId), zoneOffset(midnightUtc + DAY_MS, timeZoneId)].flatMap(offset => {
    const instant = midnightUtc - offset

    // A midnight exists at an offset only if that offset is the one in force then; otherwise the search below finds
    // the day's first instant, even if a clock change spans midnight.
    return zoneOffset(instant, timeZoneId) === offset && churchDateOf(new Date(instant), timeZoneId) === date ? [instant] : []
  })

  if (midnights.length > 0) return new Date(Math.min(...midnights)).toISOString()

  // No midnight that day: the first instant whose date is this one or later (dates in YYYY-MM-DD sort as strings).
  // Offsets are within 14 hours of UTC, so it lies within 15 hours of UTC midnight.
  let before = midnightUtc - 15 * HOUR_MS
  let after = midnightUtc + 15 * HOUR_MS

  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2)

    if (churchDateOf(new Date(middle), timeZoneId) >= date) after = middle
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
