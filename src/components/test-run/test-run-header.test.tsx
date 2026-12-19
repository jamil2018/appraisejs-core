// @vitest-environment jsdom

import { act, render, screen } from '@testing-library/react'
import { TestRunResult, TestRunStatus, TestRunTestCaseResult } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { TestRunHeader } from './test-run-header'
import { TestRunLiveProvider } from './test-run-live-provider'
import type { TestRunDetailsData } from './test-run-details-helpers'

const { getTestRunByIdAction, getTestRunStatusAction } = vi.hoisted(() => ({
  getTestRunByIdAction: vi.fn(),
  getTestRunStatusAction: vi.fn(),
}))
vi.mock('@/actions/test-run/test-run-status-actions', () => ({ getTestRunStatusAction }))

vi.mock('@/actions/test-run/test-run-actions', () => ({
  getTestRunByIdAction,
}))

import '@/test/setup-motion-react-mocks'

const completedRunAt = new Date('2024-01-01T00:00:10.000Z')

function createTestRun(overrides?: Partial<TestRunDetailsData>): TestRunDetailsData {
  return {
    id: 'run-db-id',
    runId: 'run-1',
    targetProjectId: 'project-1',
    name: 'Nightly run',
    startedAt: new Date('2024-01-01T00:00:00.000Z'),
    completedAt: null,
    status: TestRunStatus.RUNNING,
    result: TestRunResult.PENDING,
    evidenceHealth: 'valid',
    updatedAt: new Date('2024-01-01T00:00:00.000Z'),
    environmentId: 'env-1',
    testWorkersCount: 2,
    browserEngine: 'CHROMIUM',
    logPath: null,
    reportPath: null,
    testCases: [],
    tags: [],
    environment: {
      id: 'env-1',
      name: 'Staging',
      baseUrl: 'https://example.com',
      apiBaseUrl: null,
      username: null,
      passwordEnvironmentVariable: null,
      credentialState: 'NONE',
      createdAt: new Date('2024-01-01T00:00:00.000Z'),
      updatedAt: new Date('2024-01-01T00:00:00.000Z'),
    },
    reports: [],
    ...overrides,
  } as TestRunDetailsData
}

