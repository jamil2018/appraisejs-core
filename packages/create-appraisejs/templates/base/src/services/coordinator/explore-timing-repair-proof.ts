import type { Prisma, PrismaClient, QualityJourney } from '@prisma/client'
import { z } from 'zod'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { qualityJourneyTriageReportSchema } from '@/lib/quality-journey'
import { hashRuntimeCapsuleBytes, hashRuntimeCapsuleValue } from '@/lib/runtime-capsule'
import { sealedRunScenarios } from '@/services/test-run/journey-report-seal'
import { preparedRunMembers } from '@/lib/quality-journey/execution-groups'
import { TestRunArtifactAccessService } from '@/services/test-run/test-run-artifact-access-service'
import {
  explorePreparationOperations,
  explorePreparationScenario,
  readExplorePreparationProfile,
  type ExplorePreparationEvidence,
} from './explore-preparation-evidence'
import { readExploreSuccessorEvidence } from './explore-preparation-recovery-record'
import { verifiedAutomationCorrection } from './explore-timing-repair-contract'

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/)
export const exploreRepairProbeEventId = (reportId: string) => `qje_explore_timing_probe_${reportId}`

export function exploreCatalogIdentity(evidence: ExplorePreparationEvidence) {
  return hashCanonical({
    origin: evidence.origin,
    inventorySource: evidence.inventorySource,
    inventory: evidence.inventory,
    example: evidence.example,
  })
}

type Db = Prisma.TransactionClient
type RepairCycle = Prisma.QualityJourneyExecutionCycleGetPayload<{
  include: { testRuns: true; evidenceReceipts: true }
}>
type RepairCapsule = Prisma.QualityJourneyPreparedRuntimeCapsuleGetPayload<{
  include: { materialization: { include: { attempt: true; scenarioRevision: true } } }
}>
type RepairContent = z.infer<typeof qualityJourneyTriageReportSchema>
type RepairProfile = NonNullable<ReturnType<typeof readExplorePreparationProfile>>
type RepairCheck = {
  kind: 'inventory' | 'search'
  index: number
  action: string
  testCaseId?: string
  catalogIdentity: string
  runId: string
  descriptor: { contentHash: string; size: number }
  receipt: { id: string; hash: string; scenarioRevisionId: string }
}

function isRepairReviewEligible(journey: QualityJourney) {
  return (
    journey.hostingMode === 'APP_SERVER_LOCAL_V1' &&
    journey.status === 'ACTIVE' &&
    journey.stage === 'REPORT_REVIEW' &&
    !!journey.activeTriageReportId &&
    !!journey.activeDiscoveryRevisionId &&
    !JSON.parse(journey.blockerIdsJson).length &&
    !JSON.parse(journey.unresolvedQuestionIdsJson).length
  )
}

function readScopedRepairProfile(scoutScopeJson: string) {
  const scope = JSON.parse(scoutScopeJson) as {
    routes: string[]
    environmentBindings: Array<{ targetOrigin: string; discoveryAuthTransitPolicyJson: string | null }>
  }
  const environment = scope.environmentBindings[0]
  if (
    scope.environmentBindings.length !== 1 ||
    environment?.discoveryAuthTransitPolicyJson !== null ||
    scope.routes.length !== 1 ||
    scope.routes[0] !== '/explore'
  )
    return null
  const profile = readExplorePreparationProfile(environment.targetOrigin)
  return profile?.source && profile.publishableKey ? profile : null
}

function isMatchingRepairReport(content: RepairContent, journey: QualityJourney) {
  return (
    content.cycleId === journey.activeCycleId &&
    content.findings.length === 2 &&
    content.findings.every(finding => ['VALIDATION_REALIZATION_DEFECT', 'INCONCLUSIVE'].includes(finding.kind))
  )
}

function isSealedFailedRun(
  sealed: Record<string, unknown>,
  journey: QualityJourney,
  cycle: RepairCycle,
  run: RepairCycle['testRuns'][number],
  receipt: RepairCycle['evidenceReceipts'][number],
) {
  const expected = {
    journeyId: journey.id,
    targetProjectId: journey.targetProjectId,
    executionCycleId: cycle.id,
    cycleId: journey.activeCycleId,
    testRunId: run.testRunId,
    runId: run.runId,
    preparedCapsuleId: run.preparedCapsuleId,
    preparedCapsulesHash: cycle.preparedCapsulesHash,
    status: 'COMPLETED',
    result: 'FAILED',
    evidenceHealth: 'valid',
  }
  return (
    hashRuntimeCapsuleValue(sealed) === receipt.receiptHash &&
    Object.entries(expected).every(([key, value]) => sealed[key] === value)
  )
}

