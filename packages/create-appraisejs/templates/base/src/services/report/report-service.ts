import { randomUUID } from 'node:crypto'
import { moduleReportWhere } from '@/services/module/module-execution-scope'
import prisma from '@/config/db-config'
import { entityQuery } from '@/lib/entity-search'
import {
  appliedPageLimit,
  decodePageCursor,
  encodePageCursor,
  pageFromItems,
  type Page,
  type PageRequest,
} from '@/lib/pagination'
import {
  parseCucumberReportText,
  getStepStatusEnum,
  getStepKeywordEnum,
  type ParsedReport,
} from '@/lib/test-run/report-parser'
import type { Prisma, PrismaClient } from '@prisma/client'
import { updateTestSuiteMetrics } from '@/lib/metrics/metric-calculator'
import {
  independentScenarioMatcher,
  requiresFrozenJourneyMatching,
  validateFrozenJourneySelection,
  reconcileFrozenJourneyReport,
} from '@/lib/test-run/matching'
import { RECENT_PERIOD_DAYS } from '@/services/shared/constants'
import { ServiceError } from '@/services/shared/errors'
import {
  reportDetailInclude,
  reportListInclude,
  type ReportDetailWithRelations,
  type ReportWithRelations,
} from '@/types/report'
import {
  createTestRunArtifactAccess,
  createTestRunArtifactContext,
  readTestRunArtifactText,
} from '@/services/test-run/test-run-artifact-context'

export type StoreReportOutcome =
  | { success: true; reportId: string }
  | { success: false; reason: 'file_not_found' | 'test_run_not_found' | 'storage_failed'; message: string }

type ReportStorageTestRun = Prisma.TestRunGetPayload<{
  include: {
    targetProject: true
    runtimeCapsule: true
    qualityJourneyExecutionBinding: { include: { executionCycle: true } }
    testCases: {
      include: {
        testCase: {
          include: {
            tags: true
          }
        }
        testSuite: {
          include: {
            tags: true
          }
        }
      }
    }
  }
}>

type ParsedReportFeature = ParsedReport['features'][number]
type ParsedReportScenario = ParsedReportFeature['scenarios'][number]

type ExecutedTestCaseSets = {
  suiteIds: Set<string>
  legacyTestCaseIds: Set<string>
}

function reportScopeWhere(targetProjectId: string, moduleId?: string): Prisma.ReportWhereInput {
  return moduleId ? moduleReportWhere(targetProjectId, moduleId) : { targetProjectId, testRun: { targetProjectId } }
}

/** Newest reports first, one page at a time, optionally filtered by report or run name. */
export async function listReports(
  targetProjectId: string,
  page: PageRequest & { moduleId?: string; q?: string } = {},
): Promise<Page<ReportWithRelations>> {
  const query = entityQuery(page.q)
  const scope = JSON.stringify(['reports', targetProjectId, page.moduleId ?? '', query])
  const limit = appliedPageLimit(page.limit)
  const cursor = decodePageCursor(page.cursor, scope)
  const conditions: Prisma.ReportWhereInput[] = [reportScopeWhere(targetProjectId, page.moduleId)]
  if (query) conditions.push({ OR: [{ name: { contains: query } }, { testRun: { name: { contains: query } } }] })
  if (cursor)
    conditions.push({
      OR: [
        { createdAt: { lt: new Date(cursor.sortValue) } },
        { createdAt: new Date(cursor.sortValue), id: { lt: cursor.id } },
      ],
    })
  const items = await prisma.report.findMany({
    where: { AND: conditions },
    include: reportListInclude,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  })
  return pageFromItems({
    items,
    limit,
    encodeCursor: last => encodePageCursor({ scope, id: last.id, sortValue: last.createdAt.toISOString() }),
  })
}

