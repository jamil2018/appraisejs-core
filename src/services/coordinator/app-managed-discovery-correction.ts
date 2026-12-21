import { grokCleanupEvidence } from './grok-journey-binding'
import type { PrismaClient, QualityJourneyWorkAttempt } from '@prisma/client'
import prisma from '@/config/db-config'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { ServiceError } from '@/services/shared/errors'
import {
  renewRejectedResourceAuthorization,
  setQualityJourneyActiveWorkItemsWithBusinessJoinInTransaction,
} from './quality-journey-service'
import { assertCoordinatorAttemptSession, assertCurrentCoordinatorSession } from './quality-journey-coordinator-session'
import {
  assertJourneyBusinessGroupSupportsNoInvalidationInTransaction,
  withJourneyBusinessWriteJoinInTransaction,
} from './quality-journey-business-write-join'
import { readInternalDiscoveryAssignment, retryQualityJourneyDiscovery } from './quality-journey-discovery-service'
import { assertManagedJourneyProviderQuiescent } from './quality-journey-provider-recovery'
import { releaseAppManagedWorkerAfterCleanup } from './app-managed-worker-pool'

function conflict(message: string): never {
  throw new ServiceError(message, 'CONFLICT')
}
type Input = { journeyId: string; targetProjectId: string; expectedStateHash: string }

/** These exact sender diagnostics originate in verifyManagedAnalysisExecutable, before credential access,
 * private-root creation or spawn. The legacy cleanup=false marker meant the service had not reached a returned
 * sender result; it does not mean a process existed. Do not generalize this exception to arbitrary native errors.
 */
function isPreModelExecutableRefusal(failure: Record<string, unknown>) {
  return (
    failure.state === 'UNKNOWN' &&
    failure.stage === 'NATIVE_SEND' &&
    failure.reason === 'NATIVE_SEND_DID_NOT_COMPLETE' &&
    failure.senderCleanupVerified === false &&
    failure.canonicalSubmissionStarted === false &&
    failure.refusalCategory === 'UNCLASSIFIED_REFUSAL' &&
    [
      'Managed Analysis requires pinned Codex 0.169.1; attempt outcome UNKNOWN',
      'Managed Analysis requires a supported Codex executable; attempt outcome UNKNOWN',
    ].includes(failure.detail as string) &&
    Object.keys(failure).length === 7
  )
}

// Legacy Grok used a supervised, single-use ACP process. lookup() awaits child close
// before returning or throwing. The only early exit from worker.run is its deadline,
// a ServiceError recorded as CANONICAL_CONFLICT, never UNCLASSIFIED_REFUSAL.
// Restrict this migration to the exact historical diagnostic and scoped dispatch.
function isSettledLegacyGrokFailure(attempt: QualityJourneyWorkAttempt, failure: Record<string, unknown>) {
  if (
    !attempt.managedWorkerPoolDispatch ||
    !attempt.managedDispatchIdentityJson ||
    attempt.leaseExpiresAt > new Date() ||
    attempt.spawnReceiptJson ||
    attempt.spawnRequestJson ||
    attempt.dispatchKey
  )
    return false
  const identity = JSON.parse(attempt.managedDispatchIdentityJson)
  return (
    identity?.provider === 'CURSOR' &&
    identity.protocol === 'cursor-acp/v1' &&
    /^[a-f0-9]{64}$/.test(identity.accountFingerprint) &&
    /^[a-f0-9]{64}$/.test(identity.bundleSha256) &&
    canonicalContractJson(failure) ===
      canonicalContractJson({
        state: 'UNKNOWN',
        stage: 'NATIVE_SEND',
        reason: 'NATIVE_SEND_DID_NOT_COMPLETE',
        senderCleanupVerified: false,
        canonicalSubmissionStarted: false,
        refusalCategory: 'UNCLASSIFIED_REFUSAL',
        detail: 'Grok Build sender did not complete; the original outcome may be unknown.',
      })
  )
}

/** A new canonical assignment after proven absence of native effects or completed cleanup, and no original commit.
 * Never resends, replaces a candidate, erases the original failure, or adopts uncertain native work.
 * Mixed invalidation is deliberately limited to the existing legacy enrollment boundary.
 */
