import type { Prisma, PrismaClient, QualityJourney, QualityJourneyWorkItem } from '@prisma/client'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { ServiceError } from '@/services/shared/errors'
import { withAppManagedWorker } from './app-managed-worker-pool'
import {
  collectExplorePreparationEvidence,
  explorePath,
  explorePreparationScenario,
  readExplorePreparationProfile,
} from './explore-preparation-evidence'
import {
  exploreRecoveryEventId,
  exploreRecoveryEventType,
  exploreRecoveryRecord,
  readExploreRecoveryRecord,
} from './explore-preparation-recovery-record'
import { readInternalAutomatorAssignment } from './quality-journey-automation-service'
import { withJourneyBusinessWriteJoinInTransaction } from './quality-journey-business-write-join'
import { qualityJourneyRemediationScope } from './quality-journey-remediation-scope'
import {
  isManagedPreparationBindingRejection,
  isVerifiedExploreEvidenceRejection,
} from './managed-automator-preparation-rejection'
import { assertCoordinatorRecoverySession } from './quality-journey-coordinator-session'

type Scope = { journeyId: string; targetProjectId: string; expectedStateHash: string }
type RejectedAttempt = Prisma.QualityJourneyWorkAttemptGetPayload<{ include: { authorization: true } }>
type ScopedJourney = Prisma.QualityJourneyGetPayload<{ include: { currentCoordinatorSession: true } }>

function isActiveAutomator(journey: QualityJourney, item: QualityJourneyWorkItem) {
  return (
    journey.hostingMode === 'APP_SERVER_LOCAL_V1' &&
    journey.stage === 'AUTOMATION' &&
    journey.status === 'ACTIVE' &&
    item.role === 'AUTOMATOR' &&
    item.cycleId === journey.activeCycleId &&
    (JSON.parse(journey.activeWorkItemIdsJson) as string[]).includes(item.id) &&
    ['IN_PROGRESS', 'REPLACEMENT_REQUESTED'].includes(item.status) &&
    item.currentAttempt === 1
  )
}

async function readEligibleAttempt(
  journey: QualityJourney,
  item: QualityJourneyWorkItem,
  tx: Prisma.TransactionClient,
) {
  const attempt = await tx.qualityJourneyWorkAttempt.findUnique({
    where: { workItemId_attempt: { workItemId: item.id, attempt: item.currentAttempt } },
    include: { authorization: true },
  })
  if (!attempt || !hasRejectedDispatchState(attempt, journey.targetProjectId)) return null
  const authorization = attempt.authorization
  if (!authorization || authorization.cancelledAt || authorization.revokedAt) return null
  if (
    authorization.maxAttempts <=
    (await tx.qualityJourneyWorkAttempt.count({ where: { authorizationId: authorization.id } }))
  )
    return null
  return attempt
}

function hasRejectedDispatchState(attempt: RejectedAttempt, projectId: string) {
  return (
    Boolean(attempt.failureJson) &&
    attempt.dispatchAdapterId === 'APP_SERVER_LOCAL_V1_PREPARATION_AUTOMATOR' &&
    Boolean(attempt.managedWorkerPoolDispatch) &&
    Boolean(attempt.externalAdmittedAt) &&
    attempt.executionMode === 'EXTERNAL_V1' &&
    attempt.externalPrincipalId === `appraise-local:${projectId}` &&
    attempt.externalPrincipalAssurance === 'PROJECT_CREDENTIAL_ONLY' &&
    !hasSubmissionArtifacts(attempt)
  )
}

function hasSubmissionArtifacts(attempt: RejectedAttempt) {
  return Boolean(
    attempt.resultHash ||
    attempt.resultJson ||
    attempt.spawnRequestJson ||
    attempt.spawnReceiptJson ||
    attempt.dispatchKey,
  )
}