/** Reports offered for comparison: the current page plus any already-chosen report outside it. */
export async function listReportComparisonOptions(
  targetProjectId: string,
  input: { moduleId?: string; pageReports: ReportWithRelations[]; selectedIds: string[] },
): Promise<Array<{ id: string; name: string }>> {
  const onPage = new Set(input.pageReports.map(report => report.id))
  const missing = input.selectedIds.filter(id => id && !onPage.has(id))
  const extra = missing.length
    ? await prisma.report.findMany({
        where: { AND: [reportScopeWhere(targetProjectId, input.moduleId), { id: { in: missing } }] },
        select: { id: true, testRun: { select: { name: true } } },
      })
    : []
  return [
    ...input.pageReports.map(report => ({ id: report.id, name: report.testRun.name })),
    ...extra.map(report => ({ id: report.id, name: report.testRun.name })),
  ]
}

export async function getReportByIdOrThrow(
  reportId: string,
  targetProjectId: string,
): Promise<ReportDetailWithRelations> {
  const report = await prisma.report.findFirst({
    where: { id: reportId, testRun: { targetProjectId } },
    include: reportDetailInclude,
  })

  if (!report) {
    throw new ServiceError('Report not found', 'NOT_FOUND', 404)
  }

  return report
}

async function getReportStorageTestRun(testRunId: string, client: PrismaClient = prisma) {
  return client.testRun.findUnique({
    where: { runId: testRunId },
    include: {
      targetProject: true,
      runtimeCapsule: true,
      qualityJourneyExecutionBinding: { include: { executionCycle: true } },
      testCases: {
        include: {
          testCase: {
            include: {
              tags: true,
            },
          },
          testSuite: {
            include: {
              tags: true,
            },
          },
        },
      },
    },
  })
}

// Keep even the widest row (ReportStep) below SQLite's 999 parameter limit.
async function insertBatches<T>(rows: T[], insert: (data: T[]) => Promise<unknown>) {
  for (let offset = 0; offset < rows.length; offset += 50) await insert(rows.slice(offset, offset + 50))
}

function getScenarioDuration(scenario: ParsedReportScenario) {
  return (
    scenario.steps.reduce((total, step) => total + step.duration, 0) +
    scenario.hooks.reduce((total, hook) => total + hook.duration, 0)
  )
}

function prepareReportGraph(parsedReport: ParsedReport, testRun: ReportStorageTestRun) {
  let frozenLinks:
    | ReadonlyArray<{ link: { id: string; testRunId: string; testCaseId: string; testSuiteId: string | null } }>
    | undefined
  if (requiresFrozenJourneyMatching(testRun)) {
    const frozen = validateFrozenJourneySelection(testRun)
    if (!frozen.ok) throw new ServiceError('Frozen Journey report metadata refused.', 'CONFLICT', 409, frozen)
    const reconciled = reconcileFrozenJourneyReport(
      frozen.selection,
      parsedReport.features.flatMap(feature =>
        feature.scenarios.map(scenario => ({ scenarioTags: scenario.tags.map(tag => tag.name) })),
      ),
    )
    if (!reconciled.ok) throw new ServiceError('Frozen Journey report scenarios refused.', 'CONFLICT', 409, reconciled)
    frozenLinks = reconciled.matches
  }
  const matchIndependent = independentScenarioMatcher(testRun)
  let scenarioIndex = 0
  const executedTestCases: ExecutedTestCaseSets = {
    suiteIds: new Set<string>(),
    legacyTestCaseIds: new Set<string>(),
  }

  const features: Prisma.ReportFeatureCreateManyInput[] = []
  const featureTags: Prisma.ReportFeatureTagCreateManyInput[] = []
  const scenarios: Prisma.ReportScenarioCreateManyInput[] = []
  const scenarioTags: Prisma.ReportScenarioTagCreateManyInput[] = []
  const steps: Prisma.ReportStepCreateManyInput[] = []
  const hooks: Prisma.ReportHookCreateManyInput[] = []
  const links: Prisma.ReportTestCaseCreateManyInput[] = []
  const reportId = randomUUID()
  for (const { tags, scenarios: children, ...feature } of parsedReport.features) {
    const reportFeatureId = randomUUID()
    features.push({ ...feature, id: reportFeatureId, reportId })
    for (const tag of tags) featureTags.push({ reportFeatureId, tagName: tag.name, line: tag.line })
    for (const child of children) {
      const { tags, steps: actions, hooks: events, ...scenario } = child
      const reportScenarioId = randomUUID()
      scenarios.push({ ...scenario, id: reportScenarioId, reportFeatureId })
      for (const tag of tags) scenarioTags.push({ reportScenarioId, tagName: tag.name, line: tag.line })
      for (const step of actions)
        steps.push({
          ...step,
          reportScenarioId,
          keyword: getStepKeywordEnum(step.keyword),
          status: getStepStatusEnum(step.status),
          duration: String(step.duration),
        })
      for (const hook of events)
        hooks.push({
          ...hook,
          reportScenarioId,
          keyword: getStepKeywordEnum(hook.keyword),
          status: getStepStatusEnum(hook.status),
          duration: String(hook.duration),
        })
      const matched = frozenLinks
        ? frozenLinks[scenarioIndex]?.link
        : matchIndependent({
            scenarioName: scenario.name,
            scenarioTags: tags.map(tag => tag.name),
          })
      scenarioIndex++
      if (!matched) continue
      if (matched.testSuiteId) executedTestCases.suiteIds.add(matched.testSuiteId)
      else executedTestCases.legacyTestCaseIds.add(matched.testCaseId)
      links.push({
        reportId,
        testCaseId: matched.testCaseId,
        testRunTestCaseId: matched.id,
        reportScenarioId,
        duration: String(getScenarioDuration(child)),
      })
    }
  }
  return { reportId, executedTestCases, features, featureTags, scenarios, scenarioTags, steps, hooks, links }
}

