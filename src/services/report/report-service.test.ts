import { readFileSync } from 'fs'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TagType, TestRunIntent, TestRunTestCaseStatus } from '@prisma/client'
import { RECENT_PERIOD_DAYS } from '@/services/shared/constants'

const {
  mockReportFindUnique,
  mockReportFindFirst,
  mockReportCreate,
  mockReportFeatureCreate,
  mockReportFeatureTagCreate,
  mockReportScenarioCreate,
  mockReportScenarioTagCreate,
  mockReportStepCreate,
  mockReportHookCreate,
  mockReportTestCaseCreate,
  mockTestRunFindUnique,
  mockTestCaseFindMany,
  mockTestCaseMetricsFindMany,
  mockTestSuiteFindMany,
  mockTestSuiteMetricsFindMany,
  mockUpdateTestSuiteMetrics,
  mockReadTestRunArtifactText,
} = vi.hoisted(() => ({
  mockReportFindUnique: vi.fn(),
  mockReportFindFirst: vi.fn(),
  mockReportCreate: vi.fn(),
  mockReportFeatureCreate: vi.fn(),
  mockReportFeatureTagCreate: vi.fn(),
  mockReportScenarioCreate: vi.fn(),
  mockReportScenarioTagCreate: vi.fn(),
  mockReportStepCreate: vi.fn(),
  mockReportHookCreate: vi.fn(),
  mockReportTestCaseCreate: vi.fn(),
  mockTestRunFindUnique: vi.fn(),
  mockTestCaseFindMany: vi.fn(),
  mockTestCaseMetricsFindMany: vi.fn(),
  mockTestSuiteFindMany: vi.fn(),
  mockTestSuiteMetricsFindMany: vi.fn(),
  mockUpdateTestSuiteMetrics: vi.fn(),
  mockReadTestRunArtifactText: vi.fn(),
}))

vi.mock('@/config/db-config', () => ({
  default: {
    $transaction(callback: (tx: unknown) => Promise<void>) {
      return callback(this)
    },
    report: {
      findUnique: mockReportFindUnique,
      findFirst: mockReportFindFirst,
      create: mockReportCreate,
    },
    reportFeature: { createMany: mockReportFeatureCreate },
    reportFeatureTag: { createMany: mockReportFeatureTagCreate },
    reportScenario: { createMany: mockReportScenarioCreate },
    reportScenarioTag: { createMany: mockReportScenarioTagCreate },
    reportStep: { createMany: mockReportStepCreate },
    reportHook: { createMany: mockReportHookCreate },
    reportTestCase: { createMany: mockReportTestCaseCreate },
    testRun: { findUnique: mockTestRunFindUnique },
    testCase: { findMany: mockTestCaseFindMany },
    testSuite: { findMany: mockTestSuiteFindMany },
    testCaseMetrics: { findMany: mockTestCaseMetricsFindMany },
    testSuiteMetrics: { findMany: mockTestSuiteMetricsFindMany },
  },
}))

vi.mock('@/lib/metrics/metric-calculator', () => ({
  updateTestSuiteMetrics: mockUpdateTestSuiteMetrics,
}))

vi.mock('@/services/test-run/test-run-artifact-context', () => ({
  createTestRunArtifactAccess: vi.fn(),
  createTestRunArtifactContext: vi.fn(),
  readTestRunArtifactText: mockReadTestRunArtifactText,
}))

import {
  getAllTestCaseMetricsForFilter,
  getAllTestSuiteMetricsForFilter,
  getReportByIdOrThrow,
  storeReportFromFileService,
} from './report-service'

const fixturePath = path.resolve(
  process.cwd(),
  'src/tests/reports/cucumber-b4087079-b7f9-415e-a93b-223a8c9be966-1771525057078.json',
)

function createIdentifierTag(name: string) {
  return {
    id: name,
    name,
    tagExpression: `@${name}`,
    type: TagType.IDENTIFIER,
  }
}

describe('storeReportFromFileService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockReportCreate.mockResolvedValue({ id: 'report-1' })
    mockReportFeatureCreate.mockResolvedValue({ id: 'feature-1' })
    mockReportScenarioCreate.mockResolvedValue({ id: 'scenario-1' })
    mockReportStepCreate.mockResolvedValue({ id: 'step-1' })
    mockReportHookCreate.mockResolvedValue({ id: 'hook-1' })
    mockReportTestCaseCreate.mockResolvedValue({ id: 'rtc-1' })
    mockReadTestRunArtifactText.mockResolvedValue(readFileSync(fixturePath, 'utf8'))
  })

  it('stores a parsed cucumber report, links scenarios to test run test cases, and updates suite metrics', async () => {
    mockTestRunFindUnique.mockResolvedValue({
      id: 'db-run-1',
      runId: 'run-1',
      intent: TestRunIntent.INDEPENDENT,
      name: 'Nightly',
      targetProjectId: 'project-1',
      runtimeCapsule: { id: 'capsule-1' },
      completedAt: new Date('2025-02-01T00:00:00.000Z'),
      startedAt: new Date('2025-01-31T23:00:00.000Z'),
      testCases: [
        {
          id: 'trtc-1',
          testCaseId: 'tc-1',
          testSuiteId: 'suite-1',
          status: TestRunTestCaseStatus.PENDING,
          testCase: {
            id: 'tc-1',
            title: 'Login',
            tags: [createIdentifierTag('tc_2d328a936cf4c446')],
          },
          testSuite: {
            id: 'suite-1',
            name: 'Login Suite',
            tags: [createIdentifierTag('ts_login')],
          },
        },
      ],
    })

    const outcome = await storeReportFromFileService('run-1', fixturePath)

    expect(outcome).toEqual({ success: true, reportId: expect.any(String) })
    expect(mockReportCreate).toHaveBeenCalledWith({
      data: {
        id: outcome.success && outcome.reportId,
        name: 'Test Run Report - Nightly',
        description: 'Report for test run: Nightly',
        reportPath: 'reports/cucumber.json',
        testRunId: 'db-run-1',
        targetProjectId: 'project-1',
      },
    })
    expect(mockReportFeatureCreate).toHaveBeenCalledTimes(1)
    expect(mockReportScenarioCreate).toHaveBeenCalledTimes(1)
    expect(mockReportStepCreate.mock.calls[0][0].data).toHaveLength(6)
    expect(mockReportHookCreate.mock.calls[0][0].data).toHaveLength(2)
    expect(mockReportTestCaseCreate).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          reportId: outcome.success && outcome.reportId,
          testCaseId: 'tc-1',
          testRunTestCaseId: 'trtc-1',
          reportScenarioId: mockReportScenarioCreate.mock.calls[0][0].data[0].id,
          duration: expect.any(String),
        }),
      ],
    })
    expect(mockUpdateTestSuiteMetrics).toHaveBeenCalledWith('suite-1', new Date('2025-02-01T00:00:00.000Z'))
  })

  it('returns test_run_not_found when the run cannot be loaded', async () => {
    mockTestRunFindUnique.mockResolvedValue(null)

    await expect(storeReportFromFileService('run-1', fixturePath)).resolves.toEqual({
      success: false,
      reason: 'test_run_not_found',
      message: 'Test run not found for runId: run-1',
    })
  })
})