async function readRejectedEvidence(
  journey: QualityJourney,
  item: QualityJourneyWorkItem,
  attempt: RejectedAttempt,
  tx: Prisma.TransactionClient,
) {
  const failure = JSON.parse(attempt.failureJson!)
  if (isVerifiedExploreEvidenceRejection(failure)) {
    const evidence = (await qualityJourneyRemediationScope(journey.id, item.cycleId, tx))?.verifiedExploreRepair
      ?.evidence
    if (
      !evidence ||
      !failure.compiledCall ||
      !failure.candidate ||
      hashCanonical(failure.compiledCall) !== failure.compiledCallHash ||
      hashCanonical(failure.candidate) !== failure.candidateHash
    )
      return null
    return { verifiedEvidence: evidence }
  }
  return isManagedPreparationBindingRejection(failure) ? { verifiedEvidence: undefined } : null
}

async function readReplacementEvidence(
  item: QualityJourneyWorkItem,
  attempt: RejectedAttempt,
  tx: Prisma.TransactionClient,
) {
  if (attempt.dispatchReservedAt || attempt.dispatchStartedAt) return null
  const record = await readExploreRecoveryRecord(item, attempt, tx)
  return record?.outcome.status === 'VERIFIED'
    ? { status: 'READY_TO_RETRY' as const, evidence: record.outcome.evidence }
    : null
}

async function readUnsubmittedDispatch(
  journey: QualityJourney,
  item: QualityJourneyWorkItem,
  attempt: RejectedAttempt,
  tx: Prisma.TransactionClient,
) {
  if (!hasStartedRejectedDispatch(attempt)) return null
  const [accepted, materialized, runs, recovery, discovery] = await Promise.all([
    tx.qualityJourneyExternalSubmissionAcceptance.count({ where: { attemptId: attempt.id } }),
    tx.qualityJourneyAutomationMaterialization.count({ where: { attemptId: attempt.id } }),
    tx.qualityJourneyProviderRun.count({ where: { workItemId: item.id } }),
    tx.qualityJourneyAutomationRequestReceipt.count({ where: { attemptId: attempt.id } }),
    journey.activeDiscoveryRevisionId
      ? tx.qualityJourneyDiscoveryRevision.findUnique({
          where: { id: journey.activeDiscoveryRevisionId },
          select: { scoutScopeJson: true },
        })
      : null,
  ])
  if ([accepted, materialized, runs, recovery].some(Boolean) || !discovery) return null
  const scope = JSON.parse(discovery.scoutScopeJson) as {
    routes: string[]
    environmentBindings: { targetOrigin: string; discoveryAuthTransitPolicyJson: string | null }[]
  }
  return scope
}

function hasStartedRejectedDispatch(attempt: RejectedAttempt) {
  return attempt.status === 'IN_PROGRESS' && Boolean(attempt.dispatchReservedAt) && Boolean(attempt.dispatchStartedAt)
}

function readScopedExploreProfile(scope: NonNullable<Awaited<ReturnType<typeof readUnsubmittedDispatch>>>) {
  if (scope.routes.length !== 1 || scope.routes[0] !== explorePath || scope.environmentBindings.length !== 1)
    return null
  const environment = scope.environmentBindings[0]!
  if (environment.discoveryAuthTransitPolicyJson !== null) return null
  return readExplorePreparationProfile(environment.targetOrigin)
}

async function hasApprovedExploreScenarios(
  journey: QualityJourney,
  item: QualityJourneyWorkItem,
  tx: Prisma.TransactionClient,
) {
  const assignment = await readInternalAutomatorAssignment(journey, item, tx)
  const scenarios = assignment.scenarios.map(scenario => explorePreparationScenario(scenario.behavioralIntent))
  return scenarios.length === 2 && scenarios.includes('search') && scenarios.includes('inventory')
}

