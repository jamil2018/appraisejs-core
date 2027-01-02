import { hasNativeScenarioBindings } from '@/lib/engine-native/native-scenario-bindings'
import {
  readSessionManifest,
  sessionIdentityApproval,
  type NativeSessionIdentityGrant,
} from '@/lib/engine-native/native-session-artifact-support'
import { requireCompatibleProjectAutomation } from '@/lib/quality-journey/project-automation-framework'
import { entityQuery } from '@/lib/entity-search'
import { moduleRunWhere } from '@/services/module/module-execution-scope'
import {
  journeyRunBindingSelection,
  nativeRunReceiptSelection,
  runAttemptSelection,
  unverifiedTermination,
  withRunSummary,
} from './test-run-summary'
import prisma from '@/config/db-config'
import { OwnedProcessStopError, stopOwnedProcessGroup } from '@/lib/process/owned-process-stop'
import {
  cancelRuntimeCapsuleTestRun,
  markCapsuleOutputCompleted,
  reconcileCancelledCapsuleTestRun,
} from './runtime-capsule-stop-service'
import { frozenRemoteEnvironmentPacketSnapshot } from '@/lib/runtime-capsule/frozen-environment-snapshot'
import type { TestRun as TestRunFormValue } from '@/constants/form-opts/test-run-form-opts'
import { allowUnderFullAutonomy } from './run-permission-service'
import { ServiceError } from '@/services/shared/errors'
import { RECENT_PERIOD_DAYS } from '@/services/shared/constants'
import {
  TestRunStatus,
  TestRunResult,
  TestRunTestCaseStatus,
  TestRunTestCaseResult,
  Tag,
  Environment,
  type Prisma,
  type PrismaClient,
} from '@prisma/client'
import type { TestRunExecutionResult } from '@/lib/executor/types'
import { formatLogsForStorage, parseStoredLogs, type LogEntry } from '@/lib/test-run/log-formatter'
import { processManager } from '@/lib/test-run/process-manager'
import { createTestRunLogger } from '@/lib/test-run/winston-logger'
import { TestRunLogger } from '@/lib/test-run/test-run-logger'
import { resolveTestRunTerminalState, type TestRunTerminalOutcome } from '@/lib/test-run/terminal-state'
import { promises as fs } from 'fs'
import path from 'path'
import { updateTestCaseMetrics, updateMetricsForTestRun } from '@/lib/metrics/metric-calculator'
import {
  independentScenarioMatcher,
  requiresFrozenJourneyMatching,
  validateFrozenJourneySelection,
  matchFrozenJourneyScenario,
} from '@/lib/test-run/matching'
import { storeReportFromFileService } from '@/services/report/report-service'
import {
  createTestRunArtifactAccess,
  createTestRunArtifactContext,
  readTestRunArtifactText,
} from '@/services/test-run/test-run-artifact-context'
import { readRuntimeCapsuleDiagnostic } from '@/services/test-run/runtime-capsule-diagnostics-service'
import { spawnTraceViewerFromSnapshot } from '@/services/test-run/trace-viewer-snapshot-service'
import { persistRunEvidenceHealth, summarizeRunEvidence } from '@/services/test-run/run-evidence-summary-service'
import {
  taggedCaseSelection,
  buildTestRunsWhereClause,
  isCancelledOrCancellingStatus,
  normalizeSuiteSelection,
  refusedAtStart,
} from '@/services/test-run/test-run-helpers'
import { executeRun } from '@/services/test-run/stages/execute-run'
import { collectRunOutput, resolveCollectedRunOutcome } from '@/services/test-run/stages/collect-run-evidence'
import {
  appliedPageLimit,
  decodePageCursor,
  encodePageCursor,
  pageFromItems,
  type Page,
  type PageRequest,
} from '@/lib/pagination'
import { resolveRuntimeCapsulePaths } from '@/lib/runtime-capsule/storage'
import { readLogTail } from '@/lib/test-run/log-tail-reader'
import { spawnTask, taskSpawner, waitForTask } from '@/lib/process/task-spawner'
import { credentialRedactor, redactCucumberReport } from '@/lib/runtime-capsule/secret-redaction'
import {
  computeStepReferenceHash,
  stepDefinitionSchema,
  stepInvocationSchema,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts'

export async function isTestRunNameTaken(name: string, targetProjectId: string, excludeId?: string): Promise<boolean> {
  const existing = await prisma.testRun.findFirst({
    where: {
      name,
      targetProjectId,
      NOT: refusedAtStart,
      ...(excludeId && { id: { not: excludeId } }),
    },
  })
  return !!existing
}

export async function listTestRuns(
  targetProjectId: string,
  filter?: string,
  page: PageRequest & { moduleId?: string; q?: string } = {},
): Promise<Page<Awaited<ReturnType<typeof getTestRunPageItems>>[number]>> {
  const filterWhere = buildTestRunsWhereClause(filter)
  const query = entityQuery(page.q)
  const scope = query
    ? JSON.stringify([targetProjectId, page.moduleId ?? '', filter ?? '', query])
    : page.moduleId
      ? JSON.stringify([targetProjectId, page.moduleId, filter ?? ''])
      : targetProjectId
  const conditions = [filterWhere]
  if (page.moduleId) conditions.push(moduleRunWhere(targetProjectId, page.moduleId))
  if (query) conditions.push({ name: { contains: query } })
  const whereClause = { AND: conditions }
  const limit = appliedPageLimit(page.limit)
  const cursor = decodePageCursor(page.cursor, scope)
  const items = await getTestRunPageItems({ targetProjectId, whereClause, cursor, limit })
  return pageFromItems({
    items,
    limit,
    encodeCursor: last => encodePageCursor({ scope, id: last.id, sortValue: last.startedAt.toISOString() }),
  })
}

async function getTestRunPageItems(input: {
  targetProjectId: string
  whereClause: Prisma.TestRunWhereInput
  cursor?: { id: string; sortValue: string }
  limit: number
}) {
  const cursorWhere: Prisma.TestRunWhereInput = input.cursor
    ? {
        OR: [
          { startedAt: { lt: new Date(input.cursor.sortValue) } },
          { startedAt: new Date(input.cursor.sortValue), id: { lt: input.cursor.id } },
        ],
      }
    : {}
  const runs = await prisma.testRun.findMany({
    where: { AND: [input.whereClause, { targetProjectId: input.targetProjectId }, cursorWhere] },
    include: {
      _count: { select: { testCases: true } },
      tags: { select: { id: true, name: true, type: true } },
      environment: true,
      runtimeCapsuleExecutionAttempt: runAttemptSelection,
      engineNativeQualification: nativeRunReceiptSelection,
      qualityJourneyExecutionBinding: journeyRunBindingSelection,
    },
    orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
    take: input.limit + 1,
  })
  return runs.map(run => {
    const { _count, ...summaryInput } = run
    return {
      ...withRunSummary(summaryInput),
      testCaseCount: _count.testCases,
      environment: { name: run.environment.name },
    }
  })
}

export async function getTestRunByIdOrThrow(id: string, targetProjectId: string) {
  const testRun = await prisma.testRun.findFirst({
    where: {
      targetProjectId,
      OR: [{ id }, { runId: id }],
    },
    include: {
      testCases: {
        include: {
          testCase: true,
          testSuite: true,
          reportTestCases: {
            where: {
              report: { targetProjectId, testRun: { OR: [{ id }, { runId: id }] } },
              reportScenarioId: { not: null },
            },
            orderBy: [{ report: { createdAt: 'desc' } }, { id: 'desc' }],
            take: 1,
            select: { reportScenario: { select: { name: true } } },
          },
        },
      },
      tags: true,
      environment: true,
      runtimeCapsule: { select: { id: true } },
      runtimeCapsuleExecutionAttempt: runAttemptSelection,
      engineNativeQualification: nativeRunReceiptSelection,
      qualityJourneyExecutionBinding: journeyRunBindingSelection,
      reports: true,
    },
  })

  if (!testRun) {
    throw new ServiceError('Test run not found', 'NOT_FOUND', 404)
  }

  const { runtimeCapsule, ...details } = testRun
  return withRunSummary({
    ...details,
    hasRuntimeCapsule: runtimeCapsule !== null,
    testCases: testRun.testCases.map(({ reportTestCases, ...item }) => ({
      ...item,
      recordedTitle: reportTestCases[0]?.reportScenario?.name ?? null,
    })),
  })
}

export async function listTestSuiteTestCases(targetProjectId: string) {
  return prisma.testSuite.findMany({
    where: { targetProjectId, archivedAt: null, module: { is: { archivedAt: null } } },
    include: {
      module: true,
      tags: { where: { archivedAt: null } },
      testCases: {
        where: { archivedAt: null },
        include: {
          steps: true,
          tags: { where: { archivedAt: null } },
        },
      },
    },
  })
}

type TestRunTestCaseLink = { testCaseId: string; testSuiteId: string }

type ResolvedTestRunFilters = {
  tags: Tag[]
  testRunTestCases: TestRunTestCaseLink[]
}

async function resolveTestRunFilters(
  value: TestRunFormValue,
  targetProjectId: string,
): Promise<ResolvedTestRunFilters> {
  const environment = await prisma.environment.findFirst({
    where: { id: value.environmentId, targetProjectId, archivedAt: null },
  })

  if (!environment) {
    throw new ServiceError('Environment not found', 'VALIDATION', 400)
  }

  const isFilteringByTags = value.tags.length > 0
  const isFilteringByTestSuites = value.testSuites.length > 0 && value.tags.length === 0

  if (!isFilteringByTags && !isFilteringByTestSuites) {
    throw new ServiceError('Either tags or test suites must be provided to filter the test run.', 'VALIDATION', 400)
  }

  const filters = isFilteringByTags
    ? await resolveTaggedTestRunFilters(value.tags, targetProjectId)
    : await resolveSuiteTestRunFilters(value.testSuites, targetProjectId)

  if (filters.testRunTestCases.length === 0) {
    throw new ServiceError('No executable tests were resolved from the selected filters.', 'VALIDATION', 400)
  }

  return filters
}

async function resolveTaggedTestRunFilters(tagIds: string[], targetProjectId: string): Promise<ResolvedTestRunFilters> {
  const tags = await prisma.tag.findMany({
    where: { id: { in: tagIds }, targetProjectId, archivedAt: null },
  })
  if (tags.length !== tagIds.length)
    throw new ServiceError('One or more selected tags do not belong to the active project.', 'VALIDATION', 400)

  const selectedTags = { id: { in: tagIds }, targetProjectId, archivedAt: null }
  const activeSuite = { targetProjectId, archivedAt: null, module: { is: { targetProjectId, archivedAt: null } } }
  const cases = await prisma.testCase.findMany({
    where: {
      targetProjectId,
      archivedAt: null,
      OR: [{ tags: { some: selectedTags } }, { TestSuite: { some: { ...activeSuite, tags: { some: selectedTags } } } }],
    },
    select: {
      id: true,
      title: true,
      TestSuite: { where: activeSuite, select: { id: true, tags: { where: selectedTags, select: { id: true } } } },
    },
  })

  return { tags, testRunTestCases: cases.map(taggedCaseSelection) }
}

/** A run binds tests by database ID, so a suite that a Journey has locked needs no identifier tag to run. */
async function resolveSuiteTestRunFilters(
  value: TestRunFormValue['testSuites'],
  targetProjectId: string,
): Promise<ResolvedTestRunFilters> {
  const selectedSuites = await prisma.testSuite.findMany({
    where: {
      id: {
        in: value.map(testSuite => testSuite.testSuiteId),
      },
      targetProjectId,
      archivedAt: null,
      module: { is: { archivedAt: null } },
    },
    select: { id: true, name: true, testCases: { where: { archivedAt: null }, select: { id: true } } },
  })

  if (selectedSuites.length !== value.length) {
    throw new ServiceError('One or more selected test suites could not be found.', 'VALIDATION', 400)
  }

  const selectedSuiteById = new Map(selectedSuites.map(testSuite => [testSuite.id, testSuite]))
  return {
    tags: [],
    testRunTestCases: value.flatMap(selection =>
      resolveSuiteSelection(selectedSuiteById.get(selection.testSuiteId), selection),
    ),
  }
}

function resolveSuiteSelection(
  suite: { id: string; name: string; testCases: Array<{ id: string }> } | undefined,
  selection: TestRunFormValue['testSuites'][number],
): TestRunTestCaseLink[] {
  if (!suite || suite.testCases.length === 0) return []

  const { runAll, testCaseIds } = normalizeSuiteSelection(
    selection,
    suite.testCases.map(testCase => testCase.id),
  )
  const selected = runAll ? suite.testCases : suite.testCases.filter(testCase => testCaseIds.includes(testCase.id))
  if (selected.length === 0) {
    throw new ServiceError(
      `Test suite "${suite.name}" requires at least one selected test scenario.`,
      'VALIDATION',
      400,
    )
  }
  return selected.map(testCase => ({ testCaseId: testCase.id, testSuiteId: suite.id }))
}

type UpdateScenarioStatusResult =
  | { kind: 'updated' }
  | { kind: 'no_match'; message: string }
  | { kind: 'test_run_not_found' }
  | { kind: 'evidence_refused'; protocol: 'M06_FROZEN_RUN_SELECTION_V1'; reason: string }

async function updateTestRunTestCaseStatusFromScenario(
  owner: { id: string; runId: string; executionAttempt?: { id: string; ownerToken: string } },
  scenario: {
    scenarioName: string
    status: 'passed' | 'failed' | 'skipped' | 'unknown'
    tracePath?: string
    featureName?: string
    scenarioTags?: string[]
  },
  client: PrismaClient = prisma,
): Promise<UpdateScenarioStatusResult> {
  const testRun = await client.testRun.findUnique({
    where: { id: owner.id, runId: owner.runId },
    include: {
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

  if (!testRun) {
    return { kind: 'test_run_not_found' }
  }

  if (requiresFrozenJourneyMatching(testRun)) {
    return client.$transaction(async tx => {
      const current = await tx.testRun.findUnique({
        where: { id: owner.id, runId: owner.runId },
        include: {
          runtimeCapsule: true,
          runtimeCapsuleExecutionAttempt: true,
          qualityJourneyExecutionBinding: { include: { executionCycle: true } },
          testCases: true,
        },
      })
      const refused = (reason: string): UpdateScenarioStatusResult => ({
        kind: 'evidence_refused',
        protocol: 'M06_FROZEN_RUN_SELECTION_V1',
        reason,
      })
      if (!current) return refused('FROZEN_RUN_BINDING_MISMATCH')
      const frozen = validateFrozenJourneySelection(current)
      if (!frozen.ok) return refused(frozen.reason)
      const matched = matchFrozenJourneyScenario(frozen.selection, scenario.scenarioTags)
      if (!matched.ok) return refused(matched.reason)
      const attempt = current.runtimeCapsuleExecutionAttempt
      if (
        !owner.executionAttempt ||
        !attempt ||
        attempt.id !== owner.executionAttempt.id ||
        attempt.ownerToken !== owner.executionAttempt.ownerToken ||
        attempt.testRunId !== current.id ||
        attempt.capsuleId !== current.runtimeCapsule?.id ||
        attempt.outputCompletedAt !== null ||
        !['STARTING', 'RUNNING'].includes(attempt.state) ||
        current.status !== TestRunStatus.RUNNING
      )
        return refused('FROZEN_RUN_BINDING_MISMATCH')
      const result =
        scenario.status === 'passed'
          ? TestRunTestCaseResult.PASSED
          : scenario.status === 'failed'
            ? TestRunTestCaseResult.FAILED
            : TestRunTestCaseResult.UNTESTED
      const changed = await tx.testRunTestCase.updateMany({
        where: {
          id: matched.expectedCase.link.id,
          testRunId: current.id,
          testCaseId: matched.expectedCase.caseId,
          testSuiteId: matched.expectedCase.suiteId,
          testRun: {
            id: owner.id,
            runId: owner.runId,
            intent: 'QUALITY_JOURNEY',
            status: TestRunStatus.RUNNING,
            runtimeCapsuleExecutionAttempt: {
              is: {
                id: attempt.id,
                ownerToken: owner.executionAttempt.ownerToken,
                version: attempt.version,
                capsuleId: attempt.capsuleId,
                outputCompletedAt: null,
                state: { in: ['STARTING', 'RUNNING'] },
              },
            },
          },
        },
        data: { status: TestRunTestCaseStatus.COMPLETED, result, tracePath: scenario.tracePath || null },
      })
      return changed.count === 1 ? { kind: 'updated' } : refused('FROZEN_RUN_BINDING_MISMATCH')
    })
  }

  const matchingTestCase = independentScenarioMatcher(testRun)({
    scenarioName: scenario.scenarioName,
    scenarioTags: scenario.scenarioTags,
  })

  if (!matchingTestCase) {
    console.log(
      `[TestRunService] No matching test scenario found for scenario: ${scenario.scenarioName}. This is expected when scenarios run without corresponding test scenarios in this test run.`,
    )
    return {
      kind: 'no_match',
      message: `Scenario "${scenario.scenarioName}" completed but has no corresponding test scenario in this test run`,
    }
  }

  const testCaseStatus: TestRunTestCaseStatus = TestRunTestCaseStatus.COMPLETED
  let testCaseResult: TestRunTestCaseResult

  switch (scenario.status) {
    case 'passed':
      testCaseResult = TestRunTestCaseResult.PASSED
      break
    case 'failed':
      testCaseResult = TestRunTestCaseResult.FAILED
      break
    case 'skipped':
      testCaseResult = TestRunTestCaseResult.UNTESTED
      break
    default:
      testCaseResult = TestRunTestCaseResult.UNTESTED
  }

  await client.testRunTestCase.update({
    where: { id: matchingTestCase.id },
    data: {
      status: testCaseStatus,
      result: testCaseResult,
      tracePath: scenario.tracePath || null,
    },
  })

  try {
    if (client !== prisma) return { kind: 'updated' }
    await updateTestCaseMetrics(
      matchingTestCase.testCaseId,
      testCaseResult,
      testRun.completedAt || testRun.startedAt || new Date(),
    )
  } catch (error) {
    console.error(`[TestRunService] Error updating metrics for test case ${matchingTestCase.testCaseId}:`, error)
  }

  return { kind: 'updated' }
}

async function persistTestRunLogs(args: {
  runId: string
  logEntries: LogEntry[]
  client?: PrismaClient
}): Promise<void> {
  const { runId, logEntries, client = prisma } = args

  if (logEntries.length > 0) {
    const formattedLogs = formatLogsForStorage(logEntries)
    await client.testRunLog.upsert({
      where: { testRunId: runId },
      create: { testRunId: runId, logs: formattedLogs },
      update: { logs: formattedLogs },
    })
  }
}

function alreadyTerminalized(
  shouldPersist: boolean,
  attemptState: string | undefined,
  expectedAttemptState: string,
  executionAttempt?: { id: string; ownerToken: string },
): boolean {
  return !shouldPersist && (!executionAttempt || attemptState === expectedAttemptState)
}

async function terminalizeTestRun(args: {
  testRunDbId: string
  outcome: TestRunTerminalOutcome
  executionAttempt?: { id: string; ownerToken: string }
  failure?: string
  evidenceHealth?: 'infrastructure_failure'
  client?: PrismaClient
}): Promise<void> {
  const { testRunDbId, outcome, executionAttempt, failure, evidenceHealth, client = prisma } = args
  const current = await client.testRun.findUniqueOrThrow({
    where: { id: testRunDbId },
    select: {
      status: true,
      result: true,
      logPath: true,
      reportPath: true,
      runtimeCapsule: { select: { id: true } },
      runId: true,
      runtimeCapsuleExecutionAttempt: {
        select: { id: true, state: true, stopReceiptJson: true, stopReceiptHash: true },
      },
    },
  })
  if (executionAttempt && current.status === TestRunStatus.CANCELLING) {
    await reconcileCancelledCapsuleTestRun(client, testRunDbId)
    return
  }
  const terminal = resolveTestRunTerminalState({
    currentStatus: current.status,
    currentResult: current.result,
    outcome,
    managed: Boolean(executionAttempt),
    artifacts: {
      logPath: current.logPath,
      reportPath: current.reportPath,
      runtimeCapsuleId: current.runtimeCapsule?.id,
    },
  })
  if (
    alreadyTerminalized(
      terminal.shouldPersist,
      current.runtimeCapsuleExecutionAttempt?.state,
      terminal.attemptState,
      executionAttempt,
    )
  )
    return
  const completedAt = new Date()
  const attemptStates: Array<'STARTING' | 'RUNNING' | 'CANCELLED'> =
    terminal.attemptState === 'CANCELLED' ? ['STARTING', 'RUNNING', 'CANCELLED'] : ['STARTING', 'RUNNING']
  const attemptFailure = outcome === 'failed' ? (failure ?? 'Test-run execution failed.') : null

  await client.$transaction(async tx => {
    if (terminal.shouldPersist) {
      const run = await tx.testRun.updateMany({
        where: { id: testRunDbId, status: current.status, result: current.result },
        data: {
          status: terminal.status,
          result: terminal.result,
          completedAt,
          ...(evidenceHealth ? { evidenceHealth } : {}),
        },
      })
      if (run.count !== 1) throw new Error('TestRun terminal state changed before terminalization CAS.')
    }
    if (!executionAttempt) return
    const attempt = await tx.runtimeCapsuleExecutionAttempt.updateMany({
      where: {
        id: executionAttempt.id,
        ownerToken: executionAttempt.ownerToken,
        state: { in: attemptStates },
      },
      data: {
        state: terminal.attemptState,
        completedAt,
        failure: attemptFailure,
        version: { increment: 1 },
      },
    })
    if (attempt.count !== 1 && terminal.shouldPersist) {
      throw new Error('Execution attempt terminal state changed before terminalization CAS.')
    }
  })
  await refreshCommittedMetrics(client, testRunDbId, terminal.shouldPersist)
}

// Recent rates depend on completedAt. Refresh only after the owning transaction
// commits, and never project a fixture into the default database.
async function refreshCommittedMetrics(client: PrismaClient, testRunDbId: string, committed: boolean) {
  if (!committed || client !== prisma) return
  try {
    await updateMetricsForTestRun(testRunDbId)
  } catch (error) {
    console.error(`[TestRunService] Error updating metrics for test run ${testRunDbId}:`, error)
  }
}

async function storeReportAfterRunIfNeeded(
  testRunDbId: string,
  runId: string,
  reportPath: string | null | undefined,
  client: PrismaClient = prisma,
  appraiseRoot?: string,
): Promise<void> {
  const finalTestRunStatus = await client.testRun.findUnique({
    where: { id: testRunDbId },
    select: { status: true },
  })

  if (finalTestRunStatus && isCancelledOrCancellingStatus(finalTestRunStatus.status)) {
    console.log(`[TestRunService] Skipping report generation for testRunId: ${runId} - test run was cancelled`)
  } else if (reportPath) {
    try {
      const reportOutcome = await storeReportFromFileService(runId, reportPath, client, appraiseRoot)
      if (reportOutcome.success) {
        console.log(`[TestRunService] Report stored successfully for testRunId: ${runId}`)
      } else {
        console.warn(`[TestRunService] Failed to store report for testRunId: ${runId}: ${reportOutcome.message}`)
      }
    } catch (error) {
      console.error(`[TestRunService] Error storing report for testRunId: ${runId}:`, error)
    }
  } else {
    console.warn(`[TestRunService] No report path available for testRunId: ${runId}`)
  }
}

async function redactManagedReportOutput(
  reportPath: string,
  environment: Pick<Environment, 'passwordEnvironmentVariable'>,
  redactReport?: (value: string) => string,
) {
  const reference = environment.passwordEnvironmentVariable
  const resolvedPassword = reference ? process.env[reference] : undefined
  if (!resolvedPassword && !redactReport) return
  try {
    const report = await fs.readFile(reportPath, 'utf8')
    const redacted = redactCucumberReport(report, redactReport ?? credentialRedactor([resolvedPassword]))
    if (redacted === null) {
      await fs.truncate(reportPath, 0)
      throw new Error('Could not safely redact the managed Cucumber report.')
    }
    if (redacted !== report) await fs.writeFile(reportPath, redacted, { mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

export async function scheduleTestRunCompletion(args: {
  testRun: { id: string; runId: string }
  environment: Environment
  logger: Awaited<ReturnType<typeof createTestRunLogger>>
  launch: () => Promise<TestRunExecutionResult>
  executionAttempt?: { id: string; ownerToken: string }
  client?: PrismaClient
  waitForProcess?: (processName: string) => Promise<number | null>
  appraiseRoot?: string
  onTerminal?: () => Promise<void>
}): Promise<void> {
  const {
    testRun,
    environment,
    logger,
    launch,
    executionAttempt,
    client = prisma,
    waitForProcess = processName => waitForTask(processName),
    appraiseRoot,
  } = args
  const runLogger = new TestRunLogger(logger)
  let cleanupListener = () => {}
  let blockedByHumanVerification = false
  let humanVerificationTerminationRequested = false
  const onHumanVerificationBlocked = (eventData: { testRunId: string; reason: string }) => {
    if (
      humanVerificationTerminationRequested ||
      eventData.testRunId !== testRun.runId ||
      eventData.reason !== 'human_verification_required'
    )
      return
    blockedByHumanVerification = true
    humanVerificationTerminationRequested = true
    const managedProcess = processManager.get(testRun.runId)
    if (!managedProcess) return
    if (executionAttempt) {
      void stopOwnedProcessGroup(managedProcess).catch(error =>
        console.error(`[TestRunService] Owned process stop failed for ${testRun.id}:`, error),
      )
    } else {
      managedProcess.process.kill('SIGTERM')
    }
  }

  const onPermissionRequest = (eventData: { testRunId: string }) => {
    if (eventData.testRunId !== testRun.runId) return
    // Without an answer the test keeps waiting, and a person can still give one.
    void allowUnderFullAutonomy(testRun.runId).catch(error =>
      console.error(`[TestRunService] Full autonomy could not answer ${testRun.id}:`, error),
    )
  }

  try {
    // Register before spawning: a challenge can be emitted by the first
    // operation and must not race process-launch bookkeeping.
    processManager.on('test-run::blocked', onHumanVerificationBlocked)
    processManager.on('test-run::permission', onPermissionRequest)
    cleanupListener = () => {
      processManager.removeListener('test-run::blocked', onHumanVerificationBlocked)
      processManager.removeListener('test-run::permission', onPermissionRequest)
    }

    const { process: spawnedProcess, reportPath, redactReport } = await executeRun({ launch })

    await client.testRun.update({
      where: { id: testRun.id },
      data: { reportPath },
    })

    const onScenarioEnd = async (eventData: {
      testRunId: string
      scenarioName: string
      status: string
      tracePath?: string
      featureName?: string
      scenarioTags?: string[]
    }) => {
      if (humanVerificationTerminationRequested || eventData.testRunId !== testRun.runId) {
        return
      }
      console.log(
        `[TestRunService] Server-side scenario::end event for testRunId: ${testRun.runId}, scenario: ${eventData.scenarioName}, status: ${eventData.status}${eventData.tracePath ? `, tracePath: ${eventData.tracePath}` : ''}`,
      )
      const statusMap: Record<string, 'passed' | 'failed' | 'skipped' | 'unknown'> = {
        passed: 'passed',
        failed: 'failed',
        skipped: 'skipped',
      }
      const mappedStatus = statusMap[eventData.status] || 'unknown'
      await updateTestRunTestCaseStatusFromScenario(
        { id: testRun.id, runId: testRun.runId, executionAttempt },
        {
          scenarioName: eventData.scenarioName,
          status: mappedStatus,
          tracePath: eventData.tracePath,
          featureName: eventData.featureName,
          scenarioTags: eventData.scenarioTags,
        },
        client,
      )
    }

    processManager.on('scenario::end', onScenarioEnd)
    console.log(`[TestRunService] Registered server-side scenario::end listener for testRunId: ${testRun.runId}`)

    cleanupListener = () => {
      processManager.removeListener('scenario::end', onScenarioEnd)
      processManager.removeListener('test-run::blocked', onHumanVerificationBlocked)
      processManager.removeListener('test-run::permission', onPermissionRequest)
      console.log(`[TestRunService] Removed server-side scenario::end listener for testRunId: ${testRun.runId}`)
    }

    const executePromise = Promise.resolve(spawnedProcess)

    executePromise
      .then(async proc => {
        const exitCodeRaw = await waitForProcess(proc.name)
        const exitCode = exitCodeRaw ?? 1

        const { logEntries } = collectRunOutput(proc, exitCode, runLogger)

        if (executionAttempt) {
          const managedRun = await client.testRun.findUnique({
            where: { id: testRun.id },
            select: { logPath: true },
          })
          if (!managedRun?.logPath)
            throw new ServiceError('Managed test run log path was not prepared.', 'CONFLICT', 409)
          await fs.writeFile(managedRun.logPath, formatLogsForStorage(logEntries), { mode: 0o600 })
        }

        await persistTestRunLogs({
          runId: testRun.runId,
          logEntries,
          client,
        })

        if (executionAttempt) await redactManagedReportOutput(reportPath, environment, redactReport)
        await storeReportAfterRunIfNeeded(testRun.id, testRun.runId, reportPath, client, appraiseRoot)
        const evidence = await persistRunEvidenceHealth(testRun.runId, client, undefined, appraiseRoot)
        if (executionAttempt)
          await markCapsuleOutputCompleted(client, {
            testRunId: testRun.id,
            attemptId: executionAttempt.id,
            ownerToken: executionAttempt.ownerToken,
          })
        const current = await client.testRun.findUniqueOrThrow({
          where: { id: testRun.id },
          select: { status: true },
        })
        const outcome = resolveCollectedRunOutcome({
          cancelled: isCancelledOrCancellingStatus(current.status),
          blocked: blockedByHumanVerification,
          exitCode,
          evidenceHealth: evidence.evidenceHealth,
        })
        await terminalizeTestRun({ testRunDbId: testRun.id, outcome, executionAttempt, client })
      })
      .catch(async error => {
        console.error(`[TestRunService] Error executing test run for testRunId: ${testRun.runId}:`, error)
        if (executionAttempt && error instanceof OwnedProcessStopError) {
          await client.runtimeCapsuleExecutionAttempt.updateMany({
            where: { id: executionAttempt.id, ownerToken: executionAttempt.ownerToken },
            data: { failure: unverifiedTermination },
          })
          return
        }

        const message = error instanceof Error ? error.message : String(error)
        runLogger.error(`Error executing test run: ${message}`)
        if (error instanceof Error && error.stack) runLogger.error(error.stack)
        const current = await client.testRun.findUniqueOrThrow({
          where: { id: testRun.id },
          select: { status: true },
        })
        await terminalizeTestRun({
          testRunDbId: testRun.id,
          outcome: isCancelledOrCancellingStatus(current.status) ? 'cancelled' : 'failed',
          executionAttempt,
          failure: message,
          evidenceHealth: 'infrastructure_failure',
          client,
        })
      })
      .finally(async () => {
        cleanupListener()
        await runLogger.close().catch(error => {
          console.error(`[TestRunService] Error closing logger for testRunId: ${testRun.runId}:`, error)
        })
        await args.onTerminal?.().catch(error => {
          console.error(`[TestRunService] Terminal projection failed for ${testRun.id}:`, error)
        })
      })
  } catch (error) {
    cleanupListener()
    console.error(`[TestRunService] Synchronous error calling executeTestRun for testRunId: ${testRun.runId}:`, error)
    console.error(`[TestRunService] Error stack:`, error instanceof Error ? error.stack : 'No stack trace')
    const message = error instanceof Error ? error.message : String(error)
    runLogger.error(`Error executing test run: ${message}`)
    if (executionAttempt && error instanceof OwnedProcessStopError) {
      await client.runtimeCapsuleExecutionAttempt.updateMany({
        where: { id: executionAttempt.id, ownerToken: executionAttempt.ownerToken },
        data: { failure: unverifiedTermination },
      })
      await runLogger.close()
      throw error
    }
    await terminalizeTestRun({
      testRunDbId: testRun.id,
      outcome: 'failed',
      executionAttempt,
      failure: message,
      evidenceHealth: 'infrastructure_failure',
      client,
    }).catch(terminalError => {
      console.error(`[TestRunService] Error terminalizing testRunId: ${testRun.runId}:`, terminalError)
    })
    await runLogger.close().catch(closeError => {
      console.error(`[TestRunService] Error closing logger for testRunId: ${testRun.runId}:`, closeError)
    })
    throw error
  }
}

export async function createTestRunFromValidatedValue(
  value: TestRunFormValue,
  targetProjectId: string,
  moduleId?: string,
): Promise<{ runId: string; id: string }> {
  if (moduleId && (value.tags.length || !value.testSuites.length))
    throw new ServiceError('Choose suites from this module.', 'VALIDATION', 400)
  const { tags, testRunTestCases } = await resolveTestRunFilters(value, targetProjectId)
  return createIndependentAuthoredCapsuleTestRun({
    targetProjectId,
    moduleId,
    environmentId: value.environmentId,
    name: value.name,
    selections: testRunTestCases,
    browserEngine: value.browserEngine,
    testWorkersCount: value.testWorkersCount || 1,
    tagIds: tags.map(tag => tag.id),
  })
}

/** Resolve the same suite/tag selection as ordinary TestRun authoring, but never
 * materialize a legacy runtime capsule. Used by the native source review lane. */
async function resolveNativeFixtureSelection(value: TestRunFormValue, targetProjectId: string, moduleId?: string) {
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW !== '1')
    throw new ServiceError('Native source review is not enabled.', 'CONFLICT', 409)
  if (value.browserEngine !== 'CHROMIUM' || (value.testWorkersCount ?? 1) !== 1)
    throw new ServiceError('The native fixture preview requires Chromium and one worker.', 'VALIDATION', 400)
  if (moduleId && (value.tags.length || !value.testSuites.length))
    throw new ServiceError('Choose suites from this module.', 'VALIDATION', 400)
  const { tags, testRunTestCases } = await resolveTestRunFilters(value, targetProjectId)
  const membership = [...new Map(testRunTestCases.map(m => [m.testCaseId + '@' + m.testSuiteId, m])).values()].sort(
    (a, b) => a.testCaseId.localeCompare(b.testCaseId),
  )
  if (
    !membership.length ||
    membership.length > 50 ||
    new Set(membership.map(m => m.testCaseId)).size !== membership.length
  )
    throw new ServiceError('Choose 1–50 distinct scenarios, each from only one suite.', 'VALIDATION', 400)
  if (moduleId) {
    const suites = [...new Set(membership.map(m => m.testSuiteId).filter((s): s is string => !!s))]
    if (
      (await prisma.testSuite.count({
        where: {
          id: { in: suites },
          targetProjectId,
          moduleId,
          archivedAt: null,
          module: { is: { targetProjectId, archivedAt: null } },
        },
      })) !== suites.length
    )
      throw new ServiceError('Choose suites from this module.', 'VALIDATION', 400)
  }
  const cases = await prisma.testCase.findMany({
    where: { id: { in: membership.map(m => m.testCaseId) }, targetProjectId, archivedAt: null },
    select: { id: true, updatedAt: true },
  })
  if (cases.length !== membership.length)
    throw new ServiceError('Native TestRun scenario selection changed.', 'CONFLICT', 409)
  return {
    cases: membership.map(m => ({
      caseId: m.testCaseId,
      expectedUpdatedAt: cases.find(c => c.id === m.testCaseId)!.updatedAt,
    })),
    membership,
    tagIds: tags.map(t => t.id),
  }
}
export async function prepareNativeFixtureRunSource(
  value: TestRunFormValue,
  targetProjectId: string,
  moduleId?: string,
  independentTarget?: boolean,
) {
  const selection = await resolveNativeFixtureSelection(value, targetProjectId, moduleId)
  const { prepareSavedNativeSelectionInTransaction } = await import('@/services/engine-native/saved-scenario-source')
  const prepared = await prisma.$transaction(
    tx => prepareSavedNativeSelectionInTransaction(tx, { projectId: targetProjectId, cases: selection.cases }),
    { timeout: 30000 },
  )
  let targetReview: { hash: string; baseUrl: string; changesData: boolean } | undefined
  const { readNativeApiClientManifest, apiClientIdentityApproval, exactNativeApiClientTarget } =
    await import('@/lib/engine-native/native-api-client-contract')
  const apiClients = readNativeApiClientManifest(prepared.artifact.files)
  if (
    apiClients &&
    (!independentTarget ||
      process.platform === 'win32' ||
      prepared.artifact.files.some(f => f.path === 'native-session-manifest.json'))
  )
    throw new ServiceError(
      'Credential-bound API clients require an exact independent owned loopback target.',
      'CONFLICT',
      409,
    )
  let apiClientReview:
    | {
        hash: string
        baseUrl: string
        refs: Array<{ ref: string; kind: 'bearer' | 'basic' }>
        cases: NonNullable<typeof apiClients>['cases']
      }
    | undefined
  let credentialReview: { hash: string; baseUrl: string; scopeVersion: number } | undefined
  const needsCredential = prepared.artifact.stepMappings.some(
    m => m.action.id === 'browser.forms.fill.configured.credential',
  )
  if (needsCredential && apiClients)
    throw new ServiceError('API-client identities cannot be combined with browser credentials.', 'CONFLICT', 409)
  if (needsCredential) {
    if (process.env.APPRAISE_ENGINE_NATIVE_CREDENTIAL_QUALIFICATION !== '1')
      throw new ServiceError('Managed native credentials are not enabled.', 'CONFLICT', 409)
    const env = await prisma.environment.findFirst({
      where: {
        id: value.environmentId,
        targetProjectId,
        archivedAt: null,
        credentialState: 'REFERENCE_CONFIGURED',
        passwordEnvironmentVariable: { not: null },
        discoveryAuthTransitPolicyJson: null,
      },
      select: { id: true, baseUrl: true, scopeVersion: true },
    })
    if (!env)
      throw new ServiceError('Select an owned environment with a private credential reference.', 'CONFLICT', 409)
    const { credentialTargetReview } = await import('@/lib/engine-native/credential-target-review')
    credentialReview = credentialTargetReview({
      projectId: targetProjectId,
      environmentId: env.id,
      scopeVersion: env.scopeVersion,
      baseUrl: env.baseUrl,
      engine: prepared.artifact.engine,
      artifactHash: prepared.artifactHash,
    })
  } else if (independentTarget) {
    if (process.env.APPRAISE_ENGINE_NATIVE_INDEPENDENT_TARGETS !== '1')
      throw new ServiceError('Independent native target review is not enabled.', 'CONFLICT', 409)
    const env = await prisma.environment.findFirst({
      where: {
        id: value.environmentId,
        targetProjectId,
        archivedAt: null,
        credentialState: 'NONE',
        username: null,
        passwordEnvironmentVariable: null,
      },
      select: { id: true, baseUrl: true, scopeVersion: true },
    })
    if (!env) throw new ServiceError('Select a registered anonymous environment.', 'CONFLICT', 409)
    const { independentNativeTargetUrl, makeIndependentNativeTargetReview } =
      await import('@/lib/engine-native/independent-target')
    const baseUrl = independentNativeTargetUrl(env.baseUrl, true)
    const sealed = makeIndependentNativeTargetReview({
      version: 1,
      projectId: targetProjectId,
      environmentId: env.id,
      scopeVersion: env.scopeVersion,
      baseUrl,
      engine: prepared.artifact.engine,
      artifactHash: prepared.artifactHash,
      ...(prepared.changesData ? { allowDataChanges: true as const } : {}),
    })
    targetReview = { hash: sealed.hash, baseUrl, changesData: prepared.changesData }
    if (apiClients) {
      exactNativeApiClientTarget(baseUrl)
      apiClientReview = {
        hash: apiClientIdentityApproval(
          { projectId: targetProjectId, artifactHash: prepared.artifactHash, baseUrl },
          apiClients,
        ).hash,
        baseUrl,
        refs: apiClients.identityRefs,
        cases: apiClients.cases,
      }
    }
  }
  const sessionManifest = readSessionManifest(prepared.artifact.files)
  if (sessionManifest && (!targetReview || !targetReview.changesData))
    throw Error('Native identity resources require ordinary independent reviewed fixture execution.')
  const sessionReview =
    sessionManifest && targetReview
      ? {
          hash: sessionIdentityApproval(
            { projectId: targetProjectId, artifactHash: prepared.artifactHash, baseUrl: targetReview.baseUrl },
            sessionManifest,
          ).hash,
          refs: sessionManifest.identityRefs,
          baseUrl: targetReview.baseUrl,
        }
      : undefined
  return {
    artifactHash: prepared.artifactHash,
    engine: prepared.artifact.engine,
    executableHash: prepared.artifact.executableHash,
    files: prepared.artifact.files.map(({ path, source }) => ({ path, source })),
    caseCount: prepared.artifact.cases.length,
    targetReview,
    credentialReview,
    sessionReview,
    apiClientReview,
  }
}
export async function startNativeFixtureRunFromValue(
  value: TestRunFormValue,
  targetProjectId: string,
  artifactHash: string,
  requestId: string,
  moduleId?: string,
  independentTargetHash?: string,
  approveDataChanges?: boolean,
  credentialTargetHash?: string,
  sessionIdentities?: NativeSessionIdentityGrant,
  apiClientIdentities?: import('@/lib/engine-native/native-api-client-contract').NativeApiClientGrant,
) {
  const selection = await resolveNativeFixtureSelection(value, targetProjectId, moduleId)
  const { startSavedNativeQualification, defaultNativeQualificationRoot } =
    await import('@/services/engine-native/run-qualification')
  return startSavedNativeQualification({
    client: prisma,
    projectId: targetProjectId,
    ...selection.cases[0],
    additionalCases: selection.cases.slice(1),
    artifactHash,
    requestId,
    independentTargetHash,
    approveDataChanges,
    credentialTargetHash,
    apiClientIdentities,
    requireCredentialTargetReview: true,
    sessionIdentities,
    managedRoot: defaultNativeQualificationRoot(),
    createQualificationTestRun: true,
    runSelection: {
      name: value.name,
      environmentId: value.environmentId,
      membership: selection.membership,
      tagIds: selection.tagIds,
    },
  })
}

export type IndependentAuthoredSelectionInput = {
  /** Chat saves the run's id before the run exists, so one reply can start only one run. */
  id?: string
  targetProjectId: string
  moduleId?: string
  environmentId: string
  name: string
  selections: Array<{ testSuiteId: string; testCaseId: string }>
  browserEngine?: 'CHROMIUM' | 'FIREFOX' | 'WEBKIT'
  testWorkersCount?: number
  tagIds?: string[]
}

/** Validates canonical authored authority before a TestRun or capsule exists. */
export async function createIndependentAuthoredCapsuleTestRun(input: IndependentAuthoredSelectionInput) {
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1')
    throw new ServiceError(
      'Review retained native source before execution. The legacy runner is disabled for this review build.',
      'CONFLICT',
      409,
    )
  const selections = [
    ...new Map(input.selections.map(item => [`${item.testSuiteId}:${item.testCaseId}`, item])).values(),
  ]
  if (new Set(selections.map(item => item.testCaseId)).size !== selections.length)
    throw new ServiceError('Select each test scenario in only one suite.', 'VALIDATION', 400)
  if (selections.length === 0) throw new ServiceError('Select at least one authored test scenario.', 'VALIDATION', 400)
  const [environment, cases, targetProject] = await Promise.all([
    prisma.environment.findFirst({
      where: { id: input.environmentId, targetProjectId: input.targetProjectId, archivedAt: null },
    }),
    prisma.testCase.findMany({
      where: {
        id: { in: selections.map(item => item.testCaseId) },
        targetProjectId: input.targetProjectId,
        archivedAt: null,
      },
      include: {
        steps: { orderBy: { order: 'asc' } },
        TestSuite: {
          where: { archivedAt: null, module: { is: { archivedAt: null } } },
          select: { id: true, targetProjectId: true },
        },
      },
    }),
    prisma.targetProject.findUnique({
      where: { id: input.targetProjectId },
      select: { kind: true, automationFramework: true },
    }),
  ])
  if (!environment || !targetProject) throw new ServiceError('Target-owned environment not found.', 'VALIDATION', 400)
  requireCompatibleProjectAutomation(input.targetProjectId, targetProject.automationFramework, 'playwright')
  const caseById = new Map(cases.map(testCase => [testCase.id, testCase]))
  const invocations = []
  for (const selection of selections) {
    const testCase = caseById.get(selection.testCaseId)
    if (
      !testCase ||
      !testCase.TestSuite.some(
        suite => suite.id === selection.testSuiteId && suite.targetProjectId === input.targetProjectId,
      )
    )
      throw new ServiceError(
        'Authored selection contains an unavailable or cross-project suite/case.',
        'VALIDATION',
        400,
      )
    if (hasNativeScenarioBindings(testCase))
      throw new ServiceError('Review the native source to run a scenario with flow or resources.', 'CONFLICT', 409)
    if (testCase.steps.length === 0)
      throw new ServiceError(
        `Authored test scenario ${testCase.id} has no executable Step Invocations.`,
        'VALIDATION',
        400,
      )
    for (const [index, step] of testCase.steps.entries()) {
      try {
        const invocation = stepInvocationSchema.parse(JSON.parse(step.invocationJson))
        invocations.push({ step: invocation.step, title: testCase.title, stepNumber: index + 1 })
      } catch {
        throw new ServiceError(
          `Authored test scenario ${testCase.id} has an incomplete canonical Step Invocation.`,
          'VALIDATION',
          400,
        )
      }
    }
  }
  // Deduplicate database lookups only. Saved uses of the same version may have different snapshots.
  const references = [...new Map(invocations.map(({ step }) => [`${step.id}@${step.version}`, step])).values()]
  const definitions = await prisma.stepDefinition.findMany({
    where: {
      OR: references.map(step => ({ id: step.id, version: step.version, status: { in: ['ready', 'deprecated'] } })),
    },
  })
  const hashByReference = new Map(
    definitions.map(row => {
      const definition = stepDefinitionSchema.parse(JSON.parse(row.definitionJson))
      if (definition.execution.kind === 'native-operation')
        throw new ServiceError('Review the native source to run this Action.', 'CONFLICT', 409)
      return [`${row.id}@${row.version}`, computeStepReferenceHash(definition)] as const
    }),
  )
  for (const { step, title, stepNumber } of invocations) {
    if (hashByReference.get(`${step.id}@${step.version}`) !== step.definitionHash)
      throw new ServiceError(
        `Step ${stepNumber} in “${title}” is no longer available. Replace the step and save the scenario, or exclude this scenario from the run.`,
        'VALIDATION',
        400,
      )
  }
  if (await isTestRunNameTaken(input.name, input.targetProjectId))
    throw new ServiceError('A test run with this name already exists.', 'VALIDATION', 400)
  const testRun = await prisma.$transaction(async tx => {
    const [currentEnvironment, currentTarget] = await Promise.all([
      tx.environment.findFirst({
        where: { id: input.environmentId, targetProjectId: input.targetProjectId, archivedAt: null },
      }),
      tx.targetProject.findUnique({ where: { id: input.targetProjectId }, select: { kind: true } }),
    ])
    if (!currentEnvironment || !currentTarget)
      throw new ServiceError('Target-owned environment not found.', 'VALIDATION', 400)
    if (input.moduleId !== undefined) {
      const suiteIds = [...new Set(selections.map(item => item.testSuiteId))]
      const count = await tx.testSuite.count({
        where: {
          id: { in: suiteIds },
          targetProjectId: input.targetProjectId,
          moduleId: input.moduleId,
          archivedAt: null,
          module: { targetProjectId: input.targetProjectId, archivedAt: null },
        },
      })
      if (count !== suiteIds.length) throw new ServiceError('Choose suites from this module.', 'VALIDATION', 400)
    }
    const environmentSnapshot =
      currentTarget.kind === 'REMOTE_BLACK_BOX' ? frozenRemoteEnvironmentPacketSnapshot(currentEnvironment) : null
    return tx.testRun.create({
      data: {
        id: input.id,
        name: input.name,
        targetProjectId: input.targetProjectId,
        environmentId: input.environmentId,
        browserEngine: input.browserEngine ?? 'CHROMIUM',
        testWorkersCount: input.testWorkersCount ?? 1,
        status: 'QUEUED',
        result: 'PENDING',
        intent: 'INDEPENDENT',
        ...(environmentSnapshot
          ? {
              environmentSnapshotHash: environmentSnapshot.hash,
              environmentSnapshotJson: environmentSnapshot.json,
              environmentSnapshotVersion: environmentSnapshot.version,
            }
          : {}),
        tags: { connect: (input.tagIds ?? []).map(id => ({ id })) },
        testCases: { create: selections },
      },
    })
  })
  return { id: testRun.id, runId: testRun.runId }
}

async function assertExpectedTargetProject(
  runId: string,
  expectedTargetProjectId?: string,
  client: PrismaClient = prisma,
) {
  if (!expectedTargetProjectId) return
  const owned = await client.testRun.findFirst({
    where: { runId, targetProjectId: expectedTargetProjectId },
    select: { id: true },
  })
  if (!owned) throw new ServiceError('Test run not found.', 'NOT_FOUND', 404)
}

export async function readTestRunEvidenceSummary(
  runId: string,
  expectedTargetProjectId?: string,
  client: PrismaClient = prisma,
  appraiseRoot = path.join(/* turbopackIgnore: true */ process.cwd(), '.appraise'),
) {
  await assertExpectedTargetProject(runId, expectedTargetProjectId, client)
  return summarizeRunEvidence(runId, client, appraiseRoot)
}

export async function diagnoseTestRunEvidence(
  runId: string,
  expectedTargetProjectId?: string,
  client: PrismaClient = prisma,
  appraiseRoot = path.join(/* turbopackIgnore: true */ process.cwd(), '.appraise'),
) {
  const run = await client.testRun.findUnique({
    where: { runId },
    select: { runtimeCapsule: { select: { id: true } } },
  })
  await assertExpectedTargetProject(runId, expectedTargetProjectId, client)
  if (!run?.runtimeCapsule) throw new ServiceError('TestRun has no immutable runtime capsule.', 'CONFLICT', 409)
  return {
    kind: 'capsule' as const,
    diagnostic: await readRuntimeCapsuleDiagnostic({ runId, expectedTargetProjectId }, client, appraiseRoot),
  }
}

async function removeRunFiles(
  runs: Array<{ runId: string; runtimeCapsule: { validationHash: string } | null }>,
  projectId: string,
) {
  const appraiseRoot = path.join(/* turbopackIgnore: true */ process.cwd(), '.appraise')
  for (const { runId, runtimeCapsule } of runs) {
    if (!runtimeCapsule) continue
    try {
      const { validationHash } = runtimeCapsule
      const { capsuleRoot } = resolveRuntimeCapsulePaths({ appraiseRoot, projectId, validationHash, runId })
      await fs.rm(capsuleRoot, { recursive: true, force: true })
    } catch (error) {
      console.error(`[TestRunService] Files of deleted run ${runId} could not be removed:`, error)
    }
  }
}

export async function deleteTestRunsByIds(ids: string[], targetProjectId: string): Promise<void> {
  const testRuns = await prisma.testRun.findMany({
    where: { id: { in: ids }, targetProjectId },
    select: {
      id: true,
      runId: true,
      status: true,
      intent: true,
      runtimeCapsule: { select: { id: true, validationHash: true } },
      testCases: { select: { testCaseId: true } },
    },
  })
  if (testRuns.some(run => run.intent === 'QUALITY_JOURNEY'))
    throw new ServiceError(
      'Runs made by a Journey can’t be deleted, because the Journey keeps them as its evidence.',
      'CONFLICT',
      409,
    )
  if (testRuns.some(run => run.status !== TestRunStatus.COMPLETED && run.status !== TestRunStatus.CANCELLED))
    throw new ServiceError('A run that hasn’t finished can’t be deleted. Cancel it first.', 'CONFLICT', 409)

  const deletedRunTestCaseIds = testRuns.flatMap(testRun => testRun.testCases.map(testCase => testCase.testCaseId))

  const runIds = testRuns.map(run => run.id)
  await prisma.$transaction(async tx => {
    // The run's own files and attempt block its removal until they go with it.
    await tx.runtimeCapsuleExecutionAttempt.deleteMany({ where: { testRunId: { in: runIds } } })
    await tx.runtimeCapsule.deleteMany({ where: { testRunId: { in: runIds }, targetProjectId } })
    await tx.testRun.deleteMany({
      where: {
        id: { in: runIds },
        targetProjectId,
        status: { in: [TestRunStatus.COMPLETED, TestRunStatus.CANCELLED] },
      },
    })
  })
  await removeRunFiles(testRuns, targetProjectId)

  const { recalculateMetricsForTestCases, updateDashboardMetrics } = await import('@/lib/metrics/metric-calculator')

  const recentPeriodDate = new Date()
  recentPeriodDate.setDate(recentPeriodDate.getDate() - RECENT_PERIOD_DAYS)

  const allRecentTestRunTestCases = await prisma.testRunTestCase.findMany({
    where: {
      status: TestRunTestCaseStatus.COMPLETED,
      testRun: {
        targetProjectId,
        completedAt: {
          gte: recentPeriodDate,
        },
      },
    },
    select: {
      testCaseId: true,
    },
  })

  const allAffectedTestCaseIds = [
    ...new Set([...deletedRunTestCaseIds, ...allRecentTestRunTestCases.map(trtc => trtc.testCaseId)]),
  ]

  if (allAffectedTestCaseIds.length > 0) {
    await recalculateMetricsForTestCases(allAffectedTestCaseIds)
  }

  await updateDashboardMetrics(targetProjectId)
}

function nativeQualificationLogs(receipt: {
  engine: string
  artifactHash: string
  startedAt: Date
  completedAt: Date | null
  status: string
  cancellationRequestedAt: Date | null
  cancelledAt: Date | null
}): LogEntry[] {
  const logs: LogEntry[] = [
    {
      type: 'status',
      timestamp: receipt.startedAt,
      message: 'Native ' + receipt.engine + ' run reserved for retained source ' + receipt.artifactHash,
    },
  ]
  if (receipt.cancellationRequestedAt)
    logs.push({ type: 'status', timestamp: receipt.cancellationRequestedAt, message: 'Native cancellation requested.' })
  if (receipt.completedAt)
    logs.push({
      type: 'status',
      timestamp: receipt.completedAt,
      message: receipt.cancelledAt
        ? 'Native run cancelled with verified ownership.'
        : receipt.status === 'COMPLETED'
          ? 'Native runner completed; verify the retained report.'
          : 'Native runner did not produce verified completed evidence.',
    })
  return logs
}
export async function getTestRunLogsService(
  testRunId: string,
  expectedTargetProjectId?: string,
  appraiseRoot = path.join(/* turbopackIgnore: true */ process.cwd(), '.appraise'),
  client: PrismaClient = prisma,
): Promise<LogEntry[]> {
  const capsule = await client.testRun.findUnique({
    where: { runId: testRunId },
    select: {
      targetProjectId: true,
      runtimeCapsule: { select: { id: true } },
      engineNativeQualification: {
        select: {
          engine: true,
          artifactHash: true,
          startedAt: true,
          completedAt: true,
          status: true,
          cancellationRequestedAt: true,
          cancelledAt: true,
        },
      },
    },
  })
  if (capsule?.engineNativeQualification) {
    if (expectedTargetProjectId && capsule.targetProjectId !== expectedTargetProjectId)
      throw new ServiceError('Test run not found.', 'NOT_FOUND', 404)
    return nativeQualificationLogs(capsule.engineNativeQualification)
  }
  if (!capsule?.runtimeCapsule) throw new ServiceError('TestRun has no immutable runtime capsule.', 'CONFLICT', 409)
  const text = await readTestRunArtifactText(
    createTestRunArtifactAccess(createTestRunArtifactContext(appraiseRoot), client),
    { runId: testRunId, kind: 'log', expectedTargetProjectId },
  )
  return parseStoredLogs(text)
}

export async function getTestRunLogTailService(
  testRunId: string,
  expectedTargetProjectId: string,
  maxBytes: number,
  appraiseRoot = path.join(/* turbopackIgnore: true */ process.cwd(), '.appraise'),
  client: PrismaClient = prisma,
) {
  const capsule = await client.testRun.findUnique({
    where: { runId: testRunId },
    select: {
      targetProjectId: true,
      runtimeCapsule: { select: { id: true } },
      engineNativeQualification: {
        select: {
          engine: true,
          artifactHash: true,
          startedAt: true,
          completedAt: true,
          status: true,
          cancellationRequestedAt: true,
          cancelledAt: true,
        },
      },
    },
  })
  if (capsule?.engineNativeQualification) {
    if (capsule.targetProjectId !== expectedTargetProjectId)
      throw new ServiceError('Test run not found.', 'NOT_FOUND', 404)
    const text = formatLogsForStorage(nativeQualificationLogs(capsule.engineNativeQualification))
    const bytes = Buffer.from(text, 'utf8')
    const start = Math.max(0, bytes.length - Math.max(0, Math.min(maxBytes, 1048576)))
    const selected = bytes.subarray(start).toString('utf8')
    return {
      text: selected,
      truncated: start > 0,
      startOffset: start,
      endOffset: bytes.length,
      partialStart: start > 0,
      logs: parseStoredLogs(selected),
    }
  }
  if (!capsule?.runtimeCapsule) throw new ServiceError('TestRun has no immutable runtime capsule.', 'CONFLICT', 409)
  const access = createTestRunArtifactAccess(createTestRunArtifactContext(appraiseRoot), client)
  const artifact = await access.resolve({ runId: testRunId, kind: 'log', expectedTargetProjectId })
  const tail = await readLogTail(artifact.absolutePath, Math.min(maxBytes, artifact.maxBytes))
  return {
    ...tail,
    logs: parseStoredLogs(tail.text),
  }
}

export type CancelTestRunOutcome =
  | { kind: 'not_found' }
  | { kind: 'invalid_state'; message: string }
  | { kind: 'already_cancelling' }
  | { kind: 'cancelled_no_process' }
  | { kind: 'stopped' }

export async function cancelTestRunService(testRunId: string): Promise<CancelTestRunOutcome> {
  const testRun = await prisma.testRun.findUnique({
    where: { runId: testRunId },
    include: {
      qualityJourneyExecutionBinding: true,
      runtimeCapsule: { select: { id: true } },
      engineNativeQualification: { select: { id: true } },
    },
  })
  if (!testRun) {
    return { kind: 'not_found' }
  }

  if (testRun.qualityJourneyExecutionBinding)
    return { kind: 'invalid_state', message: 'Cancel Journey-owned execution from the Quality Journey cycle.' }

  if (
    testRun.status !== TestRunStatus.RUNNING &&
    testRun.status !== TestRunStatus.QUEUED &&
    testRun.status !== TestRunStatus.CANCELLING
  ) {
    return {
      kind: 'invalid_state',
      message: 'Test run is not running, queued, or already being cancelled',
    }
  }

  if (testRun.engineNativeQualification) {
    const { requestNativeFixtureRunCancellation } = await import('@/services/engine-native/native-test-run-stop')
    const requested = await requestNativeFixtureRunCancellation(prisma, testRun.id)
    return requested
      ? { kind: 'already_cancelling' }
      : { kind: 'invalid_state', message: 'Native run is no longer cancellable.' }
  }

  if (testRun.runtimeCapsule) {
    await cancelRuntimeCapsuleTestRun(prisma, testRun.id)
    const current = await prisma.testRun.findUniqueOrThrow({ where: { id: testRun.id }, select: { status: true } })
    return current.status === TestRunStatus.CANCELLED ? { kind: 'stopped' } : { kind: 'already_cancelling' }
  }

  if (testRun.status === TestRunStatus.CANCELLING) {
    return { kind: 'already_cancelling' }
  }

  await prisma.testRun.update({
    where: { id: testRun.id },
    data: {
      status: TestRunStatus.CANCELLING,
    },
  })

  const process = processManager.get(testRunId)

  if (!process) {
    console.warn(`[TestRunService] No process found for testRunId: ${testRunId}`)
    await prisma.testRun.update({
      where: { id: testRun.id },
      data: {
        status: TestRunStatus.CANCELLED,
        result: TestRunResult.CANCELLED,
        completedAt: new Date(),
      },
    })
    await updateMetricsForTestRun(testRun.id)
    return { kind: 'cancelled_no_process' }
  }

  process.process.kill('SIGTERM')

  await prisma.testRun.update({
    where: { id: testRun.id },
    data: {
      status: TestRunStatus.CANCELLED,
      result: TestRunResult.CANCELLED,
      completedAt: new Date(),
    },
  })

  await prisma.testRunTestCase.updateMany({
    where: {
      testRunId: testRun.id,
      status: {
        in: [TestRunTestCaseStatus.PENDING, TestRunTestCaseStatus.RUNNING],
      },
    },
    data: {
      status: TestRunTestCaseStatus.CANCELLED,
      result: TestRunTestCaseResult.UNTESTED,
    },
  })

  await updateMetricsForTestRun(testRun.id)
  return { kind: 'stopped' }
}

async function loadTraceViewerTestRun(testRunId: string, testCaseId: string) {
  return prisma.testRun.findUnique({
    where: { runId: testRunId },
    include: {
      runtimeCapsule: true,
      testCases: {
        where: { id: testCaseId },
        include: { testCase: true },
      },
    },
  })
}

async function resolveTraceViewerMembership(testRunId: string, testCaseId: string) {
  const testRun = await loadTraceViewerTestRun(testRunId, testCaseId)
  if (!testRun) return { kind: 'test_run_not_found' as const }
  const testRunTestCase = testRun.testCases.find(testCase => testCase.id === testCaseId)
  if (!testRunTestCase) return { kind: 'test_case_not_in_run' as const }
  return { kind: 'found' as const, testRun, testRunTestCase }
}

export function isTraceViewerRunning(testCaseId: string) {
  return taskSpawner.getProcess(`trace-viewer-${testCaseId}`)?.isRunning ?? false
}

export async function checkTraceViewerStatusService(
  testRunId: string,
  testCaseId: string,
): Promise<
  | { kind: 'ok'; isRunning: boolean; processName: string | null }
  | { kind: 'test_run_not_found' }
  | { kind: 'test_case_not_in_run' }
> {
  const membership = await resolveTraceViewerMembership(testRunId, testCaseId)
  if (membership.kind !== 'found') return membership

  const processName = `trace-viewer-${testCaseId}`
  const isRunning = isTraceViewerRunning(testCaseId)

  return {
    kind: 'ok',
    isRunning,
    processName: isRunning ? processName : null,
  }
}

export async function spawnTraceViewerService(
  testRunId: string,
  testCaseId: string,
): Promise<
  | { kind: 'ok'; processName: string }
  | { kind: 'test_run_not_found' }
  | { kind: 'test_case_not_in_run' }
  | { kind: 'no_trace_path' }
  | { kind: 'trace_file_missing'; path: string }
> {
  const membership = await resolveTraceViewerMembership(testRunId, testCaseId)
  if (membership.kind !== 'found') return membership
  const { testRun, testRunTestCase } = membership

  const tracePath = testRunTestCase.tracePath
  if (!tracePath) {
    return { kind: 'no_trace_path' }
  }

  if (!testRun.runtimeCapsule) return { kind: 'trace_file_missing', path: tracePath }
  const artifact = await createTestRunArtifactAccess(createTestRunArtifactContext(), prisma).readBytes({
    runId: testRunId,
    kind: 'trace',
    testCaseId,
    storedPath: tracePath,
  })
  const spawnedProcess = await spawnTraceViewerFromSnapshot(artifact.bytes, snapshotPath =>
    spawnTask('npx', ['playwright', 'show-trace', snapshotPath], {
      captureOutput: true,
      streamLogs: false,
      logPrefix: `trace-viewer-${testCaseId}`,
    }),
  )

  return { kind: 'ok', processName: spawnedProcess.name }
}
