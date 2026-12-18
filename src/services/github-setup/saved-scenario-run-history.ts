import { z } from 'zod'

import prisma from '@/config/db-config'
import { journeyArtifactViewerHref } from '@/lib/quality-journey/artifact-viewer'
import { withProjectScope } from '@/lib/project-scope'
import { hashRuntimeCapsuleBytes } from '@/lib/runtime-capsule/contracts'
import { matchesNativeReportIdentity } from '@/lib/runtime-capsule/native-report'
import { readHistoricalRunApproval } from '@/services/report/journey-assertion-lineage'
import { journeyReportSealInclude, readReportSeal } from '@/services/test-run/journey-report-seal'
import { TestRunArtifactAccessService } from '@/services/test-run/test-run-artifact-access-service'

const maxReportBytes = 2 * 1024 * 1024
const nativeReport = z
  .array(
    z.object({
      appraiseNative: z.unknown().optional(),
      elements: z
        .array(
          z.object({
            steps: z
              .array(z.object({ result: z.object({ status: z.string() }) }))
              .min(1)
              .max(128),
          }),
        )
        .length(1),
    }),
  )
  .length(1)

function attemptMatchesResult(state: string, result: string) {
  return (result === 'PASSED' && state === 'COMPLETED') || (result === 'FAILED' && state === 'FAILED')
}

type HistoryScope = { targetProjectId: string; scenarioRevisionId: string }
type Client = typeof prisma

async function loadCandidates(client: Client, scope: HistoryScope) {
  const scenario = await client.qualityJourneyScenarioRevision.findFirst({
    where: {
      scenarioRevisionId: scope.scenarioRevisionId,
      portfolioRevision: { targetProjectId: scope.targetProjectId },
    },
    select: { contentHash: true },
  })
  if (!scenario) return []
  const prepared = await client.qualityJourneyPreparedRuntimeCapsule.findMany({
    where: {
      targetProjectId: scope.targetProjectId,
      status: 'PREPARED',
      materialization: {
        targetProjectId: scope.targetProjectId,
        scenarioRevisionId: scope.scenarioRevisionId,
        scenarioContentHash: scenario.contentHash,
      },
    },
    select: { id: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 24,
  })
  if (!prepared.length) return []
  const candidates = await client.testRun.findMany({
    where: {
      targetProjectId: scope.targetProjectId,
      intent: 'QUALITY_JOURNEY',
      status: 'COMPLETED',
      completedAt: { not: null },
      evidenceHealth: 'valid',
      qualityJourneyExecutionEvidence: { isNot: null },
      runtimeCapsuleExecutionAttempt: { state: { in: ['COMPLETED', 'FAILED'] }, completedAt: { not: null } },
      qualityJourneyExecutionBinding: {
        preparedCapsuleId: { in: prepared.map(item => item.id) },
        executionCycle: { targetProjectId: scope.targetProjectId, status: 'COMPLETED' },
      },
    },
    include: {
      ...journeyReportSealInclude,
      reports: { select: { id: true, targetProjectId: true, reportPath: true }, take: 2 },
    },
    orderBy: [{ completedAt: 'desc' }, { id: 'desc' }],
    take: 6,
  })
  return candidates.map(run => ({ run, scenarioContentHash: scenario.contentHash }))
}

type Candidate = Awaited<ReturnType<typeof loadCandidates>>[number]
type Artifacts = Pick<TestRunArtifactAccessService, 'readNativeSource' | 'readBytes'>

async function verifyHistoryCandidate(
  { run, scenarioContentHash }: Candidate,
  scope: HistoryScope,
  client: Client,
  access: Artifacts,
) {
  const seal = readReportSeal(run)
  const binding = run.qualityJourneyExecutionBinding
  const attempt = run.runtimeCapsuleExecutionAttempt
  const [report] = run.reports
  if (
    !seal ||
    !binding ||
    binding.runId !== run.runId ||
    !attempt ||
    !attemptMatchesResult(attempt.state, run.result) ||
    seal.cycle.targetProjectId !== scope.targetProjectId ||
    seal.cycle.environmentId !== run.environmentId ||
    seal.cycle.environmentSnapshotHash !== run.environmentSnapshotHash ||
    seal.capsule.targetProjectId !== scope.targetProjectId ||
    seal.capsule.integrityState !== 'ready' ||
    run.reports.length !== 1 ||
    report.targetProjectId !== scope.targetProjectId ||
    !run.reportPath ||
    (run.result !== 'PASSED' && run.result !== 'FAILED') ||
    seal.report.size > maxReportBytes
  )
    return null
  const result = run.result
  const owned = { runId: run.runId, expectedTestRunId: run.id, expectedTargetProjectId: scope.targetProjectId }
  const source = await access.readNativeSource(owned)
  if (
    !source ||
    source.reportPath !== report.reportPath ||
    source.scenarioRevisionId !== scope.scenarioRevisionId ||
    source.scenarioContentHash !== scenarioContentHash
  )
    return null

  const approval = await readHistoricalRunApproval(
    { testRunId: run.id, targetProjectId: scope.targetProjectId, requiredResult: result },
    client,
    {
      async readBytes(input) {
        // Verify and return the same buffer used by the retained approval/report verifier.
        const artifact = await access.readBytes(
          { ...owned, kind: 'report', storedPath: input.storedPath },
          maxReportBytes,
        )
        if (
          artifact.bytes.length !== seal.report.size ||
          hashRuntimeCapsuleBytes(artifact.bytes) !== seal.report.contentHash
        )
          throw new Error('The retained report no longer matches its seal.')
        const [feature] = nativeReport.parse(JSON.parse(artifact.bytes.toString('utf8')))
        if (
          !matchesNativeReportIdentity(feature.appraiseNative, {
            runId: run.runId,
            testRunId: run.id,
            attemptId: attempt.id,
            receiptHash: attempt.receiptHash,
            target: source.target,
            scenarioRevisionId: source.scenarioRevisionId,
            scenarioContentHash,
            planHash: source.planHash,
            sourceHash: source.sourceHash,
            result,
            steps: source.steps,
            projectedStatuses: feature.elements[0].steps.map(step => step.result.status),
          })
        )
          throw new Error('Report does not match the native execution receipt.')
        return artifact
      },
    },
  )
  if (
    approval?.scenarioRevisionId !== scope.scenarioRevisionId ||
    approval.scenarioContentHash !== scenarioContentHash ||
    approval.nativeTarget !== source.target ||
    approval.attemptId !== attempt.id ||
    approval.receiptId !== seal.receiptId ||
    approval.receiptHash !== seal.receiptHash
  )
    return null

  return {
    href: journeyArtifactViewerHref(
      withProjectScope('/reports/' + encodeURIComponent(report.id), scope.targetProjectId),
    ),
    target: source.target,
  }
}

/**
 * A saved proposal pins portable Playwright code. Managed Journey receipts can support
 * scenario history, but they cannot establish that either saved portable artifact ran.
 */
export async function readSavedScenarioRunHistory(
  scope: HistoryScope,
  client: Client = prisma,
  access: Artifacts = new TestRunArtifactAccessService(client),
) {
  const candidates = await loadCandidates(client, scope)
  for (const candidate of candidates) {
    const history = await verifyHistoryCandidate(candidate, scope, client, access).catch(() => null)
    if (history) return history
  }
  return null
}
