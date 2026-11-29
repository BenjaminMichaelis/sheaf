import { describe, expect, it } from 'vitest'
import { effectiveEnd } from './groups'

describe('effectiveEnd', () => {
  it.each([
    [null, null, null],
    ['2026-03-01T06:00:00Z', null, '2026-03-01T06:00:00Z'],
    [null, '2026-05-01T05:00:00Z', '2026-05-01T05:00:00Z'],
    ['2026-03-01T06:00:00Z', '2026-05-01T05:00:00Z', '2026-03-01T06:00:00Z'],
    ['2026-07-01T05:00:00Z', '2026-05-01T05:00:00Z', '2026-05-01T05:00:00Z'],
  ])('effectiveEnd_Own%sGroup%s_Is%s', (own, group, expected) => {
    expect(effectiveEnd(own, group)).toBe(expected)
  })
})
