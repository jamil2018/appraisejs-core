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
it('opens, lists and closes a run without raw errors or generated operation metadata', () => {
  expect(executionMessages(cycle, [report])).toEqual({
    messages: ['I’m running the approved tests in Chromium.', '1 test finished: 0 passed, 1 failed.'],
    steps: [
      { text: 'Open / as a visitor' },
      { text: 'Check that “Orders” is visible · Failed', failed: true },
      { text: 'Check order · Skipped', failed: true },
    ],
  })
  expect(executionMessages({ ...cycle, status: 'RUNNING', testRuns: [{ ...run, status: 'RUNNING' }] }, [])).toEqual({
    messages: ['I’m running the approved tests in Chromium.'],
    steps: [],
  })
})
it('never carries forward outcomes from another run or unverified evidence', () => {
  for (const mismatch of [
    { executionCycleId: 'old' },
    { testRunId: 'other' },
    { runId: 'stale' },
    { outcome: 'UNVERIFIED' as const },
  ]) {
    const { messages, steps } = executionMessages(cycle, [{ ...report, ...mismatch }])
    expect(steps).toEqual([{ text: 'Finished, but the step results could not be verified', failed: true }])
    expect(messages[1]).toBe('The tests finished. Their results still need to be confirmed.')
  }
  const cancelled = executionMessages({ ...cycle, status: 'CANCELLED', testRuns: [{ ...run, status: 'CANCELLED' }] }, [
    report,
  ])
  expect(cancelled.messages[1]).toBe('The test run was cancelled.')
  expect(cancelled.steps).toEqual([{ text: 'Cancelled', failed: true }])
})
it('only records confirmed preparation rechecks', () => {
  const check = { operation: 'preparation_recheck', status: 'VERIFIED', time: '2026-01-01' }
  expect(preparationMessages([], [check])).toEqual([{ text: 'Checked the approved page again' }])
  expect(preparationMessages([], [check, { ...check, status: 'FAILED' }])).toEqual([])
})