async function reconcileAppManagedDiscoveryRole(
  input: Input,
  role: 'SCOUT' | 'RESOURCE_EXPLORER',
  client: PrismaClient,
  retry?: { attemptId: string; automatic: boolean },
) {
  return client.$transaction(async tx => {
    const journey = await tx.qualityJourney.findFirst({
      where: { id: input.journeyId, targetProjectId: input.targetProjectId },
    })
    if (!journey) throw new ServiceError('Quality Journey not found.', 'NOT_FOUND')
    const session = journey.currentCoordinatorSessionId
      ? await tx.qualityJourneyCoordinatorSession.findUnique({ where: { id: journey.currentCoordinatorSessionId } })
      : null
    if (
      !session ||
      session.generation === null ||
      session.ownerPrincipalId !== `appraise-local:${input.targetProjectId}`
    )
      conflict('Explorer correction requires the original current app-owned coordinator.')
    const binding = {
      ...input,
      coordinatorSessionId: session.id,
      coordinatorGeneration: session.generation,
      coordinatorPrincipalId: session.ownerPrincipalId,
    }
    await assertCurrentCoordinatorSession(binding, tx)
    const eventId = retry
      ? `resource_selection_retry_${retry.attemptId}`
      : `app_explorer_correction_${hashCanonical({ ...input, role }).slice(7)}`
    const prior = await tx.qualityJourneyEvent.findUnique({ where: { id: eventId } })
    if (prior) {
      const recorded = JSON.parse(prior.payloadJson)
      if (
        prior.journeyId !== journey.id ||
        prior.targetProjectId !== input.targetProjectId ||
        recorded.coordinatorSessionId !== session.id ||
        recorded.coordinatorGeneration !== session.generation
      )
        conflict('Explorer correction belongs to another ownership generation.')
      return {
        expectedStateHash: prior.successorStateHash,
        replayed: true,
        workItemId: recorded.originalWorkItemId as string,
        originalAttemptId: recorded.originalAttemptId as string,
        discoveryRevisionId: recorded.discoveryRevisionId as string,
      }
    }
    if (
      journey.hostingMode !== 'APP_SERVER_LOCAL_V1' ||
      journey.status !== 'ACTIVE' ||
      journey.stage !== 'DISCOVERY' ||
      journey.stateHash !== input.expectedStateHash
    )
      conflict('The active Discovery state changed. Reload before requesting a correction.')
    const revision = journey.activeDiscoveryRevisionId
      ? await tx.qualityJourneyDiscoveryRevision.findUnique({ where: { id: journey.activeDiscoveryRevisionId } })
      : null
    if (
      !revision ||
      revision.status !== 'COLLECTING' ||
      revision.cycleId !== journey.activeCycleId ||
      (role === 'SCOUT'
        ? revision.targetObservationHash ||
          revision.targetObservationJson ||
          revision.targetObservationIdempotencyKey ||
          revision.targetObservationSubmittedAt
        : revision.resourceResolutionHash ||
          revision.resourceResolutionJson ||
          revision.resourceResolutionIdempotencyKey ||
          revision.resourceResolutionSubmittedAt) ||
      revision.completionHash
    )
      conflict('Explorer correction requires an unchanged collecting revision with no accepted Resource output.')
    const item = await tx.qualityJourneyWorkItem.findUnique({
      where: { id: role === 'SCOUT' ? revision.scoutWorkItemId : revision.resourceWorkItemId },
    })
    const attempt = item
      ? await tx.qualityJourneyWorkAttempt.findUnique({
          where: { workItemId_attempt: { workItemId: item.id, attempt: item.currentAttempt } },
        })
      : null
    if (
      !item ||
      !attempt ||
      item.role !== role ||
      item.status !== 'IN_PROGRESS' ||
      attempt.status !== 'IN_PROGRESS' ||
      attempt.executionMode !== 'EXTERNAL_V1' ||
      attempt.externalPrincipalId !== session.ownerPrincipalId ||
      attempt.dispatchAdapterId !== `APP_SERVER_LOCAL_V1_DISCOVERY_${role}` ||
      !attempt.dispatchReservedAt ||
      !attempt.dispatchStartedAt ||
      !attempt.failureJson ||
      attempt.resultHash ||
      attempt.resultJson ||
      attempt.completedAt ||
      !attempt.authorizationId
    )
      conflict('Explorer correction has no exact failed post-sender assignment to reconcile.')
    const failure = JSON.parse(attempt.failureJson)
    const preModelExecutableRefusal = isPreModelExecutableRefusal(failure)
    const closedGrok =
      failure.state === 'UNKNOWN' &&
      failure.stage === 'NATIVE_SEND' &&
      failure.reason === 'NATIVE_SEND_DID_NOT_COMPLETE' &&
      failure.senderCleanupVerified === true &&
      !!failure.cleanupEvidence &&
      failure.cleanupEvidence === grokCleanupEvidence(attempt.managedDispatchIdentityJson) &&
      failure.canonicalSubmissionStarted === false &&
      JSON.parse(attempt.managedDispatchIdentityJson ?? '{}').provider === 'CURSOR'
    const legacyGrok = journey.managedWorkerProvider === 'CURSOR' && isSettledLegacyGrokFailure(attempt, failure)
    const postSenderStages = ['OUTPUT_VALIDATION', 'APP_INJECTION', 'CONTRACT_PREFLIGHT', 'CANONICAL_SUBMISSION']
    if (
      !preModelExecutableRefusal &&
      !closedGrok &&
      !legacyGrok &&
      (failure.state !== 'UNKNOWN' ||
        !postSenderStages.includes(failure.stage) ||
        failure.reason !== `${failure.stage}_DID_NOT_COMPLETE` ||
        failure.senderCleanupVerified === false)
    )
      conflict('The original native outcome is uncertain. Explorer correction is refused.')
    await assertCoordinatorAttemptSession({ ...binding, attemptId: attempt.id }, tx)
    const [acceptances, providerRuns] = await Promise.all([
      tx.qualityJourneyExternalSubmissionAcceptance.count({ where: { attemptId: attempt.id } }),
      tx.qualityJourneyProviderRun.count({ where: { attemptId: attempt.id } }),
    ])
    if (acceptances || providerRuns)
      conflict('Original acceptance or provider evidence requires reconciliation; no correction was issued.')
    const authorization = await tx.qualityJourneyWorkAuthorization.findUnique({
      where: { id: attempt.authorizationId },
    })
    if (!authorization || authorization.workItemId !== item.id || authorization.revokedAt || authorization.cancelledAt)
      conflict('The original Explorer authority changed.')
    let exhausted = false
    if (retry) {
      if (
        role !== 'RESOURCE_EXPLORER' ||
        retry.attemptId !== attempt.id ||
        !['CONTRACT_PREFLIGHT', 'OUTPUT_VALIDATION'].includes(failure.stage) ||
        failure.senderCleanupVerified !== true ||
        failure.canonicalSubmissionStarted !== false ||
        (retry.automatic && !failure.resourceFeedback)
      )
        conflict('Resource selection cannot be retried for this attempt.')
      exhausted =
        (await tx.qualityJourneyWorkAttempt.count({ where: { authorizationId: authorization.id } })) >=
        authorization.maxAttempts
      if (exhausted && retry.automatic)
        conflict('Resource selection still failed validation. Retry resource review in this Journey.')
    }
    // Revalidates approved Analysis, frozen registries, revision identity and role-specific input hash.
    await readInternalDiscoveryAssignment(journey, { ...item, role }, tx)
    await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
    return withJourneyBusinessWriteJoinInTransaction(tx, input, binding, async beforeWrite => {
      await beforeWrite(tx, input)
      const now = new Date()
      const originalFailureHash = hashCanonical(failure)
      const causalRecord = {
        schemaVersion: 'appraise.discovery-correction/v1',
        role,
        originalAttemptId: attempt.id,
        originalWorkItemId: item.id,
        originalFailure: failure,
        originalFailureHash,
        originalDispatchAdapterId: attempt.dispatchAdapterId,
        originalDispatchReservedAt: attempt.dispatchReservedAt!.toISOString(),
        originalDispatchStartedAt: attempt.dispatchStartedAt!.toISOString(),
        coordinatorSessionId: session.id,
        coordinatorGeneration: session.generation,
        discoveryRevisionId: revision.id,
        senderCleanupVerified: true,
        canonicalCommitObserved: false,
        ...(preModelExecutableRefusal
          ? { reconciliationBasis: 'PRE_MODEL_EXECUTABLE_REFUSAL', nativeSendStarted: false }
          : {}),
        ...(legacyGrok ? { reconciliationBasis: 'SETTLED_LEGACY_CURSOR_ACP' } : {}),
        evidence: legacyGrok
          ? 'The supervised Grok lookup settled without a deadline race or submission. Original diagnostic preserved.'
          : closedGrok
            ? 'The Grok ACP process closed before any submission. No accepted output or provider run exists.'
            : preModelExecutableRefusal
              ? 'Exact executable-verification refusal occurred before credential access, private-root creation or native spawn; same-transaction canonical receipt, role output and original result are absent.'
              : 'Awaited native sender returned after cleanup; settled failure recorded; same-transaction canonical receipt, Resource output and original result are absent.',
        requestedBy: retry?.automatic ? 'AUTOMATIC_VALIDATION' : 'LOCAL_UI',
      }
      const reconciled = await tx.qualityJourneyWorkAttempt.updateMany({
        where: {
          id: attempt.id,
          status: 'IN_PROGRESS',
          failureJson: attempt.failureJson,
          resultHash: null,
          resultJson: null,
          dispatchAdapterId: attempt.dispatchAdapterId,
          dispatchReservedAt: attempt.dispatchReservedAt,
          dispatchStartedAt: attempt.dispatchStartedAt,
        },
        data: { status: 'FAILED', completedAt: now, dispatchReservedAt: null, dispatchStartedAt: null },
      })
      if (reconciled.count !== 1) conflict('The original Explorer attempt changed during reconciliation.')
      if (retry) {
        if (exhausted) await renewRejectedResourceAuthorization(item, attempt.id, tx)
        await tx.qualityJourneyWorkItem.update({
          where: { id: item.id, version: item.version, currentAttempt: attempt.attempt },
          data: { status: 'ELIGIBLE', version: { increment: 1 } },
        })
        await releaseAppManagedWorkerAfterCleanup(input, attempt.id, tx)
        await assertManagedJourneyProviderQuiescent(input, tx)
      } else {
        await tx.qualityJourneyWorkItem.update({
          where: { id: item.id },
          data: { status: 'SUPERSEDED', version: { increment: 1 } },
        })
        await tx.qualityJourneyWorkAuthorization.update({
          where: { id: authorization.id },
          data: {
            revokedAt: now,
            revokedBy: 'RUNNER',
            revocationReason: preModelExecutableRefusal
              ? 'Pre-model executable refusal with no native send or canonical commit; distinct Discovery correction requested by local UI.'
              : 'Post-sender no-commit reconciliation; distinct Explorer correction requested by local UI.',
          },
        })
        await releaseAppManagedWorkerAfterCleanup(input, attempt.id, tx)
        await assertManagedJourneyProviderQuiescent(input, tx)
        await tx.qualityJourneyDiscoveryRevision.update({
          where: { id: revision.id },
          data: { status: 'INVALIDATED', invalidatedAt: now, rowVersion: { increment: 1 } },
        })
        const activeIds = JSON.parse(journey.activeWorkItemIdsJson) as string[]
        await setQualityJourneyActiveWorkItemsWithBusinessJoinInTransaction(
          journey.id,
          activeIds.filter(id => id !== item.id),
          tx,
          beforeWrite,
        )
      }
      const current = await tx.qualityJourney.findUniqueOrThrow({ where: { id: journey.id } })
      await tx.qualityJourneyEvent.create({
        data: {
          id: eventId,
          journeyId: journey.id,
          targetProjectId: journey.targetProjectId,
          sequence: (await tx.qualityJourneyEvent.count({ where: { journeyId: journey.id } })) + 1,
          eventType: retry ? 'RESOURCE_SELECTION_RETRY' : `${role}_RECONCILED_WITHOUT_COMMIT`,
          predecessorStateHash: journey.stateHash,
          successorStateHash: current.stateHash,
          payloadJson: canonicalContractJson(causalRecord),
        },
      })
      return {
        expectedStateHash: current.stateHash,
        replayed: false,
        workItemId: item.id,
        originalAttemptId: attempt.id,
        discoveryRevisionId: revision.id,
      }
    })
  })
}

