import type { Prisma, PrismaClient, QualityJourney, QualityJourneyRole } from '@prisma/client'
import { z } from 'zod'
import prisma from '@/config/db-config'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { ServiceError } from '@/services/shared/errors'
import { releaseAppManagedWorkerAfterCleanup } from './app-managed-worker-pool'
import {
  assertJourneyBusinessGroupSupportsNoInvalidationInTransaction,
  withJourneyBusinessWriteJoinInTransaction,
} from './quality-journey-business-write-join'
import {
  assertCoordinatorAttemptSession,
  assertCoordinatorRecoverySession,
  readScopedQualityJourney,
} from './quality-journey-coordinator-session'
import { endedRequestRetryEventType } from './ended-request-lease'
import { assertManagedJourneyProviderQuiescent } from './quality-journey-provider-recovery'

type Scope = { journeyId: string; targetProjectId: string }
type Db = PrismaClient | Prisma.TransactionClient
const leaseMs = 900_000

const endedRequest = z.object({
  state: z.literal('UNKNOWN'),
  stage: z.literal('NATIVE_SEND'),
  reason: z.literal('NATIVE_SEND_DID_NOT_COMPLETE'),
  requestEnded: z.literal(true),
  canonicalSubmissionStarted: z.literal(false).optional(),
  candidate: z.undefined().optional(),
})

function conflict(message: string): never {
  throw new ServiceError(message, 'CONFLICT')
}

/** Saved with a failed send only when OpenAI confirmed that the request is over, or it was never sent. */
export function endedRequestMarker(stage: string, sender: { requestEnded?: () => boolean } | null | undefined) {
  return stage === 'NATIVE_SEND' && sender?.requestEnded?.() ? { requestEnded: true as const } : {}
}

/** Identifies the exact failure that a retry replaces. Undefined when the outcome is still uncertain. */
export function endedRequestHash(failureJson: string | null) {
  const failure = failureJson ? JSON.parse(failureJson) : null
  return endedRequest.safeParse(failure).success ? hashCanonical(failure) : undefined
}

async function currentAttempts(
  journey: Pick<QualityJourney, 'id' | 'targetProjectId' | 'activeCycleId' | 'activeWorkItemIdsJson'>,
  tx: Db,
) {
  const attempts = await tx.qualityJourneyWorkAttempt.findMany({
    where: {
      status: 'IN_PROGRESS',
      executionMode: 'EXTERNAL_V1',
      resultJson: null,
      resultHash: null,
      providerRun: null,
      externalSubmissionAcceptances: { none: {} },
      workItemId: { in: JSON.parse(journey.activeWorkItemIdsJson) as string[] },
      workItem: {
        journeyId: journey.id,
        targetProjectId: journey.targetProjectId,
        cycleId: journey.activeCycleId,
        status: 'IN_PROGRESS',
      },
    },
    include: { workItem: { select: { role: true, currentAttempt: true } } },
  })
  return attempts.filter(attempt => attempt.attempt === attempt.workItem.currentAttempt)
}

type RetryInput = Scope & { expectedStateHash: string; attemptId: string; failureHash: string }
type CurrentAttempt = Awaited<ReturnType<typeof currentAttempts>>[number]

async function readRetryJourney(input: RetryInput, tx: Prisma.TransactionClient) {
  const journey = await readScopedQualityJourney(input, tx)
  if (
    journey.hostingMode !== 'APP_SERVER_LOCAL_V1' ||
    journey.managedWorkerProvider !== 'CHATGPT' ||
    journey.status !== 'ACTIVE' ||
    journey.stateHash !== input.expectedStateHash ||
    JSON.parse(journey.blockerIdsJson).length
  )
    conflict('The Journey changed. Reload before trying again.')
  return journey
}

async function readRetryOwner(input: RetryInput, journey: QualityJourney, tx: Prisma.TransactionClient) {
  const session = await tx.qualityJourneyCoordinatorSession.findUnique({
    where: { id: journey.currentCoordinatorSessionId ?? '' },
  })
  if (!session?.generation || session.ownerPrincipalId !== `appraise-local:${input.targetProjectId}`)
    conflict('Trying again requires the current local coordinator.')
  return {
    journeyId: input.journeyId,
    targetProjectId: input.targetProjectId,
    coordinatorSessionId: session.id,
    coordinatorGeneration: session.generation,
    coordinatorPrincipalId: session.ownerPrincipalId,
  }
}

async function readEndedAttempt(input: RetryInput, journey: QualityJourney, tx: Prisma.TransactionClient) {
  const attempt = (await currentAttempts(journey, tx)).find(row => row.id === input.attemptId)
  if (
    !attempt?.dispatchStartedAt ||
    !attempt.managedWorkerPoolDispatch ||
    endedRequestHash(attempt.failureJson) !== input.failureHash
  )
    conflict('This request changed or its outcome is unknown. Reload to check its current status.')
  return { ...attempt, dispatchStartedAt: attempt.dispatchStartedAt }
}

