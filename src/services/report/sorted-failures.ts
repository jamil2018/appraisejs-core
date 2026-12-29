import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'

import prisma from '@/config/db-config'
import { hashRuntimeCapsuleValue } from '@/lib/runtime-capsule/contracts'
import {
  failedOutsideTheApp,
  sortFailure,
  type EarlierRun,
  type ReviewedCause,
  type SortedFailure,
} from '@/lib/test-failure/sort-failure'
import type { ConversationJourneyEvidenceRun } from '@/services/conversation/conversation-journey-evidence'
import { journeyReportSealInclude, readReportSeal } from '@/services/test-run/journey-report-seal'

import { readPublishedTriage } from './failure-explanation'

const maxEarlierRuns = 10

const snapshotSchema = z.object({
  source: z.object({
    snapshot: z.object({
      environmentId: z.string(),
      browserEngine: z.string(),
      remoteEnvironment: z.object({ binding: z.object({ baseUrl: z.string() }) }).optional(),
      selection: z.array(
        z.object({
          testCase: z.object({
            id: z.string(),
            steps: z.array(
              z.object({
                order: z.number(),
                gherkinStep: z.string(),
                invocation: z.object({ step: z.unknown(), inputs: z.unknown() }),
              }),
            ),
          }),
        }),
      ),
      locators: z.array(z.object({ id: z.string(), value: z.string() })),
    }),
  }),
})
type Snapshot = z.infer<typeof snapshotSchema>['source']['snapshot']

function readSnapshot(manifestJson: string | undefined): Snapshot | null {
  if (!manifestJson) return null
  try {
    return snapshotSchema.parse(JSON.parse(manifestJson)).source.snapshot
  } catch {
    // Older or damaged records cannot show that the test is unchanged, so they never count as history.
    return null
  }
}

/** Two runs are comparable only when the steps, their elements, the browser and the environment are the same. */
function testIdentity(snapshot: Snapshot | null, testCaseId: string): string | null {
  const selected = snapshot?.selection.filter(item => item.testCase.id === testCaseId) ?? []
  if (!snapshot || selected.length !== 1) return null
  const steps = selected[0]!.testCase.steps
    .toSorted((a, b) => a.order - b.order)
    .map(({ gherkinStep, invocation }) => ({ gherkinStep, step: invocation.step, inputs: invocation.inputs }))
  const used = JSON.stringify(steps)
  const others = JSON.stringify(snapshot.selection.filter(item => item.testCase.id !== testCaseId))
  return hashRuntimeCapsuleValue({
    environmentId: snapshot.environmentId,
    baseUrl: snapshot.remoteEnvironment?.binding.baseUrl ?? null,
    browserEngine: snapshot.browserEngine,
    steps,
    // A shared step can use an element that no test names. Keep those too, but not other tests' elements.
    locators: snapshot.locators
      .filter(({ id }) => used.includes(JSON.stringify(id)) || !others.includes(JSON.stringify(id)))
      .map(({ id, value }) => ({ id, value }))
      .toSorted((a, b) => a.id.localeCompare(b.id)),
  })
}

const failureSelect = {
  testRunTestCaseId: true,
  reportScenario: {
    select: {
      steps: {
        where: { hidden: false },
        orderBy: { order: 'asc' },
        select: {
          id: true,
          keyword: true,
          name: true,
          order: true,
          status: true,
          errorMessage: true,
          screenshotPath: true,
        },
      },
      hooks: { where: { status: 'FAILED' }, select: { keyword: true, errorMessage: true } },
    },
  },
} satisfies Prisma.ReportTestCaseSelect

type RecordedCase = Prisma.ReportTestCaseGetPayload<{ select: typeof failureSelect }>

