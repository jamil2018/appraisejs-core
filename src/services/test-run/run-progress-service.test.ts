import { beforeEach, describe, expect, it, vi } from 'vitest'

import { readTestRunProgress } from './run-progress-service'

const { findRun, findReport, findProcess } = vi.hoisted(() => ({
  findRun: vi.fn(),
  findReport: vi.fn(),
  findProcess: vi.fn(),
}))

vi.mock('@/config/db-config', () => ({
  default: { testRun: { findFirst: findRun }, reportTestCase: { findFirst: findReport } },
}))
vi.mock('@/lib/test-run/process-manager', () => ({ processManager: { get: findProcess } }))

const testCase = {
  id: 'run-case',
  testCaseId: 'case',
  testSuiteId: 'suite',
  testCase: { title: 'Checkout' },
  reportTestCases: [],
  status: 'PENDING',
  result: 'UNTESTED',
}
const run = { id: 'stored-run', runId: 'public-run', name: 'Run', status: 'RUNNING', result: 'PENDING' }

describe('readTestRunProgress', () => {
  beforeEach(() => vi.resetAllMocks())

  it('only uses live events for the exact selected suite and case', async () => {
    findRun.mockResolvedValue({ ...run, testCases: [testCase, { ...testCase, id: 'other', testSuiteId: 'other' }] })
    const event = (suiteId: string, label: string) =>
      JSON.stringify({
        event: 'appraise.runtime.step/v1',
        data: {
          caseId: 'case',
          suiteId,
          attemptId: 'attempt',
          index: 0,
          total: 2,
          title: 'Guest checkout',
          label,
          status: 'RUNNING',
        },
      })
    findProcess.mockReturnValue({ output: { stdout: [event('suite', 'Open checkout'), event('foreign', 'Foreign')] } })
    const progress = await readTestRunProgress('public-run', 'project')
    expect(findRun.mock.calls[0]?.[0].where.targetProjectId).toBe('project')
    expect(progress?.cases).toMatchObject([
      { id: 'run-case', state: 'RUNNING', currentStep: 'Open checkout' },
      { id: 'other', state: 'QUEUED' },
    ])
    expect(progress?.selected).toMatchObject({ id: 'run-case', source: 'live', totalSteps: 2 })
    expect(findReport).not.toHaveBeenCalled()
  })

  it('uses the linked report for finished steps and does not reattribute stale process output', async () => {
    findRun.mockResolvedValue({
      ...run,
      status: 'COMPLETED',
      result: 'FAILED',
      testCases: [
        {
          ...testCase,
          status: 'COMPLETED',
          result: 'FAILED',
          reportTestCases: [{ reportScenario: { name: 'Guest checkout' } }],
        },
      ],
    })
    findReport.mockResolvedValue({
      reportScenario: {
        name: 'Guest checkout',
        steps: [{ name: 'Confirm order', status: 'FAILED', errorMessage: 'Missing order ID' }],
      },
    })
    const progress = await readTestRunProgress('public-run', 'project', 'run-case')
    expect(progress).toMatchObject({
      result: 'FAILED',
      cases: [{ state: 'FAILED', title: 'Guest checkout' }],
      selected: {
        source: 'report',
        steps: [{ index: 0, label: 'Confirm order', state: 'FAILED', error: 'Missing order ID' }],
      },
    })
    expect(findProcess).not.toHaveBeenCalled()
    expect(findReport.mock.calls[0]?.[0].where).toMatchObject({
      testRunTestCaseId: 'run-case',
      report: { testRunId: 'stored-run', targetProjectId: 'project' },
    })
  })

  it('returns no projection for a missing run', async () => {
    findRun.mockResolvedValue(null)
    await expect(readTestRunProgress('public-run', 'other-project')).resolves.toBeNull()
    expect(findProcess).not.toHaveBeenCalled()
  })
})
