import { expect, it } from 'vitest'
import { formatLogsForStorage, parseStoredLogs } from './log-formatter'

it('keeps timestamps, output channels and literal backslashes in stored run logs', () => {
  const timestamp = new Date('2026-05-08T11:23:45.123Z')
  const entries = (['stdout', 'stderr', 'status'] as const).map(type => ({
    type,
    timestamp,
    message: String.raw`C:\new\test`,
  }))
  expect(parseStoredLogs(formatLogsForStorage(entries))).toEqual(entries)
})
it('retains a partial first line when tailing an artifact', () => {
  expect(parseStoredLogs('fragment\r\n[2026-05-08T11:23:45.123Z] [STDERR] failed\n')).toMatchObject([
    { message: 'fragment' },
    { message: 'failed', type: 'stderr' },
  ])
})
