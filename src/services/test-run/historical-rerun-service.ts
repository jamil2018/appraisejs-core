import type { Prisma, PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import {
  hashQualityJourneyExecutionValue,
  qualityJourneyExecutionConsentScopeSchema,
} from '@/lib/quality-journey/execution-contracts'
import { freezeJourneyExecutionEnvironment } from '@/lib/quality-journey/execution-environment'
import { trustedHumanCoordinatorSession } from '@/services/coordinator/quality-journey-coordinator-session'
import {
  historicalRunRerunKey,
  proposeQualityJourneyRerun,
  startQualityJourneyRerun,
} from '@/services/coordinator/quality-journey-execution-service'
import { readHistoricalRunApproval } from '@/services/report/journey-assertion-lineage'
import { ServiceError } from '@/services/shared/errors'

type Scope = { testRunId: string; targetProjectId: string }
type Permission = { executionConsentId: string; scopeHash: string }
const unavailable = () =>
  new ServiceError('This check or its target changed. Reopen the run to review its saved approval.', 'CONFLICT', 409)

/** A successor belongs to the exact source attempt's proposal, cycle, and prepared capsule. */
export async function readHistoricalRerunSuccessor(
  scope: Scope,
  client: PrismaClient | Prisma.TransactionClient = prisma,
) {
  const proposal = await client.qualityJourneyExecutionRerunProposal.findFirst({
    where: {
      targetProjectId: scope.targetProjectId,
      idempotencyKey: historicalRunRerunKey(scope.testRunId),
      status: 'STARTED',
      sourceExecutionCycle: {
        targetProjectId: scope.targetProjectId,
        testRuns: {
          some: {
            testRunId: scope.testRunId,
            testRun: { targetProjectId: scope.targetProjectId },
          },
        },
      },
    },
    select: {
      journeyId: true,
      sourceExecutionCycleId: true,
      idempotencyKey: true,
      sourceExecutionCycle: {
        select: { testRuns: { where: { testRunId: scope.testRunId }, select: { preparedCapsuleId: true } } },
      },
      successorExecutionCycle: {
        select: {
          targetProjectId: true,
          journeyId: true,
          predecessorExecutionCycleId: true,
          idempotencyKey: true,
          testRuns: {
            take: 2,
            select: { preparedCapsuleId: true, testRun: { select: { id: true, targetProjectId: true } } },
          },
        },
      },
    },
  })
  if (!proposal) return null
  const successor = proposal.successorExecutionCycle
  const binding = successor?.testRuns[0]
  const verified =
    successor?.targetProjectId === scope.targetProjectId &&
    successor.journeyId === proposal.journeyId &&
    successor.predecessorExecutionCycleId === proposal.sourceExecutionCycleId &&
    successor.idempotencyKey === proposal.idempotencyKey &&
    successor.testRuns.length === 1 &&
    binding &&
    binding.testRun.targetProjectId === scope.targetProjectId &&
    binding.testRun.id !== scope.testRunId &&
    binding.preparedCapsuleId === proposal.sourceExecutionCycle.testRuns[0]?.preparedCapsuleId
  return { status: 'started' as const, successorRunId: verified ? binding.testRun.id : undefined }
}

export async function readHistoricalRerun(scope: Scope, client: PrismaClient = prisma) {
  const started = await readHistoricalRerunSuccessor(scope, client)
  if (started) return started
  const approval = await readHistoricalRunApproval(scope, client)
  if (!approval) return null
  const { journeyId, environmentId } = approval
  const idempotencyKey = historicalRunRerunKey(scope.testRunId)
  const [journey, environment, receipts] = await Promise.all([
    client.qualityJourney.findFirst({
      where: { id: journeyId, targetProjectId: scope.targetProjectId },
      select: {
        stateHash: true,
        activeCycleId: true,
        stage: true,
        status: true,
        targetProject: { select: { fingerprint: true, kind: true } },
      },
    }),
    client.environment.findFirst({ where: { id: environmentId, targetProjectId: scope.targetProjectId } }),
    client.qualityJourneyExecutionEvidenceReceipt.findMany({
      where: { executionCycleId: approval.sourceCycleId },
      select: { id: true },
      orderBy: { id: 'asc' },
    }),
  ])
  if (
    !journey ||
    !environment ||
    journey.status !== 'ACTIVE' ||
    journey.activeCycleId !== approval.cycleId ||
    !['TRIAGE', 'REPORT_REVIEW'].includes(journey.stage) ||
    journey.targetProject.fingerprint !== approval.targetFingerprint
  )
    return null
  try {
    if (
      freezeJourneyExecutionEnvironment(environment, journey.targetProject.kind).hash !==
      approval.environmentSnapshotHash
    )
      return null
  } catch {
    return null
  }
  const sourceEvidenceReceiptIds = receipts.map(receipt => receipt.id)
  if (!sourceEvidenceReceiptIds.includes(approval.receiptId)) return null
  const reviewHash = hashQualityJourneyExecutionValue({
    ...scope,
    ...approval,
    stateHash: journey.stateHash,
    sourceEvidenceReceiptIds,
  })
  return {
    status: 'ready' as const,
    ...approval,
    reviewHash,
    stateHash: journey.stateHash,
    idempotencyKey,
    sourceEvidenceReceiptIds,
    environmentName: environment.name,
    environmentUrl: environment.baseUrl,
  }
}

export async function submitHistoricalRerun(
  input: Scope & { reviewHash: string; permission?: Permission },
  client: PrismaClient = prisma,
) {
  const reviewed = await readHistoricalRerun(
    { testRunId: input.testRunId, targetProjectId: input.targetProjectId },
    client,
  )
  if (reviewed?.status === 'started') return reviewed
  if (!reviewed || reviewed.reviewHash !== input.reviewHash) throw unavailable()
  const scope = { journeyId: reviewed.journeyId, targetProjectId: input.targetProjectId }
  const proposal = await proposeQualityJourneyRerun(
    {
      ...scope,
      idempotencyKey: reviewed.idempotencyKey,
      sourceCycleId: reviewed.sourceCycleId,
      sourceEvidenceReceiptIds: reviewed.sourceEvidenceReceiptIds,
      selectedScenarioRevisionIds: [reviewed.scenarioRevisionId],
      reason: 'Rerun the historical check with its original approved scope.',
    },
    client,
    trustedHumanCoordinatorSession,
  )
  const result = await startQualityJourneyRerun(
    {
      ...scope,
      proposalId: proposal.id,
      expectedStateHash: reviewed.stateHash,
      environmentId: reviewed.environmentId,
      browserEngine: reviewed.browserEngine,
      idempotencyKey: reviewed.idempotencyKey,
      ...(input.permission ? { executionConsentId: input.permission.executionConsentId } : {}),
    },
    client,
    trustedHumanCoordinatorSession,
    input.permission ? { mode: 'CONFIRM', scopeHash: input.permission.scopeHash } : { mode: 'REQUEST' },
  )
  if ('consentRequired' in result) {
    const { executionConsentId, scopeHash } = result.consentRequired
    const permission = { executionConsentId, scopeHash }
    const consent = await client.qualityJourneyExecutionConsent.findFirstOrThrow({
      where: { ...scope, id: permission.executionConsentId, scopeHash: permission.scopeHash },
      select: { scopeJson: true },
    })
    const { actions, nativeTarget, nativePreflight } = qualityJourneyExecutionConsentScopeSchema.parse(
      JSON.parse(consent.scopeJson),
    )
    return {
      status: 'permission' as const,
      permission,
      actions,
      ...(nativeTarget ? { nativeTarget } : {}),
      ...(nativePreflight ? { nativePreflight } : {}),
    }
  }
  return { status: 'started' as const, successorRunId: result.cycles[0]?.testRuns[0]?.testRunId }
}
