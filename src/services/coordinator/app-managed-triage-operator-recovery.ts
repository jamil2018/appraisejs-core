import type { Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { ServiceError } from '@/services/shared/errors'
import {
  assertCoordinatorAttemptSession,
  assertCoordinatorRecoverySession,
  assertCurrentCoordinatorSession,
  readScopedQualityJourney,
  type CoordinatorSessionBinding,
} from './quality-journey-coordinator-session'
import {
  assertJourneyBusinessGroupSupportsNoInvalidationInTransaction,
  withJourneyBusinessWriteJoinInTransaction,
} from './quality-journey-business-write-join'
import { readInternalTriagerAssignment } from './quality-journey-triage-service'

export const triageOperatorRecoveryEventType = 'TRIAGER_OPERATOR_RECOVERY_REQUESTED'
const marker = 'APP_SERVER_LOCAL_V1_TRIAGE'
const failureSchema = z
  .object({
    state: z.literal('UNKNOWN'),
    stage: z.literal('OUTPUT_VALIDATION'),
    reason: z.literal('OUTPUT_VALIDATION_DID_NOT_COMPLETE'),
    senderCleanupVerified: z.literal(true),
    recoveryEligible: z.literal(false),
    detail: z.literal('Model output did not satisfy the exact report content contract.'),
    rejection: z.object({ kind: z.literal('UNCLASSIFIED') }).strict(),
    candidate: z.never().optional(),
    candidateHash: z.never().optional(),
    submissionIdempotencyKey: z.never().optional(),
    canonicalRecoveryUsed: z.never().optional(),
  })
  .strict()
type Scope = { journeyId: string; targetProjectId: string }
type Recovery = { attemptId: string; failureHash: string; availableAt?: string }

function conflict(message: string): never {
  throw new ServiceError(message, 'CONFLICT')
}

async function originalRecovery(input: Scope, db: PrismaClient | Prisma.TransactionClient) {
  const journey = await readScopedQualityJourney(input, db)
  if (journey.hostingMode !== 'APP_SERVER_LOCAL_V1' || journey.status !== 'ACTIVE' || journey.stage !== 'TRIAGE')
    return null
  const items = await db.qualityJourneyWorkItem.findMany({
    where: {
      id: { in: JSON.parse(journey.activeWorkItemIdsJson) as string[] },
      journeyId: input.journeyId,
      targetProjectId: input.targetProjectId,
      cycleId: journey.activeCycleId,
      role: 'TRIAGER',
    },
  })
  if (items.length !== 1) return null
  const item = items[0]!
  const attempt = await db.qualityJourneyWorkAttempt.findFirst({
    where: { workItemId: item.id, attempt: item.currentAttempt, dispatchAdapterId: marker },
  })
  if (
    !attempt?.failureJson ||
    !attempt.managedDispatchIdentityJson ||
    !attempt.dispatchStartedAt ||
    !attempt.dispatchReservedAt ||
    !attempt.managedWorkerPoolDispatch ||
    attempt.executionMode !== 'EXTERNAL_V1' ||
    attempt.externalPrincipalId !== `appraise-local:${input.targetProjectId}` ||
    attempt.externalPrincipalAssurance !== 'PROJECT_CREDENTIAL_ONLY' ||
    attempt.status !== 'IN_PROGRESS' ||
    item.status !== 'IN_PROGRESS'
  )
    return null
  let failure: z.infer<typeof failureSchema>
  try {
    if (JSON.parse(attempt.managedDispatchIdentityJson).provider !== 'CLAUDE_CODE') return null
    const parsed = failureSchema.safeParse(JSON.parse(attempt.failureJson))
    if (!parsed.success) return null
    failure = parsed.data
  } catch {
    return null
  }
  if (await db.qualityJourneyExternalSubmissionAcceptance.count({ where: { attemptId: attempt.id } })) return null
  if (await db.qualityJourneyTriageReport.count({ where: { assignment: { workItemId: item.id } } })) return null
  if (await db.qualityJourneyManagedWorkerSlot.count({ where: { attemptId: attempt.id } })) return null
  const authorization = await db.qualityJourneyWorkAuthorization.findFirst({
    where: {
      id: attempt.authorizationId ?? '',
      workItemId: item.id,
      revokedAt: null,
      cancelledAt: null,
      successorAuthorization: { is: null },
    },
  })
  if (
    !authorization ||
    (await db.qualityJourneyWorkAttempt.count({ where: { authorizationId: authorization.id } })) >=
      authorization.maxAttempts
  )
    return null
  const frozen = await readInternalTriagerAssignment(journey, item, db as Prisma.TransactionClient)
  return {
    journey,
    item,
    attempt,
    failure,
    inputHash: frozen.inputHash,
    recovery: {
      attemptId: attempt.id,
      failureHash: hashCanonical(failure),
      ...(attempt.leaseExpiresAt > new Date() ? { availableAt: attempt.leaseExpiresAt.toISOString() } : {}),
    } satisfies Recovery,
  }
}

/** Read-only availability. A live lease may be previewed but never fenced. */
export async function getClaudeTriageOperatorRecovery(
  input: Scope,
  db: PrismaClient | Prisma.TransactionClient,
): Promise<Recovery | null> {
  const original = await originalRecovery(input, db)
  if (original) return original.recovery
  const pending = await pendingRecovery(input, db)
  return pending?.recovery ?? null
}

async function pendingRecovery(input: Scope, db: PrismaClient | Prisma.TransactionClient) {
  const journey = await readScopedQualityJourney(input, db)
  if (journey.hostingMode !== 'APP_SERVER_LOCAL_V1' || journey.status !== 'ACTIVE' || journey.stage !== 'TRIAGE')
    return null
  const events = await db.qualityJourneyEvent.findMany({
    where: {
      journeyId: input.journeyId,
      targetProjectId: input.targetProjectId,
      eventType: triageOperatorRecoveryEventType,
    },
    orderBy: { sequence: 'desc' },
    take: 4,
  })
  for (const event of events) {
    let payload: {
      schemaVersion: string
      cycleId: string
      workItemId: string
      predecessorAttemptId: string
      failureHash: string
      findingsHash: string
      inputHash: string
      coordinatorSessionId: string
      coordinatorGeneration: number
      successorAttempt: number
      authorized: boolean
      nativeSend: boolean
    }
    try {
      payload = JSON.parse(event.payloadJson)
    } catch {
      continue
    }
    if (
      payload.schemaVersion !== 'appraise.triage-operator-recovery/v1' ||
      payload.cycleId !== journey.activeCycleId ||
      payload.authorized !== true ||
      payload.nativeSend !== false ||
      payload.coordinatorSessionId !== journey.currentCoordinatorSessionId ||
      !JSON.parse(journey.activeWorkItemIdsJson).includes(payload.workItemId)
    )
      continue
    const session = await db.qualityJourneyCoordinatorSession.findUnique({
      where: { id: payload.coordinatorSessionId },
    })
    if (
      !session ||
      session.generation !== payload.coordinatorGeneration ||
      session.ownerPrincipalId !== `appraise-local:${input.targetProjectId}`
    )
      continue
    const prior = await db.qualityJourneyWorkAttempt.findFirst({
      where: { id: payload.predecessorAttemptId, workItemId: payload.workItemId },
      include: { workItem: true },
    })
    if (
      !prior?.failureJson ||
      prior.status !== 'CANCELLED' ||
      prior.workItem.role !== 'TRIAGER' ||
      prior.workItem.journeyId !== input.journeyId ||
      prior.workItem.targetProjectId !== input.targetProjectId ||
      prior.workItem.cycleId !== journey.activeCycleId ||
      prior.workItem.currentAttempt < prior.attempt ||
      prior.workItem.currentAttempt > payload.successorAttempt ||
      prior.attempt + 1 !== payload.successorAttempt ||
      !failureSchema.safeParse(JSON.parse(prior.failureJson)).success ||
      hashCanonical(JSON.parse(prior.failureJson)) !== payload.failureHash
    )
      continue
    const frozen = await readInternalTriagerAssignment(journey, prior.workItem, db as Prisma.TransactionClient)
    if (frozen.inputHash !== payload.inputHash) continue
    const successor = await db.qualityJourneyWorkAttempt.findFirst({
      where: {
        workItemId: prior.workItemId,
        attempt: payload.successorAttempt,
      },
    })
    if (
      successor &&
      (successor.replacesAttemptId !== prior.id ||
        successor.dispatchStartedAt ||
        successor.dispatchAdapterId ||
        successor.status === 'COMPLETED')
    )
      continue
    if (!successor && prior.workItem.status !== 'REPLACEMENT_REQUESTED') continue
    return {
      event,
      payload,
      prior,
      successor,
      recovery: { attemptId: prior.id, failureHash: payload.failureHash } satisfies Recovery,
    }
  }
  return null
}

/** Explicit human authorization logically fences the expired attempt without clearing its evidence. */
export async function authorizeClaudeTriageOperatorRecovery(
  input: Scope & { expectedStateHash: string; recovery: Recovery; findingsHash: string; inputHash: string },
  owner: CoordinatorSessionBinding,
  client: PrismaClient,
) {
  const pending = await pendingRecovery(input, client)
  if (
    pending &&
    pending.recovery.attemptId === input.recovery.attemptId &&
    pending.recovery.failureHash === input.recovery.failureHash &&
    pending.payload.findingsHash === input.findingsHash &&
    pending.payload.inputHash === input.inputHash &&
    pending.event.predecessorStateHash === input.expectedStateHash
  )
    return pending.event.id
  return client.$transaction(tx =>
    withJourneyBusinessWriteJoinInTransaction(tx, owner, input, async beforeWrite => {
      await assertCoordinatorRecoverySession(owner, input, tx)
      const original = await originalRecovery(input, tx)
      if (
        !original ||
        original.recovery.attemptId !== input.recovery.attemptId ||
        original.recovery.failureHash !== input.recovery.failureHash ||
        original.journey.stateHash !== input.expectedStateHash ||
        original.recovery.availableAt ||
        original.inputHash !== input.inputHash
      )
        conflict('The original Claude Triage failure or lease changed. Reload before recovery.')
      await assertCoordinatorAttemptSession({ ...owner, attemptId: original.attempt.id }, tx)
      await assertCurrentCoordinatorSession(owner, tx)
      await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
      await beforeWrite(tx, input)
      const now = new Date()
      const changed = await tx.qualityJourneyWorkAttempt.updateMany({
        where: {
          id: original.attempt.id,
          status: 'IN_PROGRESS',
          failureJson: original.attempt.failureJson,
          leaseExpiresAt: { lte: now },
        },
        data: {
          status: 'CANCELLED',
          cancelledAt: now,
          cancelledBy: owner.coordinatorPrincipalId,
          cancellationReason: 'Human-authorized canonical-only Triager replacement; native outcome remains UNKNOWN.',
          completedAt: now,
        },
      })
      if (changed.count !== 1) conflict('The original Triager changed concurrently.')
      const itemChanged = await tx.qualityJourneyWorkItem.updateMany({
        where: {
          id: original.item.id,
          status: 'IN_PROGRESS',
          currentAttempt: original.attempt.attempt,
          version: original.item.version,
        },
        data: { status: 'REPLACEMENT_REQUESTED', version: { increment: 1 } },
      })
      if (itemChanged.count !== 1) conflict('The original Triager assignment changed concurrently.')
      const eventId = `qje_operator_triage_${hashCanonical([original.attempt.id, input.recovery.failureHash]).slice(7, 31)}`
      await tx.qualityJourneyEvent.create({
        data: {
          id: eventId,
          journeyId: input.journeyId,
          targetProjectId: input.targetProjectId,
          sequence: (await tx.qualityJourneyEvent.count({ where: { journeyId: input.journeyId } })) + 1,
          eventType: triageOperatorRecoveryEventType,
          predecessorStateHash: original.journey.stateHash,
          successorStateHash: original.journey.stateHash,
          payloadJson: canonicalContractJson({
            schemaVersion: 'appraise.triage-operator-recovery/v1',
            cycleId: original.journey.activeCycleId,
            workItemId: original.item.id,
            predecessorAttemptId: original.attempt.id,
            successorAttempt: original.attempt.attempt + 1,
            failureHash: input.recovery.failureHash,
            findingsHash: input.findingsHash,
            inputHash: input.inputHash,
            coordinatorSessionId: owner.coordinatorSessionId,
            coordinatorGeneration: owner.coordinatorGeneration,
            authorized: true,
            nativeSend: false,
            senderCleanupVerified: true,
          }),
        },
      })
      return eventId
    }),
  )
}

export async function assertClaudeTriageOperatorRecoveryEvent(
  input: Scope & { eventId: string; recovery: Recovery; findingsHash: string; inputHash: string },
  db: PrismaClient | Prisma.TransactionClient,
) {
  const pending = await pendingRecovery(input, db)
  if (
    !pending ||
    pending.event.id !== input.eventId ||
    pending.recovery.attemptId !== input.recovery.attemptId ||
    pending.recovery.failureHash !== input.recovery.failureHash ||
    pending.payload.findingsHash !== input.findingsHash ||
    pending.payload.inputHash !== input.inputHash
  )
    conflict('Operator Triage recovery authority changed.')
  return pending
}