function readFailedStep(recorded: RecordedCase | undefined) {
  const steps = recorded?.reportScenario?.steps ?? []
  const index = steps.findIndex(step => step.status === 'FAILED')
  const step = steps[index]
  if (!step) {
    const hook = recorded?.reportScenario?.hooks[0]
    return { hook: hook?.keyword, key: null, message: hook?.errorMessage, checkingStep: false }
  }
  // "And" and "But" continue the step before them.
  const keyword = steps.slice(0, index + 1).findLast(item => item.keyword !== 'AND' && item.keyword !== 'BUT')?.keyword
  return {
    id: step.id,
    key: `${step.order} ${step.name}`,
    message: step.errorMessage,
    checkingStep: keyword === 'THEN',
    screenshot: Boolean(step.screenshotPath),
  }
}

function describeHookFailure(
  failure: SortedFailure,
  hook: string | undefined,
  reviewed: ReviewedCause | null,
): SortedFailure {
  if (hook !== 'BEFORE' && hook !== 'AFTER') return failure
  if (failure.kind === 'PERMISSION' || failure.kind === 'ENVIRONMENT') return failure
  const stage = hook === 'BEFORE' ? 'setup' : 'cleanup'
  return {
    kind: failure.kind,
    why: reviewed ? failure.why : 'No test step failed. The hook error alone does not establish the cause.',
    happened: `The ${stage} hook failed.`,
    next: `Check the ${stage} hook error in the run logs before retrying.`,
  }
}

async function readEarlierLinks(
  testCaseIds: string[],
  run: { id: string; targetProjectId: string; environmentId: string; browserEngine: Snapshot['browserEngine'] },
  before: Date,
  client: PrismaClient,
) {
  const links = await Promise.all(
    testCaseIds.map(testCaseId =>
      client.testRunTestCase.findMany({
        where: {
          testCaseId,
          status: 'COMPLETED',
          result: { in: ['PASSED', 'FAILED'] },
          testRun: {
            id: { not: run.id },
            targetProjectId: run.targetProjectId,
            environmentId: run.environmentId,
            browserEngine: run.browserEngine as Prisma.TestRunWhereInput['browserEngine'],
            status: 'COMPLETED',
            evidenceHealth: 'valid',
            completedAt: { lt: before },
          },
        },
        select: {
          id: true,
          testCaseId: true,
          testRunId: true,
          result: true,
          reportTestCases: { select: failureSelect, take: 1 },
        },
        orderBy: [{ testRun: { completedAt: 'desc' } }, { id: 'desc' }],
        take: maxEarlierRuns,
      }),
    ),
  )
  return links.flat()
}

const reviewedCauses: Record<string, ReviewedCause | undefined> = {
  TARGET_DEFECT: 'APP',
  ENVIRONMENT_OR_DATA_DEFECT: 'ENVIRONMENT',
  VALIDATION_DESIGN_DEFECT: 'TEST',
  VALIDATION_REALIZATION_DEFECT: 'TEST',
}

/** Only a settled finding about this exact sealed run and test can label it. */
async function readReviewedCause(
  scope: { targetProjectId: string; testRunId: string; testCaseId: string },
  client: PrismaClient,
) {
  const run = await client.testRun.findFirst({
    where: { id: scope.testRunId, targetProjectId: scope.targetProjectId },
    include: journeyReportSealInclude,
  })
  const seal = run && readSeal(run)
  const scenario = seal?.scenarios?.find(item => item.testCaseId === scope.testCaseId && item.result === 'FAILED')
  if (!seal || !scenario) return null
  const execution = {
    journeyId: seal.cycle.journeyId,
    executionCycleId: seal.cycle.id,
    testRunId: scope.testRunId,
    scenarioRevisionId: scenario.scenarioRevisionId,
    evidenceReceiptId: seal.receiptId,
    receiptHash: seal.receiptHash,
  }
  const finding = (await readPublishedTriage(scope, execution, client))?.finding
  return finding && !finding.unresolved && finding.confidence !== 'LOW' ? (reviewedCauses[finding.kind] ?? null) : null
}

function readSeal(run: Parameters<typeof readReportSeal>[0]) {
  try {
    return readReportSeal(run)
  } catch {
    // An unreadable receipt cannot vouch for a finding.
    return null
  }
}

type FailedTest = { testRunTestCaseId: string; reportStepId: string | undefined; failure: SortedFailure }