async function persistReport(
  tx: Prisma.TransactionClient,
  testRun: ReportStorageTestRun,
  graph: ReturnType<typeof prepareReportGraph>,
) {
  await tx.report.create({
    data: {
      id: graph.reportId,
      name: `Test Run Report - ${testRun.name}`,
      description: `Report for test run: ${testRun.name}`,
      reportPath: 'reports/cucumber.json',
      testRunId: testRun.id,
      targetProjectId: testRun.targetProjectId,
    },
  })
  await insertBatches(graph.features, data => tx.reportFeature.createMany({ data }))
  await insertBatches(graph.featureTags, data => tx.reportFeatureTag.createMany({ data }))
  await insertBatches(graph.scenarios, data => tx.reportScenario.createMany({ data }))
  await insertBatches(graph.scenarioTags, data => tx.reportScenarioTag.createMany({ data }))
  await insertBatches(graph.steps, data => tx.reportStep.createMany({ data }))
  await insertBatches(graph.hooks, data => tx.reportHook.createMany({ data }))
  await insertBatches(graph.links, data => tx.reportTestCase.createMany({ data }))
}

async function getLegacySuiteIds(testCaseIds: Set<string>, client: PrismaClient = prisma) {
  if (testCaseIds.size === 0) {
    return []
  }

  const legacyTestCases = await client.testCase.findMany({
    where: {
      id: {
        in: Array.from(testCaseIds),
      },
    },
    include: {
      TestSuite: true,
    },
  })

  return legacyTestCases.flatMap(testCase => testCase.TestSuite.map(testSuite => testSuite.id))
}

async function updateExecutedSuiteMetrics(
  testRun: ReportStorageTestRun,
  executedTestCases: ExecutedTestCaseSets,
  client: PrismaClient = prisma,
) {
  if (executedTestCases.suiteIds.size === 0 && executedTestCases.legacyTestCaseIds.size === 0) {
    return
  }

  try {
    await updateExecutedSuiteMetricsOwned(testRun, executedTestCases, client)
  } catch (error) {
    console.error(
      `[ReportService] Error updating test suite metrics after storing report: ${error instanceof Error ? error.message : 'Unknown error'}`,
    )
  }
}

