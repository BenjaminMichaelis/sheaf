import { describe, expect, it } from 'vitest'
import { churchDateOf, formatChurchDate, formatDate, nextDate, startOfChurchDay } from './dates'

describe('formatChurchDate', () => {
  it('formatChurchDate_InstantAfterMidnightInChurchZone_ShowsChurchCalendarDate', () => {
    // 06:30 UTC on March 1 is 00:30 in Chicago but still February 28 in Los Angeles.
    const instant = '2026-03-01T06:30:00Z'

    expect(formatChurchDate(instant, 'America/Chicago')).toBe(
      new Date(Date.UTC(2026, 2, 1, 12)).toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' }),
    )
    expect(formatChurchDate(instant, 'America/Los_Angeles')).toBe(
      new Date(Date.UTC(2026, 1, 28, 12)).toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' }),
    )
  })
})

describe('churchDateOf', () => {
  it('churchDateOf_InstantAfterMidnightInChurchZone_ReturnsChurchCalendarDate', () => {
    expect(churchDateOf('2026-03-01T06:30:00Z', 'America/Chicago')).toBe('2026-03-01')
    expect(churchDateOf('2026-03-01T06:30:00Z', 'America/Los_Angeles')).toBe('2026-02-28')
  })
})

describe('formatDate', () => {
  it('formatDate_CalendarDate_ShowsThatDateWhateverTheBrowserZone', () => {
    expect(formatDate('2026-03-01')).toBe(new Date(Date.UTC(2026, 2, 1, 12)).toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' }))
  })
})

describe('startOfChurchDay', () => {
  it.each([
    // Chicago is UTC-6 in winter and UTC-5 in summer; Auckland is ahead of UTC, so its day starts the evening before.
    ['2026-01-15', 'America/Chicago', '2026-01-15T06:00:00.000Z'],
    ['2026-07-15', 'America/Chicago', '2026-07-15T05:00:00.000Z'],
    ['2026-07-15', 'Pacific/Auckland', '2026-07-14T12:00:00.000Z'],
    // Clocks change later on these days (spring forward, fall back), so each still starts at its own midnight.
    ['2026-03-08', 'America/Chicago', '2026-03-08T06:00:00.000Z'],
    ['2026-11-01', 'America/Chicago', '2026-11-01T05:00:00.000Z'],
    // Auckland's clocks changed on the day before in UTC terms, so the offset read at UTC midnight is the old one.
    ['2026-09-27', 'Pacific/Auckland', '2026-09-26T12:00:00.000Z'],
    ['2026-04-05', 'Pacific/Auckland', '2026-04-04T11:00:00.000Z'],
    // Santiago and Havana skip midnight on these days, so they begin when the clocks jump (as ChurchCalendarTests expects).
    ['2026-09-06', 'America/Santiago', '2026-09-06T04:00:00.000Z'],
    ['2026-03-08', 'America/Havana', '2026-03-08T05:00:00.000Z'],
    // Beirut is ahead of UTC and skips midnight, so its day begins the evening before in UTC, when the clocks jump.
    ['2026-03-29', 'Asia/Beirut', '2026-03-28T22:00:00.000Z'],
    // Amman fell back from 01:00 to midnight, so midnight happened twice; the day began at the first one.
    ['2021-10-29', 'Asia/Amman', '2021-10-28T21:00:00.000Z'],
  ])('startOfChurchDay_%s_In%s_IsTheFirstInstantOfThatDate', (date, zone, instant) => {
    expect(startOfChurchDay(date, zone)).toBe(instant)
    expect(churchDateOf(instant, zone)).toBe(date)
    expect(churchDateOf(new Date(Date.parse(instant) - 1), zone)).not.toBe(date)
  })
})

describe('startOfChurchDay for a skipped date', () => {
  it('startOfChurchDay_DateTheZoneSkipped_IsTheStartOfTheNextDate', () => {
    // Samoa moved across the date line, going from December 29 straight to December 31, 2011.
    expect(startOfChurchDay('2011-12-30', 'Pacific/Apia')).toBe(startOfChurchDay('2011-12-31', 'Pacific/Apia'))
    expect(churchDateOf(startOfChurchDay('2011-12-30', 'Pacific/Apia'), 'Pacific/Apia')).toBe('2011-12-31')
  })
})

describe('nextDate', () => {
  it.each([
    ['2026-02-28', '2026-03-01'],
    ['2028-02-28', '2028-02-29'],
    ['2026-12-31', '2027-01-01'],
  ])('nextDate_%s_Is%s', (date, next) => {
    expect(nextDate(date)).toBe(next)
  })
})