function matchesFailedPreparationStep(
  materialization: RepairCapsule['materialization'],
  intent: { steps: Array<{ stepId: string; action: string }> },
  evidence: ExplorePreparationEvidence,
  kind: RepairCheck['kind'],
) {
  const stepIndex = kind === 'search' ? 2 : 1
  const failed = JSON.parse(materialization.artifactJson).steps[kind === 'search' ? 3 : 1]
  const expected = explorePreparationOperations(evidence)[kind][stepIndex]![0]!
  if (!failed || !('css' in expected)) return false
  const actual = {
    operation: failed.operation.id,
    stepId: failed.stepId,
    selector: failed.locatorRequirements[0]?.reviewedSelector?.selector,
    evidenceHash: failed.locatorRequirements[0]?.reviewedSelector?.evidenceHash,
  }
  const required = {
    operation: expected.operation,
    stepId: intent.steps[stepIndex].stepId,
    selector: 'css=' + expected.css,
    evidenceHash: hashCanonical(evidence),
  }
  return Object.entries(required).every(([key, value]) => actual[key as keyof typeof actual] === value)
}

const reportDescriptor = z.object({
  kind: z.literal('report'),
  size: z.number().int().positive().max(256_000),
  contentHash: digest,
})

function readSealedReportDescriptor(
  capsule: RepairCapsule,
  cycle: RepairCycle,
  content: RepairContent,
  journey: QualityJourney,
) {
  const run =
    cycle.testRuns.length === 1 ? cycle.testRuns[0] : cycle.testRuns.find(row => row.preparedCapsuleId === capsule.id)
  if (!run) return null
  const receipt = cycle.evidenceReceipts.find(row => row.testRunId === run.testRunId)
  if (!receipt) return null
  const hasFinding = content.findings.some(
    finding =>
      finding.evidenceReceiptId === receipt.id &&
      finding.testRunId === run.testRunId &&
      finding.scenarioRevisionId === capsule.materialization.scenarioRevisionId,
  )
  if (!hasFinding) return null
  const sealed = JSON.parse(receipt.evidenceJson)
  if (!isSealedFailedRun(sealed, journey, cycle, run, receipt)) return null
  const scenarios = sealedRunScenarios(cycle, run.preparedCapsuleId, sealed)
  const scenario = scenarios?.find(
    item =>
      item.preparedCapsuleId === capsule.id && item.scenarioRevisionId === capsule.materialization.scenarioRevisionId,
  )
  if (!scenarios || scenario?.result !== 'FAILED') return null
  const testCaseId = scenarios.length > 1 ? scenario.testCaseId : undefined
  const descriptor = reportDescriptor.safeParse(
    (sealed.artifacts as Array<{ kind: string }>).find(artifact => artifact.kind === 'report'),
  )
  return descriptor.success ? { run, receipt, testCaseId, descriptor: descriptor.data } : null
}

async function readRepairCheck(
  capsule: RepairCapsule,
  cycle: RepairCycle,
  content: RepairContent,
  journey: QualityJourney,
  profile: RepairProfile,
  db: Db,
): Promise<RepairCheck | null> {
  const { materialization } = capsule
  const evidence = await readExploreSuccessorEvidence(materialization.attempt, db)
  const intent = JSON.parse(materialization.scenarioRevision.behavioralIntentJson)
  const kind = explorePreparationScenario(intent)
  if (!kind || !evidence || evidence.loadingRaceVerified || evidence.origin !== profile.origin) return null
  const report = readSealedReportDescriptor(capsule, cycle, content, journey)
  if (!report || !matchesFailedPreparationStep(materialization, intent, evidence, kind)) return null
  return {
    kind,
    index: kind === 'search' ? 3 : 1,
    action: intent.steps[kind === 'search' ? 2 : 1].action as string,
    catalogIdentity: exploreCatalogIdentity(evidence),
    runId: report.run.runId,
    ...(report.testCaseId ? { testCaseId: report.testCaseId } : {}),
    descriptor: report.descriptor,
    receipt: {
      id: report.receipt.id,
      hash: report.receipt.receiptHash,
      scenarioRevisionId: materialization.scenarioRevisionId,
    },
  }
}