/** Every failed test of one report, sorted from its recorded evidence. Read-only. */
export async function readSortedFailures(
  scope: { targetProjectId: string; reportId: string },
  client: PrismaClient = prisma,
): Promise<FailedTest[]> {
  const report = await client.report.findFirst({
    where: { id: scope.reportId, targetProjectId: scope.targetProjectId },
    select: {
      testRun: {
        select: {
          id: true,
          targetProjectId: true,
          environmentId: true,
          browserEngine: true,
          intent: true,
          startedAt: true,
          completedAt: true,
          runtimeCapsule: { select: { manifestJson: true } },
        },
      },
      testCases: {
        where: { testRunTestCase: { result: 'FAILED' } },
        select: { ...failureSelect, testRunTestCase: { select: { testCaseId: true } } },
      },
    },
  })
  if (!report?.testCases.length) return []
  const { testRun: run } = report
  const snapshot = readSnapshot(run.runtimeCapsule?.manifestJson)
  const identities = new Map(
    report.testCases.map(({ testRunTestCase: { testCaseId } }) => [testCaseId, testIdentity(snapshot, testCaseId)]),
  )
  const comparable = [...identities].flatMap(([testCaseId, identity]) => (identity ? [testCaseId] : []))
  const links = await readEarlierLinks(comparable, run, run.completedAt ?? run.startedAt, client)
  const capsules = await client.runtimeCapsule.findMany({
    where: { testRunId: { in: [...new Set(links.map(link => link.testRunId))] } },
    select: { testRunId: true, manifestJson: true },
  })
  const snapshots = new Map(capsules.map(item => [item.testRunId, readSnapshot(item.manifestJson)]))

  return Promise.all(
    report.testCases.map(async item => {
      const { testCaseId } = item.testRunTestCase
      const failed = readFailedStep(item)
      const earlier = links.flatMap((link): EarlierRun[] => {
        // The test identity does not cover setup and cleanup code.
        if (failed.hook || link.testCaseId !== testCaseId) return []
        if (testIdentity(snapshots.get(link.testRunId) ?? null, testCaseId) !== identities.get(testCaseId)) return []
        if (link.result === 'PASSED') return ['PASSED']
        const previous = readFailedStep(link.reportTestCases[0])
        if (failedOutsideTheApp(previous.message)) return []
        return [previous.key !== null && previous.key === failed.key ? 'FAILED_SAME_STEP' : 'FAILED_OTHERWISE']
      })
      const recorded = sortFailure({ ...failed, earlier })
      const reviewed =
        run.intent === 'QUALITY_JOURNEY' && ['BUG', 'UNCLEAR'].includes(recorded.kind)
          ? await readReviewedCause({ targetProjectId: scope.targetProjectId, testRunId: run.id, testCaseId }, client)
          : null
      return {
        testRunTestCaseId: item.testRunTestCaseId,
        reportStepId: failed.id,
        failure: describeHookFailure(
          reviewed ? sortFailure({ ...failed, earlier, reviewed }) : recorded,
          failed.hook,
          reviewed,
        ),
      }
    }),
  )
}

/** Add the sorted failure to each verified failed test of a Journey. Other outcomes stay as they are. */
export async function withSortedFailures(
  runs: readonly ConversationJourneyEvidenceRun[],
  targetProjectId: string,
  client: PrismaClient = prisma,
): Promise<ConversationJourneyEvidenceRun[]> {
  const reportIds = [...new Set(runs.flatMap(run => (run.outcome === 'FAILED' && run.reportId ? [run.reportId] : [])))]
  const failed = (
    await Promise.all(reportIds.map(reportId => readSortedFailures({ targetProjectId, reportId }, client)))
  ).flat()
  return runs.map(run => {
    const step = run.outcome === 'FAILED' ? run.steps.find(item => item.status === 'FAILED') : undefined
    const failure = step && failed.find(item => item.reportStepId === step.id)?.failure
    return failure ? { ...run, failure } : run
  })
}