async function readEvidenceOpportunity(
  journey: QualityJourney,
  item: QualityJourneyWorkItem,
  attempt: RejectedAttempt,
  tx: Prisma.TransactionClient,
) {
  const scope = await readUnsubmittedDispatch(journey, item, attempt, tx)
  if (!scope) return null
  const profile = readScopedExploreProfile(scope)
  if (!profile) return null
  // One observation per source configuration. A corrected source can unblock the same Journey.
  // The profile fingerprint stays internal; neither the provider nor the UI receives the public key.
  const sourceFingerprint = hashCanonical([
    profile.origin,
    profile.source?.href ?? null,
    profile.publishableKey ?? null,
  ])
  const failureEventId = exploreRecoveryEventId(attempt.id) + ':' + sourceFingerprint.slice(7)
  if (await tx.qualityJourneyEvent.findUnique({ where: { id: failureEventId }, select: { id: true } })) return null
  if (!(await hasApprovedExploreScenarios(journey, item, tx))) return null
  return { profile, failureEventId }
}

export async function readExplorePreparationRecovery(
  journey: QualityJourney,
  item: QualityJourneyWorkItem,
  tx: Prisma.TransactionClient,
) {
  if (!isActiveAutomator(journey, item)) return null
  const attempt = await readEligibleAttempt(journey, item, tx)
  if (!attempt) return null
  const rejection = await readRejectedEvidence(journey, item, attempt, tx)
  if (!rejection) return null
  if (item.status === 'REPLACEMENT_REQUESTED') return readReplacementEvidence(item, attempt, tx)
  const opportunity = await readEvidenceOpportunity(journey, item, attempt, tx)
  return opportunity ? { status: 'NEEDS_EVIDENCE' as const, attempt, ...opportunity, ...rejection } : null
}

function hasScopedRecoveryOwner(journey: ScopedJourney, input: Scope, principalId: string) {
  const session = journey.currentCoordinatorSession
  return (
    journey.stateHash === input.expectedStateHash &&
    session?.status === 'ACTIVE' &&
    session.ownerPrincipalId === principalId &&
    session.generation !== null &&
    JSON.parse(journey.blockerIdsJson).length === 0 &&
    JSON.parse(journey.unresolvedQuestionIdsJson).length === 0
  )
}

async function readScopedRecovery(input: Scope, tx: Prisma.TransactionClient) {
  const journey = await tx.qualityJourney.findFirstOrThrow({
    where: { id: input.journeyId, targetProjectId: input.targetProjectId },
    include: { currentCoordinatorSession: true },
  })
  const session = journey.currentCoordinatorSession
  const principalId = `appraise-local:${input.targetProjectId}`
  if (!hasScopedRecoveryOwner(journey, input, principalId) || !session || session.generation === null) return null
  const item = await tx.qualityJourneyWorkItem.findFirst({
    where: {
      journeyId: journey.id,
      cycleId: journey.activeCycleId,
      role: 'AUTOMATOR',
      id: { in: JSON.parse(journey.activeWorkItemIdsJson) as string[] },
    },
  })
  if (!item) return null
  const recovery = await readExplorePreparationRecovery(journey, item, tx)
  if (recovery?.status !== 'NEEDS_EVIDENCE') return null
  return {
    ...recovery,
    item,
    owner: {
      ...input,
      coordinatorSessionId: session.id,
      coordinatorGeneration: session.generation,
      coordinatorPrincipalId: principalId,
    },
  }
}

async function finishRejectedAttempt(attempt: RejectedAttempt, tx: Prisma.TransactionClient) {
  const predecessor = { id: attempt.id, status: 'IN_PROGRESS' as const, failureJson: attempt.failureJson }
  const failed = {
    status: 'FAILED' as const,
    completedAt: new Date(),
    dispatchReservedAt: null,
    dispatchStartedAt: null,
  }
  const changed = await tx.qualityJourneyWorkAttempt.updateMany({ where: predecessor, data: failed })
  if (changed.count !== 1) throw new ServiceError('The rejected Automator changed concurrently.', 'CONFLICT')
}