/** Explicit second step: freeze current configured registries through the existing canonical retry owner. */
export async function createAppManagedDiscoveryCorrection(input: Input, client: PrismaClient = prisma) {
  const binding = await client.$transaction(async tx => {
    const journey = await tx.qualityJourney.findFirst({
      where: { id: input.journeyId, targetProjectId: input.targetProjectId },
    })
    if (!journey) throw new ServiceError('Quality Journey not found.', 'NOT_FOUND')
    const session = journey.currentCoordinatorSessionId
      ? await tx.qualityJourneyCoordinatorSession.findUnique({ where: { id: journey.currentCoordinatorSessionId } })
      : null
    if (
      !session ||
      session.generation === null ||
      session.ownerPrincipalId !== `appraise-local:${input.targetProjectId}` ||
      journey.hostingMode !== 'APP_SERVER_LOCAL_V1' ||
      journey.status !== 'ACTIVE' ||
      journey.stage !== 'DISCOVERY'
    )
      conflict('Discovery correction requires the current exact app-owned state.')
    const binding = {
      ...input,
      coordinatorSessionId: session.id,
      coordinatorGeneration: session.generation,
      coordinatorPrincipalId: session.ownerPrincipalId,
    }
    await assertCurrentCoordinatorSession(binding, tx)
    const events = await tx.qualityJourneyEvent.findMany({
      where: {
        journeyId: journey.id,
        targetProjectId: input.targetProjectId,
        eventType: { in: ['RESOURCE_EXPLORER_RECONCILED_WITHOUT_COMMIT', 'SCOUT_RECONCILED_WITHOUT_COMMIT'] },
        successorStateHash: input.expectedStateHash,
      },
    })
    const event = events.find(row => {
      const data = JSON.parse(row.payloadJson)
      return data.coordinatorSessionId === session.id && data.coordinatorGeneration === session.generation
    })
    if (!event) conflict('No exact current-owner Explorer reconciliation permits this retry.')
    const originalRevisionId = JSON.parse(event.payloadJson).discoveryRevisionId as string
    const revision = await tx.qualityJourneyDiscoveryRevision.findUnique({ where: { id: originalRevisionId } })
    const successor = await tx.qualityJourneyDiscoveryRevision.findFirst({
      where: { predecessorRevisionId: originalRevisionId },
    })
    const replay = successor?.retryIdempotencyKey === `${event.id}:retry`
    if (
      !revision ||
      (!replay &&
        (revision.status !== 'INVALIDATED' ||
          journey.activeDiscoveryRevisionId !== revision.id ||
          journey.stateHash !== input.expectedStateHash)) ||
      ((JSON.parse(event.payloadJson).role ?? 'RESOURCE_EXPLORER') === 'SCOUT'
        ? revision.targetObservationHash || revision.targetObservationJson
        : revision.resourceResolutionHash || revision.resourceResolutionJson)
    )
      conflict('Reconcile the original rejected Explorer attempt before creating fresh Discovery work.')
    const record = JSON.parse(event.payloadJson)
    const attempt = await tx.qualityJourneyWorkAttempt.findUnique({ where: { id: record.originalAttemptId } })
    if (
      !attempt ||
      attempt.status !== 'FAILED' ||
      attempt.failureJson !== canonicalContractJson(record.originalFailure) ||
      attempt.dispatchReservedAt ||
      attempt.dispatchStartedAt ||
      attempt.resultHash ||
      (await tx.qualityJourneyExternalSubmissionAcceptance.count({ where: { attemptId: attempt.id } }))
    )
      conflict('The original reconciliation evidence changed. No fresh work was created.')
    await assertManagedJourneyProviderQuiescent(input, tx)
    return {
      ...binding,
      expectedActiveDiscoveryRevisionId: revision.id,
      idempotencyKey: `${event.id}:retry`,
      reason: 'Explicit local correction after proven cleaned native sender and no original canonical Explorer commit.',
    }
  })
  return retryQualityJourneyDiscovery(
    {
      journeyId: binding.journeyId,
      targetProjectId: binding.targetProjectId,
      expectedActiveDiscoveryRevisionId: binding.expectedActiveDiscoveryRevisionId,
      idempotencyKey: binding.idempotencyKey,
      reason: binding.reason,
    },
    client,
    binding,
  )
}

