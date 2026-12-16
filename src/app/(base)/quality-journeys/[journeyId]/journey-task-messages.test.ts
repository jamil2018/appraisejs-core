import { it, expect } from 'vitest'
import { executionMessages, preparationMessages } from './journey-task-messages'

const run = {
  testRunId: 'test',
  runId: 'run',
  status: 'COMPLETED' as const,
  result: 'FAILED' as const,
  bindingStatus: 'COMPLETED',
  scenarioRevisionId: 'scenario',
}
const cycle = {
  id: 'cycle',
  status: 'COMPLETED',
  browserEngine: 'CHROMIUM' as const,
  environmentId: 'env',
  testRuns: [run],
  evidence: [],
}
const report = {
  executionCycleId: 'cycle',
  testRunId: 'test',
  runId: 'run',
  outcome: 'FAILED' as const,
  steps: (['PASSED', 'FAILED', 'SKIPPED'] as const).map((status, i) => ({
    id: String(i),
    label: [
      'THEN Open / as a visitor [operation 1: Navigate to URL]',
      'THEN Find “Orders” on the page [operation 2: Assert visible]',
      'THEN Check order',
    ][i],
    status,
    errorMessage: 'unfiltered diagnostic',
    reportHref: '/report',
  })),
}
it('reports individual verified outcomes without raw errors or generated operation metadata', () => {
  expect(executionMessages(cycle, [report])).toEqual([
    'Chromium reported 3 steps.',
    'Step 1 · Open / as a visitor · Passed',
    'Step 2 · Check that “Orders” is visible · Failed',
    'Step 3 · Check order · Skipped',
  ])
})
it('never carries forward outcomes from another run or unverified evidence', () => {
  for (const mismatch of [
    { executionCycleId: 'old' },
    { testRunId: 'other' },
    { runId: 'stale' },
    { outcome: 'UNVERIFIED' as const },
  ]) {
    expect(executionMessages(cycle, [{ ...report, ...mismatch }])).toEqual([
      'Test run finished. Step results could not be verified.',
    ])
  }
  expect(
    executionMessages({ ...cycle, status: 'CANCELLED', testRuns: [{ ...run, status: 'CANCELLED' }] }, [report]),
  ).toEqual(['Test run cancelled.'])
})
it('only records confirmed preparation rechecks', () => {
  const check = { operation: 'preparation_recheck', status: 'VERIFIED', time: '2026-01-01' }
  expect(preparationMessages([], [check])).toEqual(['Rechecked the approved page against the scenario.'])
  expect(preparationMessages([], [check, { ...check, status: 'FAILED' }])).toEqual([])
})
