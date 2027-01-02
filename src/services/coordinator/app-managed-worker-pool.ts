import { investigationLimits } from './investigation-tools'
import { logManagedJourney } from './app-managed-journey-log'
import { reserveAgentTurn } from '@/services/provider-connection/agent-control-bus'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Prisma, type PrismaClient } from '@prisma/client'
import { ServiceError } from '@/services/shared/errors'
import { grokJourneyDeadlineMs, type ReportManagedProviderProgress } from '@/lib/quality-journey/managed-progress'
import { recordAppManagedWorkerProgress } from './app-managed-worker-progress'
import { appendJourneyAgentMessage } from '@/services/conversation/journey-conversation-thread-storage'
import {
  armedInvestigation,
  assertManagedJourneyProviderQuiescent,
  hasUnreconciledProviderEffects,
  readHistoricalProviderHubConflict,
} from './quality-journey-provider-recovery'

type Scope = { journeyId: string; targetProjectId: string }
type Start = Scope & {
  investigationId?: string
  role?: string
  expectedStateHash: string
  reconcilingRejectedAttemptId?: string
}
type PoolState = 'READY' | 'CAPACITY' | 'ACTIVE' | 'RECONCILIATION'
export const appManagedWorkerCapacity = 3
const setupLeaseMs = 300_000
const clearSlot = { reservationId: null, journeyId: null, targetProjectId: null, attemptId: null, setupExpiresAt: null }
const transientWriteFailures = new Set(['P1008', 'P2028', 'P2034'])

