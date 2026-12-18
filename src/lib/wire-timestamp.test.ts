import { expect, it } from 'vitest'
import { offsetTimestamp, utcTimestamp } from './wire-timestamp'

it('accepts minute and fractional precision and confines offsets to project manifests', () => {
  for (const time of ['2024-02-29T08:15Z', '2026-03-02T08:15:21.005Z']) {
    expect(utcTimestamp.parse(time)).toBe(time)
    expect(offsetTimestamp.parse(time)).toBe(time)
  }
  for (const time of ['2024-02-29T08:15-0500', '2024-02-29T08:15+05:30']) {
    expect(utcTimestamp.safeParse(time).success).toBe(false)
    expect(offsetTimestamp.parse(time)).toBe(time)
  }
  for (const time of ['2025-02-29T08:15Z', '2024-02-29T24:15Z', '2024-02-29T08:15']) {
    expect(utcTimestamp.safeParse(time).success).toBe(false)
    expect(offsetTimestamp.safeParse(time).success).toBe(false)
  }
})
