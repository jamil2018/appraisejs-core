import { groupedRunId, preparedRunMembers } from '@/lib/quality-journey/execution-groups'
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

type Scope = { testRunId: string; targetProjectId: string; scenarioRevisionId?: string }
export async function historicalRunChoices(scope: Scope, client: PrismaClient = prisma) {
  const binding = await client.qualityJourneyExecutionTestRun.findFirst({
    where: { testRunId: scope.testRunId, executionCycle: { targetProjectId: scope.targetProjectId } },
    select: {
      preparedCapsuleId: true,
      executionCycle: { select: { id: true, preparedCapsulesHash: true, preparedCapsulesJson: true } },
    },
  })
  if (!binding) return []
  const cycle = binding.executionCycle
  try {
    const sources = JSON.parse(cycle.preparedCapsulesJson) as {
      preparedCapsuleId: string
      testCaseId: string
      scenarioRevisionId: string
    }[]
    if (hashQualityJourneyExecutionValue(sources) !== cycle.preparedCapsulesHash) return []
    const choices = preparedRunMembers(sources, binding.preparedCapsuleId, scope.testRunId)
    return choices.length > 1 && groupedRunId(cycle.id, choices) === scope.testRunId ? choices : []
  } catch {
    return []
  }
}
function rerunKey(scope: Scope) {
  return historicalRunRerunKey(
    scope.scenarioRevisionId
      ? hashQualityJourneyExecutionValue([scope.testRunId, scope.scenarioRevisionId]).slice(7)
      : scope.testRunId,
  )
}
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
      idempotencyKey: rerunKey(scope),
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
        select: {
          preparedCapsulesJson: true,
          preparedCapsulesHash: true,
          testRuns: { where: { testRunId: scope.testRunId }, select: { preparedCapsuleId: true } },
        },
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
  const source = proposal.sourceExecutionCycle
  const bindingId = source.testRuns[0]?.preparedCapsuleId
  const frozen = JSON.parse(source.preparedCapsulesJson) as { preparedCapsuleId: string; scenarioRevisionId: string }[]
  const members =
    bindingId && hashQualityJourneyExecutionValue(frozen) === source.preparedCapsulesHash
      ? preparedRunMembers(frozen, bindingId, scope.testRunId)
      : []
  const selected = scope.scenarioRevisionId
    ? members.filter(s => s.scenarioRevisionId === scope.scenarioRevisionId)
    : members
  const verified =
    successor?.targetProjectId === scope.targetProjectId &&
    successor.journeyId === proposal.journeyId &&
    successor.predecessorExecutionCycleId === proposal.sourceExecutionCycleId &&
    successor.idempotencyKey === proposal.idempotencyKey &&
    successor.testRuns.length === 1 &&
    binding &&
    binding.testRun.targetProjectId === scope.targetProjectId &&
    binding.testRun.id !== scope.testRunId &&
    selected.length === 1 &&
    binding.preparedCapsuleId === selected[0].preparedCapsuleId
  return { status: 'started' as const, successorRunId: verified ? binding.testRun.id : undefined }
}

/** A retry of an inspected Journey stays queued until the person allows discovery on the Journey itself. */
export async function readJourneyAwaitingRetry(scope: Scope, client: PrismaClient = prisma) {
  const { targetProjectId, testRunId } = scope
  const cycle = await client.qualityJourneyExecutionCycle.findFirst({
    where: {
      targetProjectId,
      status: 'RESERVED',
      predecessorExecutionCycleId: { not: null },
      testRuns: { some: { testRunId, testRun: { targetProjectId, status: 'QUEUED' } } },
      journey: { designer: { status: 'READY' } },
    },
    select: { journeyId: true },
  })
  return cycle?.journeyId ?? null
}

export async function readHistoricalRerun(scope: Scope, client: PrismaClient = prisma) {
  const started = await readHistoricalRerunSuccessor(scope, client)
  if (started) return started
  const approval = await readHistoricalRunApproval(scope, client)
  if (!approval) return null
  const { journeyId, environmentId } = approval
  const idempotencyKey = rerunKey(scope)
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
    ...(scope.scenarioRevisionId && { selectedScenarioRevisionId: scope.scenarioRevisionId }),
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
    {
      testRunId: input.testRunId,
      targetProjectId: input.targetProjectId,
      ...(input.scenarioRevisionId && { scenarioRevisionId: input.scenarioRevisionId }),
    },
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
