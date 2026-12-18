import { expect, it } from 'vitest'
import { utcTimestamp } from './utc-timestamp.js'

it('accepts the published UTC precision range and enforces calendar and clock bounds', () => {
  for (const value of ['2024-02-29T12:30Z', '2026-01-01T00:00:00Z', '2026-01-01T23:59:59.123456Z']) {
    expect(utcTimestamp.parse(value)).toBe(value)
  }
  for (const value of ['2025-02-29T12:30Z', '2026-01-01T24:00Z', '2026-01-01T12:00', '2026-01-01T12:00+01:00']) {
    expect(utcTimestamp.safeParse(value).success).toBe(false)
  }
})