async function undoDispatch(attempt: CurrentAttempt, tx: Prisma.TransactionClient) {
  const undone = await tx.qualityJourneyWorkAttempt.updateMany({
    where: { id: attempt.id, status: 'IN_PROGRESS', failureJson: attempt.failureJson },
    data: {
      dispatchAdapterId: null,
      dispatchReservedAt: null,
      dispatchStartedAt: null,
      managedDispatchIdentityJson: null,
      managedWorkerPoolDispatch: false,
      failureJson: null,
      leaseExpiresAt: new Date(Date.now() + leaseMs),
    },
  })
  if (undone.count !== 1) conflict('The request changed while Appraise prepared the retry.')
}

async function recordRetry(
  journey: QualityJourney,
  attempt: Awaited<ReturnType<typeof readEndedAttempt>>,
  failureHash: string,
  tx: Prisma.TransactionClient,
) {
  const dispatchStartedAt = attempt.dispatchStartedAt.toISOString()
  await tx.qualityJourneyEvent.create({
    data: {
      // The same refusal can happen again, so the send time is part of the identity.
      id: `qje_ended_request_${hashCanonical({ attemptId: attempt.id, dispatchStartedAt }).slice(7, 31)}`,
      journeyId: journey.id,
      targetProjectId: journey.targetProjectId,
      sequence: (await tx.qualityJourneyEvent.count({ where: { journeyId: journey.id } })) + 1,
      eventType: endedRequestRetryEventType,
      predecessorStateHash: journey.stateHash,
      successorStateHash: journey.stateHash,
      payloadJson: canonicalContractJson({
        schemaVersion: 'appraise.ended-request-retry/v1',
        role: attempt.workItem.role,
        attemptId: attempt.id,
        workItemId: attempt.workItemId,
        dispatchAdapterId: attempt.dispatchAdapterId,
        dispatchStartedAt,
        failure: JSON.parse(attempt.failureJson!),
        failureHash,
      }),
    },
  })
}

/**
 * Undo a dispatch that produced nothing, so the same assignment can be sent again. Nothing was submitted, so
 * the assignment keeps its attempt budget, inputs and submission key. The original failure stays in the event.
 */
export async function retryEndedRequest(input: RetryInput, client: PrismaClient = prisma) {
  return client.$transaction(async tx => {
    const journey = await readRetryJourney(input, tx)
    const owner = await readRetryOwner(input, journey, tx)
    const attempt = await readEndedAttempt(input, journey, tx)
    await withJourneyBusinessWriteJoinInTransaction(tx, input, owner, async beforeWrite => {
      await assertCoordinatorRecoverySession(owner, owner, tx)
      await assertCoordinatorAttemptSession({ ...owner, attemptId: attempt.id }, tx)
      await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
      await beforeWrite(tx, input)
      await undoDispatch(attempt, tx)
      await releaseAppManagedWorkerAfterCleanup(input, attempt.id, tx)
      await assertManagedJourneyProviderQuiescent(input, tx)
      await recordRetry(journey, attempt, input.failureHash, tx)
    })
    return { attemptId: attempt.id, expectedStateHash: journey.stateHash }
  })
}

/** An undone request that is waiting to be sent again. It stays available until a worker is free. */
export async function readRequestedRetry(
  journey: Pick<
    QualityJourney,
    'id' | 'targetProjectId' | 'activeCycleId' | 'activeWorkItemIdsJson' | 'managedWorkerProvider'
  >,
  tx: Db,
): Promise<{ attemptId: string; role: QualityJourneyRole } | null> {
  if (journey.managedWorkerProvider !== 'CHATGPT') return null
  const waiting = (await currentAttempts(journey, tx)).filter(
    attempt => !attempt.dispatchAdapterId && !attempt.dispatchStartedAt && !attempt.dispatchReservedAt,
  )
  if (!waiting.length) return null
  const events = await tx.qualityJourneyEvent.findMany({
    where: { journeyId: journey.id, targetProjectId: journey.targetProjectId, eventType: endedRequestRetryEventType },
    select: { payloadJson: true },
  })
  const requested = new Set(events.map(event => JSON.parse(event.payloadJson).attemptId))
  const attempt = waiting.find(row => requested.has(row.id))
  return attempt ? { attemptId: attempt.id, role: attempt.workItem.role as QualityJourneyRole } : null
}

/** A retry can wait for a free worker for longer than its lease. */
export async function renewRequestedRetryLease(attemptId: string, client: PrismaClient) {
  await client.qualityJourneyWorkAttempt.updateMany({
    where: { id: attemptId, status: 'IN_PROGRESS', dispatchAdapterId: null, dispatchStartedAt: null },
    data: { leaseExpiresAt: new Date(Date.now() + leaseMs) },
  })
}