async function updateExecutedSuiteMetricsOwned(
  testRun: ReportStorageTestRun,
  executedTestCases: ExecutedTestCaseSets,
  client: PrismaClient,
) {
  const executedAt = testRun.completedAt || testRun.startedAt || new Date()
  const allSuiteIds = new Set(executedTestCases.suiteIds)
  const legacySuiteIds = await getLegacySuiteIds(executedTestCases.legacyTestCaseIds, client)

  legacySuiteIds.forEach(suiteId => allSuiteIds.add(suiteId))

  if (client === prisma) for (const suiteId of allSuiteIds) await updateTestSuiteMetrics(suiteId, executedAt)

  if (allSuiteIds.size > 0)
    console.log(`[ReportService] Updated test suite metrics for ${allSuiteIds.size} executed suite(s)`)
}

/**
 * Persists a cucumber.json report and linked graph into the database.
 */
export async function storeReportFromFileService(
  testRunId: string,
  reportPath: string,
  client: PrismaClient = prisma,
  appraiseRoot?: string,
): Promise<StoreReportOutcome> {
  try {
    const testRun = await getReportStorageTestRun(testRunId, client)

    if (!testRun) {
      return {
        success: false,
        reason: 'test_run_not_found',
        message: `Test run not found for runId: ${testRunId}`,
      }
    }

    if (!testRun.runtimeCapsule) {
      return {
        success: false,
        reason: 'storage_failed',
        message: `Test run ${testRunId} has no runtime capsule`,
      }
    }

    const managedReportText = await readTestRunArtifactText(
      createTestRunArtifactAccess(createTestRunArtifactContext(appraiseRoot), client),
      { runId: testRunId, kind: 'report' },
    )
    const parsedReport = parseCucumberReportText(managedReportText)
    const graph = prepareReportGraph(parsedReport, testRun)
    await client.$transaction(tx => persistReport(tx, testRun, graph))
    await updateExecutedSuiteMetrics(testRun, graph.executedTestCases, client)
    return { success: true, reportId: graph.reportId }
  } catch (error) {
    console.error(`[ReportService] Error storing report from file ${reportPath}:`, error)
    return {
      success: false,
      reason: 'storage_failed',
      message: `Failed to store report: ${error instanceof Error ? error.message : 'Unknown error'}`,
    }
  }
}

export async function getAllTestCaseMetricsForFilter(filter: string, targetProjectId: string) {
  let testCaseMetrics = await prisma.testCaseMetrics.findMany({
    where: { testCase: { targetProjectId, archivedAt: null } },
    include: {
      testCase: {
        include: {
          tags: true,
        },
      },
    },
  })
  if (filter === 'repeatedlyFailing') {
    testCaseMetrics = testCaseMetrics.filter(tc => tc.isRepeatedlyFailing)
  } else if (filter === 'flaky') {
    testCaseMetrics = testCaseMetrics.filter(tc => tc.isFlaky)
  }
  return testCaseMetrics
}

export async function getAllTestSuiteMetricsForFilter(filter: string, targetProjectId: string) {
  if (filter === 'notExecutedRecently') {
    const recentPeriodDate = new Date()
    recentPeriodDate.setDate(recentPeriodDate.getDate() - RECENT_PERIOD_DAYS)

    const testSuites = await prisma.testSuite.findMany({
      where: {
        targetProjectId,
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
                  lt: recentPeriodDate,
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

    return testSuites.map(testSuite => {
      const metrics = testSuite.metrics

      return {
        id: metrics?.id ?? `unexecuted-${testSuite.id}`,
        testSuiteId: testSuite.id,
        lastExecutedAt: metrics?.lastExecutedAt ?? null,
        createdAt: metrics?.createdAt ?? testSuite.createdAt,
        updatedAt: metrics?.updatedAt ?? testSuite.updatedAt,
        testSuite,
      }
    })
  }

  const testSuiteMetrics = await prisma.testSuiteMetrics.findMany({
    where: { testSuite: { targetProjectId } },
    include: {
      testSuite: {
        include: {
          tags: true,
          testCases: true,
        },
      },
    },
  })
  return testSuiteMetrics
}
