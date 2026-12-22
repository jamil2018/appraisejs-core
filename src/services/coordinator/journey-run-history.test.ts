import { expect, it } from 'vitest'
import { sequence } from './journey-run-history'

const fields = { result: 'FAILED', status: 'COMPLETED', browserEngine: 'CHROMIUM', reports: [] }
function cycle(id: string, start: number, end: number | null, source: string | null = null) {
  const startedAt = new Date(start)
  const testRun = {
    ...fields,
    runId: id,
    runtimeCapsule: null,
    runtimeCapsuleExecutionAttempt: { startedAt, completedAt: end === null ? null : new Date(end), state: 'COMPLETED' },
  }
  return { id, startedAt, predecessorExecutionCycleId: source, testRuns: [{ testRunId: id, testRun }] }
}
it('counts distinct starts and linked retries, preserving parallel overlap and gaps', () => {
  const first = cycle('first', 0, 5000)
  first.testRuns.push(...first.testRuns, ...cycle('other', 1000, 3000).testRuns)
  const independent = cycle('independent', 7000, 8000)
  const retry = cycle('retry', 9000, 11000, 'first')
  const s = sequence([retry, first, independent], 'project')
  expect(s).toMatchObject({ started: 4, count: 4, retries: 1, summedMs: 10000, spanMs: 11000, missingManifests: 4 })
  expect(s.history.map(h => h.source)).toEqual([undefined, undefined, 1])
})
it('does not infer duration or invocation from a reservation', () => {
  const reserved = {
    ...cycle('b', 3, 4, 'a'),
    testRuns: [
      {
        testRunId: 'b',
        testRun: { ...fields, runId: 'b', runtimeCapsule: null, runtimeCapsuleExecutionAttempt: null },
      },
    ],
  }
  expect(sequence([cycle('a', 1, 2), reserved], 'p')).toMatchObject({
    started: 1,
    retries: 0,
    summedMs: null,
    spanMs: null,
  })
  expect(sequence([cycle('a', 4, 3)], 'p').summedMs).toBeNull()
  expect(sequence([cycle('a', 4, null)], 'p').spanMs).toBeNull()
})