export async function recoverAppManagedExplorePreparation(input: Scope, client: PrismaClient) {
  const initial = await client.$transaction(async tx => readScopedRecovery(input, tx))
  if (!initial) return false
  return withAppManagedWorker({ ...input, reconcilingRejectedAttemptId: initial.attempt.id }, client, async worker => {
    const outcome = initial.verifiedEvidence
      ? { status: 'VERIFIED' as const, evidence: initial.verifiedEvidence }
      : await collectExplorePreparationEvidence(initial.profile)
    return client.$transaction(async tx => {
      const current = await readScopedRecovery(input, tx)
      if (
        !current ||
        initial.attempt.id !== current.attempt.id ||
        initial.attempt.failureJson !== current.attempt.failureJson ||
        initial.owner.coordinatorSessionId !== current.owner.coordinatorSessionId ||
        initial.owner.coordinatorGeneration !== current.owner.coordinatorGeneration ||
        initial.failureEventId !== current.failureEventId
      )
        return false
      await worker.assertSetup(tx)
      return withJourneyBusinessWriteJoinInTransaction(tx, input, current.owner, async beforeWrite => {
        const { attempt, item } = current
        await assertCoordinatorRecoverySession(current.owner, { ...input, attemptId: attempt.id }, tx)
        await beforeWrite(tx, input)
        const record = exploreRecoveryRecord.parse({
          workItemId: item.id,
          predecessorAttemptId: attempt.id,
          successorAttempt: attempt.attempt + 1,
          inputHash: item.inputHash,
          failureHash: hashCanonical(JSON.parse(attempt.failureJson!)),
          dispatchReservedAt: attempt.dispatchReservedAt!.toISOString(),
          dispatchStartedAt: attempt.dispatchStartedAt!.toISOString(),
          outcome,
        })
        const { _max } = await tx.qualityJourneyEvent.aggregate({
          where: { journeyId: input.journeyId },
          _max: { sequence: true },
        })
        const blockerId = `qjb_explore_preparation_${attempt.id}`
        await tx.qualityJourneyEvent.create({
          data: {
            id: outcome.status === 'VERIFIED' ? exploreRecoveryEventId(attempt.id) : current.failureEventId,
            journeyId: input.journeyId,
            targetProjectId: input.targetProjectId,
            sequence: (_max.sequence ?? 0) + 1,
            eventType: exploreRecoveryEventType,
            predecessorStateHash: input.expectedStateHash,
            successorStateHash: input.expectedStateHash,
            payloadJson: canonicalContractJson(record),
          },
        })
        if (outcome.status !== 'VERIFIED') {
          const inventory = outcome.status === 'INVENTORY_UNVERIFIED'
          const message = {
            reasonCode: inventory ? 'PUBLICATION_INVENTORY_UNVERIFIED' : 'EXPLORE_PREPARATION_EVIDENCE_UNAVAILABLE',
            summary: inventory
              ? 'Which source is authoritative for the public Explore publication inventory?'
              : 'Appraise verified the publication inventory but could not verify the Explore controls and article evidence.',
            responsibleActor: inventory ? 'USER' : 'APPRAISE',
            requiredResolution: inventory
              ? 'Provide the authoritative source for this deployment so Appraise can verify the inventory.'
              : 'Appraise needs verified evidence for the approved Explore scenarios before preparing tests.',
          }
          await tx.qualityJourneyBlocker.upsert({
            where: { id: blockerId },
            update: message,
            create: {
              ...message,
              id: blockerId,
              journeyId: input.journeyId,
              targetProjectId: input.targetProjectId,
              affectedNodeIdsJson: canonicalContractJson([item.id]),
              safeResumeCommand: 'NONE',
            },
          })
          return false
        }
        await tx.qualityJourneyBlocker.updateMany({
          where: { id: blockerId, status: 'ACTIVE' },
          data: { status: 'RESOLVED', resolvedAt: new Date() },
        })
        await finishRejectedAttempt(attempt, tx)
        await tx.qualityJourneyWorkItem.update({
          where: { id: item.id },
          data: { status: 'REPLACEMENT_REQUESTED', version: { increment: 1 } },
        })
        return true
      })
    })
  })
}
