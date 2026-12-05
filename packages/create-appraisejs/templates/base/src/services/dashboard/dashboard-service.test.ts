import { describe, expect, it, vi } from 'vitest'
import { TestRunTestCaseResult } from '@prisma/client'
import { getDashboardMetrics, getEntityMetrics, getTestSuiteExecutionData } from './dashboard-service'

const { readDashboardMetricCountsMock } = vi.hoisted(() => ({
  readDashboardMetricCountsMock: vi.fn(),
}))

vi.mock('@/config/db-config', () => ({
  default: {
    testRun: { findMany: vi.fn(), count: vi.fn() },
    testCase: { count: vi.fn() },
    testSuite: { count: vi.fn() },
    qualityJourney: { count: vi.fn() },
    report: { findMany: vi.fn() },
  },
}))

vi.mock('@/lib/metrics/metric-calculator', () => ({
  readDashboardMetricCounts: readDashboardMetricCountsMock,
}))

import prisma from '@/config/db-config'

describe('getDashboardMetrics', () => {
  it('returns the read-only aggregates for the selected project', async () => {
    const metrics = {
      failedRecentRunsCount: 0,
      repeatedlyFailingTestsCount: 0,
      flakyTestsCount: 0,
      suitesNotExecutedRecentlyCount: 0,
    }
    readDashboardMetricCountsMock.mockResolvedValue(metrics)

    await expect(getDashboardMetrics('project-1')).resolves.toBe(metrics)

    expect(readDashboardMetricCountsMock).toHaveBeenCalledExactlyOnceWith('project-1')
  })
})

describe('getEntityMetrics', () => {
  it('counts the entities in the selected project', async () => {
    vi.mocked(prisma.testCase.count).mockResolvedValue(2)
    vi.mocked(prisma.testSuite.count).mockResolvedValue(3)
    vi.mocked(prisma.testRun.count).mockResolvedValueOnce(1).mockResolvedValueOnce(4)
    vi.mocked(prisma.qualityJourney.count).mockResolvedValue(2)

    await expect(getEntityMetrics('project-1')).resolves.toEqual({
      testCasesCount: 2,
      testSuitesCount: 3,
      runningTestRunsCount: 1,
      completedTestRunsCount: 4,
      qualityJourneysCount: 2,
    })
    expect(prisma.testCase.count).toHaveBeenCalledWith({ where: { targetProjectId: 'project-1', archivedAt: null } })
    expect(prisma.testSuite.count).toHaveBeenCalledWith({ where: { targetProjectId: 'project-1', archivedAt: null } })
    expect(prisma.qualityJourney.count).toHaveBeenCalledWith({ where: { targetProjectId: 'project-1' } })
  })
})

describe('getTestSuiteExecutionData', () => {
  it('returns empty array when no completed test runs', async () => {
    vi.mocked(prisma.testRun.findMany).mockResolvedValue([] as never)
    await expect(getTestSuiteExecutionData('project-1')).resolves.toEqual([])
    expect(prisma.report.findMany).not.toHaveBeenCalled()
  })

  it('aggregates per-suite counts from reports', async () => {
    vi.mocked(prisma.testRun.findMany).mockResolvedValue([{ id: 'run-1' }] as never)
    vi.mocked(prisma.report.findMany).mockResolvedValue([
      {
        id: 'rep-1',
        testCases: [
          {
            testRunTestCase: {
              result: TestRunTestCaseResult.PASSED,
              testCase: {
                TestSuite: [{ id: 'suite-a', name: 'Alpha' }],
              },
            },
          },
          {
            testRunTestCase: {
              result: TestRunTestCaseResult.FAILED,
              testCase: {
                TestSuite: [{ id: 'suite-a', name: 'Alpha' }],
              },
            },
          },
          {
            testRunTestCase: {
              result: TestRunTestCaseResult.UNTESTED,
              testCase: {
                TestSuite: [{ id: 'suite-b', name: 'Beta' }],
              },
            },
          },
        ],
      },
    ] as never)

    const data = await getTestSuiteExecutionData('project-1')

    expect(data).toHaveLength(2)
    const alpha = data.find(d => d.feature === 'Alpha')
    const beta = data.find(d => d.feature === 'Beta')
    expect(alpha).toMatchObject({
      passed: 1,
      failed: 1,
      cancelled: 0,
      unknown: 0,
      total: 2,
    })
    expect(beta).toMatchObject({
      passed: 0,
      failed: 0,
      cancelled: 1,
      unknown: 0,
      total: 1,
    })
  })

  it('maps non-pass/fail/untested results to unknown', async () => {
    vi.mocked(prisma.testRun.findMany).mockResolvedValue([{ id: 'run-1' }] as never)
    vi.mocked(prisma.report.findMany).mockResolvedValue([
      {
        id: 'rep-1',
        testCases: [
          {
            testRunTestCase: {
              result: 'OTHER' as TestRunTestCaseResult,
              testCase: {
                TestSuite: [{ id: 'suite-x', name: 'Gamma' }],
              },
            },
          },
        ],
      },
    ] as never)

    const data = await getTestSuiteExecutionData('project-1')
    expect(data).toEqual([
      expect.objectContaining({
        feature: 'Gamma',
        passed: 0,
        failed: 0,
        cancelled: 0,
        unknown: 1,
        total: 1,
      }),
    ])
  })
})
