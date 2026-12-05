import prisma from '@/config/db-config'
import { readDashboardMetricCounts } from '@/lib/metrics/metric-calculator'
import { TestRunStatus, TestRunTestCaseResult, type TestRunResult, type PrismaClient } from '@prisma/client'
import { qualityJourneyIdentifierSchema } from '@/lib/quality-journey/contracts'
import { ServiceError } from '@/services/shared/errors'

/** Stacked bar segments are raw counts; `total` matches passed+failed+cancelled+unknown. */
export type TestSuiteExecutionData = Array<{
  feature: string
  passed: number
  failed: number
  cancelled: number
  unknown: number
  total: number
}>

export type EntityMetrics = {
  testCasesCount: number
  testSuitesCount: number
  runningTestRunsCount: number
  completedTestRunsCount: number
  qualityJourneysCount: number
}

export type ProjectRunOutcomes = {
  projectName: string
  total: number
  counts: Record<TestRunResult, number>
  recent: Array<{ id: string; name: string }>
}

/** Aggregate by completion time, as in recent failed-run metrics. Counts and source rows share a snapshot. */
export async function getProjectRunOutcomes(
  input: { targetProjectId: string; from: Date; through: Date },
  client: PrismaClient = prisma,
): Promise<ProjectRunOutcomes> {
  const { targetProjectId, from, through } = input
  qualityJourneyIdentifierSchema.parse(targetProjectId)
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(through.getTime()) || from > through)
    throw new ServiceError('Enter a valid completion window.', 'VALIDATION', 400)
  const where = { targetProjectId, completedAt: { gte: from, lte: through } }
  return client.$transaction(async tx => {
    const project = await tx.targetProject.findUnique({ where: { id: targetProjectId }, select: { displayName: true } })
    if (!project) throw new ServiceError('Project not found.', 'NOT_FOUND', 404)
    const groups = await tx.testRun.groupBy({ by: ['result'], where, _count: { _all: true } })
    const counts: ProjectRunOutcomes['counts'] = { PASSED: 0, FAILED: 0, BLOCKED: 0, CANCELLED: 0, PENDING: 0 }
    let total = 0
    for (const group of groups) {
      counts[group.result] = group._count._all
      total += group._count._all
    }
    const recent = total
      ? await tx.testRun.findMany({
          where,
          orderBy: [{ completedAt: 'desc' }, { id: 'asc' }],
          take: 5,
          select: { id: true, name: true },
        })
      : []
    return { projectName: project.displayName, total, counts, recent }
  })
}

export async function getDashboardMetrics(targetProjectId: string) {
  return readDashboardMetricCounts(targetProjectId)
}

export async function getEntityMetrics(targetProjectId: string, client: PrismaClient = prisma): Promise<EntityMetrics> {
  const testCases = await client.testCase.count({ where: { targetProjectId, archivedAt: null } })
  const testSuites = await client.testSuite.count({ where: { targetProjectId, archivedAt: null } })
  const runningTestRuns = await client.testRun.count({
    where: {
      targetProjectId,
      status: {
        in: [TestRunStatus.RUNNING, TestRunStatus.QUEUED, TestRunStatus.CANCELLING],
      },
    },
  })
  const completedTestRuns = await client.testRun.count({
    where: { targetProjectId, status: TestRunStatus.COMPLETED },
  })
  const qualityJourneys = await client.qualityJourney.count({ where: { targetProjectId } })

  return {
    testCasesCount: testCases,
    testSuitesCount: testSuites,
    runningTestRunsCount: runningTestRuns,
    completedTestRunsCount: completedTestRuns,
    qualityJourneysCount: qualityJourneys,
  }
}

export async function getRunningTestRunsCount(targetProjectId: string): Promise<number> {
  return prisma.testRun.count({
    where: {
      targetProjectId,
      status: {
        in: [TestRunStatus.RUNNING, TestRunStatus.QUEUED, TestRunStatus.CANCELLING],
      },
    },
  })
}

export async function getTestSuiteExecutionData(
  targetProjectId: string,
  client: PrismaClient = prisma,
): Promise<TestSuiteExecutionData> {
  const testRuns = await client.testRun.findMany({
    where: {
      targetProjectId,
      status: TestRunStatus.COMPLETED,
      completedAt: {
        not: null,
      },
    },
    orderBy: {
      completedAt: 'desc',
    },
    take: 10,
    select: {
      id: true,
    },
  })

  if (testRuns.length === 0) {
    return []
  }

  const testRunIds = testRuns.map(tr => tr.id)

  const reports = await client.report.findMany({
    where: {
      targetProjectId,
      testRunId: {
        in: testRunIds,
      },
    },
    include: {
      testCases: {
        where: { testRunTestCase: { testRun: { targetProjectId }, testCase: { targetProjectId } } },
        include: {
          testRunTestCase: {
            include: {
              testCase: {
                include: {
                  TestSuite: { where: { targetProjectId, module: { targetProjectId } } },
                },
              },
            },
          },
        },
      },
    },
  })

  const suiteDataMap = new Map<
    string,
    {
      name: string
      passed: number
      failed: number
      cancelled: number
      unknown: number
      total: number
    }
  >()

  for (const report of reports) {
    for (const reportTestCase of report.testCases) {
      const testCase = reportTestCase.testRunTestCase.testCase
      const result = reportTestCase.testRunTestCase.result

      for (const testSuite of testCase.TestSuite) {
        const suiteId = testSuite.id
        const suiteName = testSuite.name

        if (!suiteDataMap.has(suiteId)) {
          suiteDataMap.set(suiteId, {
            name: suiteName,
            passed: 0,
            failed: 0,
            cancelled: 0,
            unknown: 0,
            total: 0,
          })
        }

        const suiteData = suiteDataMap.get(suiteId)!
        suiteData.total++

        switch (result) {
          case TestRunTestCaseResult.PASSED:
            suiteData.passed++
            break
          case TestRunTestCaseResult.FAILED:
            suiteData.failed++
            break
          case TestRunTestCaseResult.UNTESTED:
            suiteData.cancelled++
            break
          default:
            suiteData.unknown++
            break
        }
      }
    }
  }

  const result: TestSuiteExecutionData = []

  for (const [, data] of suiteDataMap.entries()) {
    const total = data.total
    if (total === 0) continue

    result.push({
      feature: data.name,
      passed: data.passed,
      failed: data.failed,
      cancelled: data.cancelled,
      unknown: data.unknown,
      total,
    })
  }

  result.sort((a, b) => a.feature.localeCompare(b.feature))

  return result
}