// Keep competing requests in this process out of SQLite's synchronous writer wait
// while the current interactive transaction still needs the engine to finish.
let workerPoolWrite = Promise.resolve()
function serializeWorkerPoolWrite<T>(write: () => Promise<T>): Promise<T> {
  const result = workerPoolWrite.then(write)
  workerPoolWrite = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

function conflict(message: string): never {
  throw new ServiceError(message, 'CONFLICT')
}

export class AppManagedWorkerCapacityError extends ServiceError {
  constructor() {
    super('All managed Journey workers are busy or awaiting cleanup.', 'CONFLICT')
  }
}

export async function readAppManagedWorkerAvailability(
  scope: Scope & Pick<Start, 'reconcilingRejectedAttemptId'>,
  tx: Prisma.TransactionClient,
  now = new Date(),
): Promise<PoolState> {
  const slots = await tx.qualityJourneyManagedWorkerSlot.findMany({ orderBy: { id: 'asc' } })
  const active = slots.filter(slot => slot.attemptId || (slot.setupExpiresAt && slot.setupExpiresAt > now))
  if (active.some(slot => slot.journeyId === scope.journeyId && slot.targetProjectId === scope.targetProjectId))
    return 'ACTIVE'
  if (
    (await readHistoricalProviderHubConflict(tx, scope, scope.reconcilingRejectedAttemptId)) ||
    (await hasUnreconciledProviderEffects(scope, tx))
  )
    return 'RECONCILIATION'
  if (active.length >= slots.length) return 'CAPACITY'
  return 'READY'
}

export type AppManagedWorkerReservation = {
  assertSetup: (tx: Prisma.TransactionClient) => Promise<void>
  arm: (tx: Prisma.TransactionClient, attemptId: string) => Promise<void>
  run: <T>(
    operation: (signal: AbortSignal, reportProgress: ReportManagedProviderProgress) => Promise<T>,
    cleanupVerified: () => boolean,
  ) => Promise<T>
}

// The send has settled. Recheck the original dispatch through the provider's
// one-minute cleanup window. Losing custody or exhausting retries retains the slot.
async function reconcileInvestigation(verified: () => boolean, release: () => Promise<boolean>) {
  for (let poll = 0; poll < 65; poll++) {
    await delay(1000, undefined, { ref: false })
    if (!verified()) continue
    return release()
  }
  return false
}

/** Reserve capacity before any work claim. A setup lease alone never authorizes a native send. */
export async function withAppManagedWorker<T>(
  scope: Start,
  client: PrismaClient,
  operation: (reservation: AppManagedWorkerReservation) => Promise<T>,
): Promise<T> {
  const started = Date.now()
  const investigationId = scope.role === 'INVESTIGATOR' ? scope.investigationId : undefined
  const reservationId = investigationId ? `investigation:${investigationId}:${randomUUID()}` : randomUUID()
  const provider = await serializeWorkerPoolWrite(() =>
    client.$transaction(async tx => {
      // SQLite serializes writers. Take the write lock before reading or allocating any slot.
      await tx.qualityJourneyManagedWorkerSlot.updateMany({ where: { id: 1 }, data: { id: 1 } })
      const journey = await tx.qualityJourney.findFirst({
        where: { id: scope.journeyId, targetProjectId: scope.targetProjectId },
        select: { status: true, hostingMode: true, stateHash: true, managedWorkerProvider: true },
      })
      if (!journey) throw new ServiceError('Quality Journey was not found in the active project.', 'NOT_FOUND')
      if (journey.stateHash !== scope.expectedStateHash) conflict('The Journey changed. Reload before dispatch.')
      if (journey.status !== 'ACTIVE' || journey.hostingMode !== 'APP_SERVER_LOCAL_V1')
        conflict('Managed dispatch requires the exact active app-owned Journey.')
      const now = new Date()
      const availability = await readAppManagedWorkerAvailability(scope, tx, now)
      if (availability === 'ACTIVE') conflict('This Journey already has a managed worker or requires reconciliation.')
      if (availability === 'RECONCILIATION')
        conflict('This Journey has a provider dispatch that requires reconciliation.')
      if (availability === 'CAPACITY') throw new AppManagedWorkerCapacityError()
      await tx.qualityJourneyManagedWorkerSlot.updateMany({
        where: { attemptId: null, setupExpiresAt: { lte: now, not: armedInvestigation } },
        data: clearSlot,
      })
      const slot = await tx.qualityJourneyManagedWorkerSlot.findFirst({
        where: { reservationId: null },
        orderBy: { id: 'asc' },
        select: { id: true },
      })
      if (!slot) conflict('No managed Journey worker is available.')
      const allocated = await tx.qualityJourneyManagedWorkerSlot.updateMany({
        where: { id: slot.id, reservationId: null },
        data: {
          reservationId,
          journeyId: scope.journeyId,
          targetProjectId: scope.targetProjectId,
          setupExpiresAt: new Date(
            now.getTime() + (scope.role === 'INVESTIGATOR' ? investigationLimits.leaseMs : setupLeaseMs),
          ),
        },
      })
      if (allocated.count !== 1) throw new AppManagedWorkerCapacityError()
      return journey.managedWorkerProvider ?? 'CODEX'
    }),
  )

  logManagedJourney('worker.reserved', { ...scope, provider, elapsedMs: Date.now() - started })
  let canRelease = true
  let armedAttemptId: string | undefined
  const release = async (lateInvestigation = false) => {
    for (let retry = 0; ; retry++) {
      try {
        const released = await serializeWorkerPoolWrite(() =>
          client.qualityJourneyManagedWorkerSlot.updateMany({
            where: {
              reservationId,
              journeyId: scope.journeyId,
              targetProjectId: scope.targetProjectId,
              ...(lateInvestigation ? { attemptId: null, setupExpiresAt: armedInvestigation } : {}),
            },
            data: clearSlot,
          }),
        )
        return released.count === 1
      } catch (error) {
        if (
          retry === 2 ||
          !(error instanceof Prisma.PrismaClientKnownRequestError) ||
          !transientWriteFailures.has(error.code)
        )
          throw error
        await delay(100 * (retry + 1), undefined, { ref: false })
      }
    }
  }
  let admission: ReturnType<typeof reserveAgentTurn> | undefined
  let dispatched = false
  const setup = () => ({
    reservationId,
    journeyId: scope.journeyId,
    targetProjectId: scope.targetProjectId,
    attemptId: null,
    setupExpiresAt: { gt: new Date() },
  })
  try {
    return await operation({
      async assertSetup(tx) {
        if (!(await tx.qualityJourneyManagedWorkerSlot.count({ where: setup() })))
          conflict('The managed worker setup reservation is no longer current.')
      },
      async arm(tx, attemptId) {
        await assertManagedJourneyProviderQuiescent(scope, tx)
        if (investigationId && investigationId !== attemptId) conflict('The investigation reservation changed.')
        const updated = await tx.qualityJourneyManagedWorkerSlot.updateMany({
          where: setup(),
          // The slot FK is for QualityJourneyWorkAttempt only. An investigation
          // owns its namespaced reservation until explicit provider cleanup.
          data: investigationId ? { setupExpiresAt: armedInvestigation } : { attemptId, setupExpiresAt: null },
        })
        if (updated.count !== 1) conflict('The managed worker setup reservation is no longer current.')
        admission = reserveAgentTurn({
          kind: 'journey',
          project: scope.targetProjectId,
          conversation: scope.journeyId,
          generation: attemptId,
        })
        armedAttemptId = attemptId
      },
      async run(send, cleanupVerified) {
        if (!armedAttemptId || !admission || dispatched)
          conflict('Managed dispatch requires an unused armed Journey attempt.')
        const permit = admission
        dispatched = true
        const attemptScope = { ...scope, attemptId: armedAttemptId }
        const dispatchDeadlineMs =
          scope.role === 'INVESTIGATOR'
            ? investigationLimits.leaseMs - 30_000
            : provider === 'CURSOR'
              ? grokJourneyDeadlineMs(scope.role) + 30_000
              : 210_000
        const sentAt = Date.now()
        let lastStage = 'NATIVE_SEND'
        const dispatchContext = () => ({ ...attemptScope, provider, stage: lastStage, elapsedMs: Date.now() - sentAt })
        logManagedJourney('dispatch.started', dispatchContext())
        recordAppManagedWorkerProgress(attemptScope, 'DISPATCHING')
        canRelease = false
        const controller = new AbortController()
        let deadline: ReturnType<typeof setTimeout> | undefined
        let timedOut = false
        let pendingMessages = Promise.resolve()
        const recordCleanup = (verified: boolean) => {
          if (!verified) return
          if (timedOut)
            void release()
              .then(() => logManagedJourney('dispatch.cleanup', dispatchContext()))
              .catch(error => logManagedJourney('worker.failed', { ...dispatchContext(), error }))
          else canRelease = true
        }
        const native = (async () => {
          try {
            const outcome = await permit.dispatch(controller.signal, async signal => {
              const response = await send(signal, kind => {
                if (signal.aborted) return
                if (typeof kind === 'string' && kind !== lastStage) {
                  lastStage = kind
                  logManagedJourney('dispatch.progress', dispatchContext())
                }
                const message = recordAppManagedWorkerProgress(attemptScope, kind)
                if (message) {
                  pendingMessages = pendingMessages
                    .then(() => appendJourneyAgentMessage(attemptScope, message, client))
                    .catch(() => console.error('Could not save scoped Journey agent commentary.'))
                }
              })
              if (investigationId && !cleanupVerified()) conflict('Investigation cleanup remains unknown.')
              recordCleanup(true)
              return response
            })
            if (!controller.signal.aborted) recordAppManagedWorkerProgress(attemptScope, 'CHECKING_RESPONSE')
            return outcome
          } catch (error) {
            const verified = cleanupVerified()
            if (investigationId && !verified) {
              void reconcileInvestigation(cleanupVerified, () => release(true))
                .then(released => {
                  if (released) logManagedJourney('dispatch.cleanup', dispatchContext())
                })
                .catch(error => logManagedJourney('worker.failed', { ...dispatchContext(), error }))
            } else recordCleanup(verified)
            throw error
          }
        })()
        const pending = setTimeout(() => logManagedJourney('dispatch.pending', dispatchContext()), 30_000).unref()
        try {
          const result = await Promise.race([
            native,
            new Promise<never>((_, reject) => {
              deadline = setTimeout(() => {
                timedOut = true
                logManagedJourney('dispatch.timeout', dispatchContext())
                reject(
                  new ServiceError(
                    'The agent didn’t finish within the time limit. The outcome is unknown.',
                    'CONFLICT',
                  ),
                )
                controller.abort()
              }, dispatchDeadlineMs).unref()
            }),
          ])
          logManagedJourney('dispatch.returned', dispatchContext())
          return result
        } catch (error) {
          if (!timedOut) logManagedJourney('dispatch.failed', { ...dispatchContext(), error })
          throw error
        } finally {
          clearTimeout(pending)
          clearTimeout(deadline)
          if (!timedOut) await pendingMessages
        }
      },
    })
  } finally {
    admission?.release()
    // An ambiguous send keeps only its own slot. Exact recovery may release it later.
    if (canRelease) await release()
    logManagedJourney(canRelease ? 'worker.released' : 'worker.retained', {
      ...scope,
      attemptId: armedAttemptId,
      elapsedMs: Date.now() - started,
    })
  }
}

/** Call inside the transaction that proves original cleanup. Never release by age or by Journey ID alone. */
export async function releaseAppManagedWorkerAfterCleanup(
  scope: Scope,
  attemptId: string,
  tx: Prisma.TransactionClient,
) {
  await tx.qualityJourneyManagedWorkerSlot.updateMany({
    where: { journeyId: scope.journeyId, targetProjectId: scope.targetProjectId, attemptId },
    data: clearSlot,
  })
}

/** Release only the exact slot of an already fenced, terminal interrupted attempt. */
export async function releaseAppManagedWorkerAfterFencedInterruption(
  scope: Scope,
  attemptId: string,
  tx: Prisma.TransactionClient,
) {
  const attempt = await tx.qualityJourneyWorkAttempt.findUnique({
    where: { id: attemptId },
    select: { status: true, dispatchReservedAt: true, dispatchStartedAt: true },
  })
  if (attempt?.status !== 'FAILED' || attempt.dispatchReservedAt || attempt.dispatchStartedAt)
    conflict('The interrupted attempt was not fenced before its worker was released.')
  const released = await tx.qualityJourneyManagedWorkerSlot.updateMany({
    where: { journeyId: scope.journeyId, targetProjectId: scope.targetProjectId, attemptId },
    data: clearSlot,
  })
  if (released.count !== 1) conflict('The interrupted attempt no longer owns its worker slot.')
}