describe('getReportByIdOrThrow', () => {
  it('throws when the report is missing', async () => {
    mockReportFindUnique.mockResolvedValue(null)

    await expect(getReportByIdOrThrow('missing', 'project-1')).rejects.toMatchObject({
      message: 'Report not found',
      statusCode: 404,
    })
  })
})

describe('getAllTestCaseMetricsForFilter', () => {
  const baseRows = [
    { id: 'm1', isRepeatedlyFailing: true, isFlaky: false, testCase: {} },
    { id: 'm2', isRepeatedlyFailing: false, isFlaky: true, testCase: {} },
    { id: 'm3', isRepeatedlyFailing: false, isFlaky: false, testCase: {} },
  ]

  beforeEach(() => {
    mockTestCaseMetricsFindMany.mockResolvedValue(baseRows)
  })

  it('returns all rows when filter is empty', async () => {
    const r = await getAllTestCaseMetricsForFilter('', 'project-1')
    expect(r).toHaveLength(3)
  })

  it('filters to repeatedly failing when requested', async () => {
    const r = await getAllTestCaseMetricsForFilter('repeatedlyFailing', 'project-1')
    expect(r.map(x => x.id)).toEqual(['m1'])
  })

  it('filters to flaky when requested', async () => {
    const r = await getAllTestCaseMetricsForFilter('flaky', 'project-1')
    expect(r.map(x => x.id)).toEqual(['m2'])
  })
})

describe('getAllTestSuiteMetricsForFilter', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2025-06-15T12:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns all rows when filter is not notExecutedRecently', async () => {
    const rows = [{ id: 's1', lastExecutedAt: new Date('2025-06-14'), testSuite: {} }]
    mockTestSuiteMetricsFindMany.mockResolvedValue(rows)

    const r = await getAllTestSuiteMetricsForFilter('', 'project-1')
    expect(r).toHaveLength(1)
  })

  it('keeps suites never executed or last run before the recent window', async () => {
    const old = new Date('2025-06-01T12:00:00.000Z')
    const neverExecutedCreatedAt = new Date('2025-05-01T12:00:00.000Z')
    mockTestSuiteFindMany.mockResolvedValue([
      {
        id: 'suite-a',
        createdAt: neverExecutedCreatedAt,
        updatedAt: neverExecutedCreatedAt,
        metrics: null,
      },
      {
        id: 'suite-b',
        createdAt: old,
        updatedAt: old,
        metrics: {
          id: 'metric-b',
          lastExecutedAt: old,
          createdAt: old,
          updatedAt: old,
        },
      },
      {
        id: 'suite-c',
        createdAt: neverExecutedCreatedAt,
        updatedAt: neverExecutedCreatedAt,
        metrics: {
          id: 'metric-c',
          lastExecutedAt: null,
          createdAt: neverExecutedCreatedAt,
          updatedAt: neverExecutedCreatedAt,
        },
      },
    ])

    const r = await getAllTestSuiteMetricsForFilter('notExecutedRecently', 'project-1')
    expect(mockTestSuiteFindMany).toHaveBeenCalledWith({
      where: {
        targetProjectId: 'project-1',
        archivedAt: null,
        OR: [
          {
            metrics: {
              is: null,
            },
          },
          {
            metrics: {
              is: {
                lastExecutedAt: null,
              },
            },
          },
          {
            metrics: {
              is: {
                lastExecutedAt: {
                  lt: new Date('2025-06-08T12:00:00.000Z'),
                },
              },
            },
          },
        ],
      },
      include: {
        tags: true,
        testCases: true,
        metrics: true,
      },
    })
    expect(r.map(x => x.id).sort()).toEqual(['metric-b', 'metric-c', 'unexecuted-suite-a'])
    expect(r.find(x => x.id === 'unexecuted-suite-a')).toMatchObject({
      testSuiteId: 'suite-a',
      lastExecutedAt: null,
    })
    expect(RECENT_PERIOD_DAYS).toBe(7)
  })
})