export async function readExploreTimingRepairCandidate(journey: QualityJourney, db: Db) {
  if (!isRepairReviewEligible(journey)) return null
  const discoveryRevisionId = journey.activeDiscoveryRevisionId!
  const triageReportId = journey.activeTriageReportId!

  const [discovery, report, previousRepair, failedProbe] = await Promise.all([
    db.qualityJourneyDiscoveryRevision.findUnique({ where: { id: discoveryRevisionId } }),
    db.qualityJourneyTriageReport.findFirst({
      where: { id: triageReportId, journeyId: journey.id, review: null },
      include: { assignment: true },
    }),
    db.qualityJourneyReportReview.count({ where: { journeyId: journey.id, kind: verifiedAutomationCorrection } }),
    db.qualityJourneyEvent.findUnique({ where: { id: exploreRepairProbeEventId(triageReportId) } }),
  ])
  if (!report || !discovery || previousRepair || failedProbe) return null
  const profile = readScopedRepairProfile(discovery.scoutScopeJson)
  if (!profile) return null
  const content = qualityJourneyTriageReportSchema.parse(JSON.parse(report.reportJson))
  if (!isMatchingRepairReport(content, journey)) return null
  const cycle = await db.qualityJourneyExecutionCycle.findFirst({
    where: {
      id: report.assignment.executionCycleId,
      journeyId: journey.id,
      targetProjectId: journey.targetProjectId,
      cycleId: journey.activeCycleId,
      status: 'COMPLETED',
    },
    include: { testRuns: true, evidenceReceipts: true },
  })
  if (
    !cycle ||
    cycle.testRuns.length < 1 ||
    cycle.testRuns.length > 2 ||
    cycle.evidenceReceipts.length !== cycle.testRuns.length
  )
    return null
  const sources = z
    .array(z.object({ preparedCapsuleId: z.string() }))
    .length(2)
    .safeParse(JSON.parse(cycle.preparedCapsulesJson))
  if (!sources.success) return null
  const ids = cycle.testRuns.flatMap(run =>
    preparedRunMembers(sources.data, run.preparedCapsuleId, run.testRunId).map(item => item.preparedCapsuleId),
  )
  if (ids.length !== 2 || new Set(ids).size !== 2) return null
  const capsules = await db.qualityJourneyPreparedRuntimeCapsule.findMany({
    where: {
      id: { in: ids },
      journeyId: journey.id,
      targetProjectId: journey.targetProjectId,
      cycleId: journey.activeCycleId,
    },
    include: { materialization: { include: { attempt: true, scenarioRevision: true } } },
  })
  if (capsules.length !== 2) return null
  const checks: RepairCheck[] = []
  for (const capsule of capsules) {
    const check = await readRepairCheck(capsule, cycle, content, journey, profile, db)
    if (!check) return null
    checks.push(check)
  }
  if (new Set(checks.map(check => check.kind)).size !== 2) return null
  return { report, profile, checks }
}

const runReport = z
  .array(
    z.object({
      elements: z
        .array(
          z.object({
            tags: z.array(z.object({ name: z.string() })).optional(),
            steps: z
              .array(
                z.object({
                  name: z.string().optional(),
                  hidden: z.boolean().optional(),
                  result: z.object({ status: z.string(), error_message: z.string().optional() }),
                }),
              )
              .max(132),
          }),
        )
        .min(1)
        .max(2),
    }),
  )
  .min(1)
  .max(2)

export function showsPrematureExploreAssertion(
  value: unknown,
  check: Pick<RepairCheck, 'kind' | 'index' | 'action' | 'testCaseId'>,
) {
  const parsed = runReport.safeParse(value)
  if (!parsed.success) return false
  const elements = parsed.data.flatMap(feature => feature.elements)
  if (elements.length !== (check.testCaseId ? 2 : 1)) return false
  const selected = elements.filter(element => {
    if (!check.testCaseId) return true
    const ids = element.tags?.filter(tag => tag.name.startsWith('@tc_'))
    return ids?.length === 1 && ids[0].name === '@tc_' + check.testCaseId
  })
  if (selected.length !== 1) return false
  const steps = selected[0].steps.filter(step => !step.hidden && step.name)
  const failed = steps[check.index]
  const expectedError =
    check.kind === 'search'
      ? 'Ordered text count mismatch: expected 1, found 0.'
      : 'Locator input "target" for operation "browser.assertions.visible@1" must match exactly one element; found 0.'
  return (
    failed?.name === check.action &&
    failed.result.status === 'failed' &&
    failed.result.error_message?.split('\n')[0] === `OperationExecutionError: ${expectedError}` &&
    steps.slice(0, check.index).every(step => step.result.status === 'passed') &&
    steps.slice(check.index + 1).every(step => step.result.status === 'skipped')
  )
}

export async function verifyExploreTimingRunReports(
  candidate: NonNullable<Awaited<ReturnType<typeof readExploreTimingRepairCandidate>>>,
  client: PrismaClient,
  targetProjectId: string,
) {
  const artifacts = new TestRunArtifactAccessService(client)
  try {
    for (const check of candidate.checks) {
      const result = await artifacts.readBytes({
        runId: check.runId,
        kind: 'report',
        expectedTargetProjectId: targetProjectId,
      })
      if (
        result.bytes.length !== check.descriptor.size ||
        hashRuntimeCapsuleBytes(result.bytes) !== check.descriptor.contentHash ||
        !showsPrematureExploreAssertion(JSON.parse(result.bytes.toString('utf8')), check)
      )
        return false
    }
    return true
  } catch {
    return false
  }
}
