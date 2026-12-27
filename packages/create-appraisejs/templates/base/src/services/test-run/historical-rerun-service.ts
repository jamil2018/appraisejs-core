import { groupedRunId, preparedRunMembers } from '@/lib/quality-journey/execution-groups'
import { readJourneyAutonomy } from '@/lib/quality-journey/autonomy'
import type { Prisma, PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import { hashQualityJourneyExecutionValue } from '@/lib/quality-journey/execution-contracts'
import { freezeJourneyExecutionEnvironment } from '@/lib/quality-journey/execution-environment'
import { trustedHumanCoordinatorSession } from '@/services/coordinator/quality-journey-coordinator-session'
import {
  authorizeApprovedRerun,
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
type FrozenEffects = { scenarioRevisionId: string; actions?: string[]; nativePreflight?: 'typed-v1' }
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

function queuedRetry({ targetProjectId, testRunId }: Scope, client: PrismaClient) {
  return client.qualityJourneyExecutionCycle.findFirst({
    where: {
      targetProjectId,
      status: 'RESERVED',
      predecessorExecutionCycleId: { not: null },
      testRuns: { some: { testRunId, testRun: { targetProjectId, status: 'QUEUED' } } },
      journey: { designer: { isNot: null } },
    },
    select: {
      id: true,
      journeyId: true,
      journey: { select: { stateHash: true, designer: { select: { status: true } } } },
    },
  })
}

/** A retry of an inspected Journey stays queued until the person allows Appraise to check the pages again. */
export async function readJourneyAwaitingRetry(scope: Scope, client: PrismaClient = prisma) {
  const cycle = await queuedRetry(scope, client)
  return cycle?.journey.designer?.status === 'READY' ? cycle.journeyId : null
}

/** Where a started rerun stands, for the chat that asked for it. */
export async function readRerunProgress(scope: Scope, client: PrismaClient = prisma) {
  const { targetProjectId, testRunId } = scope
  const [run, queued] = await Promise.all([
    client.testRun.findFirst({
      where: { id: testRunId, targetProjectId },
      select: {
        status: true,
        result: true,
        qualityJourneyExecutionBinding: { select: { executionCycle: { select: { journeyId: true } } } },
        reports: { select: { id: true }, orderBy: { createdAt: 'desc' }, take: 1 },
      },
    }),
    queuedRetry(scope, client),
  ])
  if (!run?.qualityJourneyExecutionBinding) return null
  const design = queued?.journey.designer?.status
  const stage = design
    ? design === 'READY'
      ? ('waiting' as const)
      : design === 'RUNNING'
        ? ('checking' as const)
        : ('stopped' as const)
    : ['COMPLETED', 'CANCELLED'].includes(run.status)
      ? ('finished' as const)
      : ('running' as const)
  return {
    stage,
    status: run.status,
    result: run.result,
    journeyId: run.qualityJourneyExecutionBinding.executionCycle.journeyId,
    reportId: run.reports[0]?.id,
  }
}

export async function readHistoricalRerun(scope: Scope, client: PrismaClient = prisma) {
  const started = await readHistoricalRerunSuccessor(scope, client)
  if (started) return started
  const approval = await readHistoricalRunApproval(scope, client)
  if (!approval) return null
  const { journeyId, environmentId } = approval
  const idempotencyKey = rerunKey(scope)
  const [journey, environment, receipts, source] = await Promise.all([
    client.qualityJourney.findFirst({
      where: { id: journeyId, targetProjectId: scope.targetProjectId },
      select: {
        stateHash: true,
        activeCycleId: true,
        stage: true,
        status: true,
        autonomy: true,
        designer: { select: { status: true } },
        targetProject: { select: { fingerprint: true, kind: true } },
      },
    }),
    client.environment.findFirst({ where: { id: environmentId, targetProjectId: scope.targetProjectId } }),
    client.qualityJourneyExecutionEvidenceReceipt.findMany({
      where: { executionCycleId: approval.sourceCycleId },
      select: { id: true },
      orderBy: { id: 'asc' },
    }),
    client.qualityJourneyExecutionCycle.findUnique({
      where: { id: approval.sourceCycleId },
      select: { preparedCapsulesJson: true },
    }),
  ])
  if (
    !journey ||
    !environment ||
    !source ||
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
  // A rerun repeats these frozen inputs, so its permission covers exactly the effects recorded here.
  const frozen = (JSON.parse(source.preparedCapsulesJson) as FrozenEffects[]).find(
    item => item.scenarioRevisionId === approval.scenarioRevisionId,
  )
  if (!frozen) return null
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
    actions: frozen.actions ?? [],
    nativePreflight: frozen.nativePreflight,
    checksPagesFirst: Boolean(journey.designer),
    autonomy: readJourneyAutonomy(journey.autonomy),
    environmentName: environment.name,
    environmentUrl: environment.baseUrl,
  }
}

type ReadyRerun = Extract<Awaited<ReturnType<typeof readHistoricalRerun>>, { status: 'ready' }>

/** Requests a fresh single-use permission for the reviewed scope and grants it with the person's decision. */
async function reserveReviewedRerun(reviewed: ReadyRerun, targetProjectId: string, client: PrismaClient) {
  const scope = { journeyId: reviewed.journeyId, targetProjectId }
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
  const start = (permission?: { executionConsentId: string; scopeHash: string }) =>
    startQualityJourneyRerun(
      {
        ...scope,
        proposalId: proposal.id,
        expectedStateHash: reviewed.stateHash,
        environmentId: reviewed.environmentId,
        browserEngine: reviewed.browserEngine,
        idempotencyKey: reviewed.idempotencyKey,
        ...(permission && { executionConsentId: permission.executionConsentId }),
      },
      client,
      trustedHumanCoordinatorSession,
      permission ? { mode: 'CONFIRM', scopeHash: permission.scopeHash } : { mode: 'REQUEST' },
    )
  const requested = await start()
  const result = 'consentRequired' in requested ? await start(requested.consentRequired) : requested
  if ('consentRequired' in result) throw unavailable()
  return result.cycles[0]?.testRuns[0]?.testRunId
}

/**
 * One decision by the person covers the whole rerun they reviewed: a fresh single-use permission, the page check of an
 * inspected Journey, and the run. A test that then tries to change data still asks, as the Journey's autonomy says.
 * The page check takes a while, so the caller runs `work` after it has answered the person.
 */
export async function startReviewedRerun(
  input: Scope & { reviewHash: string },
  client: PrismaClient = prisma,
): Promise<{ status: 'started'; successorRunId?: string; work?: () => Promise<void> }> {
  const { reviewHash, ...scope } = input
  const { targetProjectId } = scope
  const reviewed = await readHistoricalRerun(scope, client)
  if (!reviewed || (reviewed.status === 'ready' && reviewed.reviewHash !== reviewHash)) throw unavailable()
  const successorRunId =
    reviewed.status === 'started'
      ? reviewed.successorRunId
      : await reserveReviewedRerun(reviewed, targetProjectId, client)
  const queued = successorRunId ? await queuedRetry({ testRunId: successorRunId, targetProjectId }, client) : null
  if (queued?.journey.designer?.status !== 'READY') return { status: 'started', successorRunId }
  const work = await authorizeApprovedRerun(
    {
      journeyId: queued.journeyId,
      targetProjectId,
      cycleId: queued.id,
      expectedStateHash: queued.journey.stateHash,
      idempotencyKey: `rerun-discovery:${queued.id}`,
    },
    client,
    trustedHumanCoordinatorSession,
  )
  return { status: 'started', successorRunId, work }
}

/** Its outcome is read from the saved page check and run, so a failure here needs no other record. */
export async function finishRerun(work: () => Promise<void>) {
  try {
    await work()
  } catch (error) {
    console.error('The page check stopped before the rerun could start.', error)
  }
}