describe('TestRunHeader', () => {
  beforeEach(() => {
    vi.useRealTimers()
    getTestRunByIdAction.mockReset()
    getTestRunStatusAction.mockReset()
  })

  it('shows unresolved termination while the saved run is still running and pending', () => {
    const run = createTestRun({
      runSummary: { target: 'Synthetic target', attempt: null, neverStarted: false, ownershipUnconfirmed: true },
    })
    render(<TestRunHeader initialTestRun={run} />)
    expect(screen.getByRole('heading', { name: 'Termination unverified' })).toBeInTheDocument()
    expect(screen.getByText('Needs attention')).toBeInTheDocument()
    expect(run.status).toBe(TestRunStatus.RUNNING)
    expect(run.result).toBe(TestRunResult.PENDING)
  })

  it('does not promise a report for an infrastructure failure without one', () => {
    render(
      <TestRunHeader
        initialTestRun={createTestRun({
          status: TestRunStatus.COMPLETED,
          result: TestRunResult.FAILED,
          evidenceHealth: 'infrastructure_failure',
        })}
      />,
    )
    expect(screen.getByRole('button', { name: /report not available/i })).toBeDisabled()
  })

  it('refreshes report state after a completed run publishes a report', async () => {
    vi.useFakeTimers()
    getTestRunByIdAction.mockResolvedValue({
      status: 200,
      data: createTestRun({
        status: TestRunStatus.COMPLETED,
        result: TestRunResult.PASSED,
        completedAt: completedRunAt,
        reports: [
          {
            id: 'report-1',
            name: 'Nightly report',
            description: null,
            reportPath: null,
            testRunId: 'run-db-id',
            targetProjectId: 'project-1',
            createdAt: completedRunAt,
            updatedAt: completedRunAt,
          },
        ],
      }),
    })

    const initialTestRun = createTestRun({
      status: TestRunStatus.COMPLETED,
      result: TestRunResult.PASSED,
      completedAt: completedRunAt,
    })

    getTestRunStatusAction.mockResolvedValue({
      status: 200,
      success: true,
      data: {
        id: initialTestRun.id,
        status: initialTestRun.status,
        result: initialTestRun.result,
        reportAvailable: true,
        testCases: [],
      },
    })
    render(
      <TestRunLiveProvider initialTestRun={initialTestRun}>
        <TestRunHeader initialTestRun={initialTestRun} />
      </TestRunLiveProvider>,
    )

    expect(screen.getByRole('button', { name: /generating report/i })).toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })

    expect(getTestRunByIdAction).toHaveBeenCalledWith('run-db-id', 'project-1')
    expect(screen.getByRole('link', { name: /view report/i })).toBeInTheDocument()
  })

  it('shows recorded failure and scopes the Journey action to the run', () => {
    render(
      <TestRunHeader
        initialTestRun={createTestRun({
          status: TestRunStatus.COMPLETED,
          result: TestRunResult.FAILED,
          testCases: [
            {
              id: 'case-1',
              result: TestRunTestCaseResult.FAILED,
              recordedTitle: 'Guest checkout',
              testCase: { title: 'Renamed checkout', description: 'Edited after run' },
            },
          ] as never,
        })}
      />,
    )

    expect(screen.getByRole('heading', { name: 'Run failed' })).toBeInTheDocument()
    expect(screen.getByText('Guest checkout')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Use in a Journey' })).toHaveAttribute(
      'href',
      '/quality-journeys/new?record=run-db-id&kind=test-run&project=project-1',
    )
  })

  it('shows a missing report when a completed attempt has no report to open', () => {
    render(
      <TestRunHeader
        initialTestRun={createTestRun({
          status: 'COMPLETED',
          result: 'FAILED',
          evidenceHealth: 'invalid_missing_report',
        })}
      />,
    )
    expect(screen.getByRole('button', { name: /report not available/i })).toBeDisabled()
    expect(screen.queryByText(/generating report/i)).toBeNull()
  })

  it.each([
    ['CANCELLED', true, 'Checks didn’t run', 'No execution evidence expected'],
    ['CANCELLED', false, 'Run cancelled', 'Missing Cucumber report artifact'],
    ['QUEUED', false, 'Run result pending', 'Awaiting report'],
  ] as const)(
    'explains %s with neverStarted=%s in the embedded artifact',
    (status, neverStarted, outcome, evidence) => {
      render(
        <TestRunHeader
          artifactView
          initialTestRun={createTestRun({
            status,
            result: status === 'CANCELLED' ? 'CANCELLED' : 'PENDING',
            evidenceHealth: 'invalid_missing_report',
            runSummary: {
              target: 'Frozen checkout · http://localhost:4077',
              attempt: { id: 'checkout-attempt', state: 'PREPARED' },
              neverStarted,
            },
          })}
        />,
      )
      expect(screen.getByRole('heading', { name: outcome })).toBeVisible()
      expect(screen.getByText(evidence)).toBeVisible()
      expect(screen.getByText('Frozen checkout · http://localhost:4077')).toBeVisible()
      expect(screen.getByText(/checkout-attempt/)).toBeVisible()
    },
  )

  it('labels unexecuted cases as pending while a run is queued', () => {
    render(
      <TestRunHeader
        initialTestRun={createTestRun({
          status: TestRunStatus.QUEUED,
          testCases: [
            {
              id: 'case-2',
              result: TestRunTestCaseResult.UNTESTED,
              testCase: { title: 'Search', description: 'Search flow' },
            },
          ] as never,
        })}
      />,
    )

    expect(screen.getByRole('heading', { name: 'Run result pending' })).toBeInTheDocument()
    expect(screen.getByText('0 passed · 0 failed · 1 pending')).toBeInTheDocument()
  })
})