export async function requestAppManagedExplorerCorrection(input: Input, client: PrismaClient = prisma) {
  return reconcileAppManagedDiscoveryRole(input, 'RESOURCE_EXPLORER', client)
}
export async function requestAppManagedScoutCorrection(input: Input, client: PrismaClient = prisma) {
  return reconcileAppManagedDiscoveryRole(input, 'SCOUT', client)
}

/** Only an explicit user retry may replace failed inspection work. Each step is replayable
 * against the original state so a lost response cannot select a later failure. */
export async function retryAppManagedInspection(
  input: Input,
  role: 'SCOUT' | 'RESOURCE_EXPLORER',
  client: PrismaClient = prisma,
) {
  const { expectedStateHash } = await reconcileAppManagedDiscoveryRole(input, role, client)
  if (!expectedStateHash) conflict('The failed inspection has no matching recovery state.')
  return createAppManagedDiscoveryCorrection({ ...input, expectedStateHash }, client)
}

export async function retryResourceSelection(
  input: Input,
  attemptId: string,
  automatic: boolean,
  client: PrismaClient = prisma,
) {
  const result = await reconcileAppManagedDiscoveryRole(input, 'RESOURCE_EXPLORER', client, { attemptId, automatic })
  return { replayed: result.replayed, discoveryRevision: { id: result.discoveryRevisionId } }
}
