import {
  isManagedPreparationBindingRejection,
  isVerifiedExploreEvidenceRejection,
} from './managed-automator-preparation-rejection'
import { createHash } from 'node:crypto'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { validateWorkerSpawnReceipt } from '@/lib/quality-journey/agent-factory'
import type { Prisma } from '@prisma/client'
import { ServiceError } from '@/services/shared/errors'

type Scope = { journeyId: string; targetProjectId: string }
type RunScope = Scope & { workItemId?: string; attemptId?: string }
const runScope = (scope: RunScope) => ({
  journeyId: scope.journeyId,
  targetProjectId: scope.targetProjectId,
  ...(scope.workItemId ? { workItemId: scope.workItemId } : {}),
  ...(scope.attemptId ? { attemptId: scope.attemptId } : {}),
})

// SQLite requires a non-null setup timestamp when there is no WorkAttempt FK.
// This value marks custody, not a renewable or expiring setup lease.
export const armedInvestigation = new Date('9999-12-31T00:00:00Z')

/** Physical uncertainty survives logical cancellation, expiry and accepted output. */
export async function hasUnreconciledProviderEffects(scope: RunScope, tx: Prisma.TransactionClient) {
  const [intents, slots, managedSlots] = await Promise.all([
    tx.qualityJourneyProviderDispatchIntent.count({
      where: {
        run: runScope(scope),
        armedAt: { not: null },
        OR: [{ reconciledAt: null }, { run: { status: 'CONFLICT' } }],
      },
    }),
    tx.qualityJourneyProviderSlot.count({ where: { run: runScope(scope) } }),
    tx.qualityJourneyManagedWorkerSlot.count({
      where: {
        journeyId: scope.journeyId,
        targetProjectId: scope.targetProjectId,
        OR: [
          {
            attemptId: scope.attemptId ?? { not: null },
            ...(scope.workItemId ? { attempt: { workItemId: scope.workItemId } } : {}),
          },
          // Investigation attempts are independent of the work-item hierarchy.
          ...(!scope.workItemId && !scope.attemptId
            ? [{ attemptId: null, reservationId: { startsWith: 'investigation:' }, setupExpiresAt: armedInvestigation }]
            : []),
        ],
      },
    }),
  ])
  return intents > 0 || slots > 0 || managedSlots > 0
}

export async function assertProviderEffectsQuiescent(scope: Scope, tx: Prisma.TransactionClient) {
  // A live setup can still arm. Fence it during ownership changes, but never
  // count it as a physical send in the worker's own pre-arm check.
  // Analysis may activate its initial owner inside an ordinary setup lease.
  const investigation = await tx.qualityJourneyManagedWorkerSlot.count({
    where: {
      ...scopeFields(scope),
      reservationId: { startsWith: 'investigation:' },
      setupExpiresAt: { gt: new Date() },
    },
  })
  const pending = await tx.qualityJourneyProviderDispatchIntent.count({
    where: { run: runScope(scope), reconciledAt: null, invalidatedAt: null },
  })
  if (investigation || pending || (await hasUnreconciledProviderEffects(scope, tx)))
    throw new ServiceError(
      'Provider intent or physical effects require reconciliation before transfer or resume.',
      'CONFLICT',
    )
}

/** Invalidate only provably unsent work; an armed marker is never cleared. */
export async function invalidateUnsentProviderIntents(scope: RunScope, tx: Prisma.TransactionClient) {
  const now = new Date()
  await tx.qualityJourneyProviderDispatchIntent.updateMany({
    where: { run: runScope(scope), armedAt: null, invalidatedAt: null, reconciledAt: null },
    data: { status: 'INVALIDATED', invalidatedAt: now },
  })
  await tx.qualityJourneyProviderRun.updateMany({
    where: { ...runScope(scope), intents: { every: { armedAt: null, invalidatedAt: { not: null } } } },
    data: { status: 'INVALIDATED' },
  })
}

export async function assertProviderReplacementSafe(scope: RunScope, tx: Prisma.TransactionClient) {
  if (await hasUnreconciledProviderEffects(scope, tx))
    throw new ServiceError(
      'A prior provider run may still have effects; replacement requires reconciliation.',
      'CONFLICT',
    )
}

const hash = (value: unknown) => `sha256:${createHash('sha256').update(canonicalContractJson(value)).digest('hex')}`
function conflict(message: string): never {
  throw new ServiceError(message, 'CONFLICT')
}

type HistoricalDispatch = Prisma.QualityJourneyWorkAttemptGetPayload<{
  select: {
    id: true
    workItemId: true
    assignmentId: true
    status: true
    spawnRequestJson: true
    spawnRequestHash: true
    spawnReceiptJson: true
    spawnReceiptHash: true
  }
}>

type HistoricalPreparation = HistoricalDispatch &
  Prisma.QualityJourneyWorkAttemptGetPayload<{
    select: {
      managedWorkerPoolDispatch: true
      dispatchAdapterId: true
      resultJson: true
      resultHash: true
      dispatchKey: true
      failureJson: true
    }
  }>

function isRecoverablePreparationRejection(attempt: HistoricalPreparation) {
  if (
    !attempt.managedWorkerPoolDispatch ||
    attempt.status !== 'IN_PROGRESS' ||
    attempt.dispatchAdapterId !== 'APP_SERVER_LOCAL_V1_PREPARATION_AUTOMATOR' ||
    !attempt.failureJson
  )
    return false
  if (
    [
      attempt.resultJson,
      attempt.resultHash,
      attempt.dispatchKey,
      attempt.spawnRequestJson,
      attempt.spawnReceiptJson,
    ].some(Boolean)
  )
    return false
  const failure = JSON.parse(attempt.failureJson)
  return isManagedPreparationBindingRejection(failure) || isVerifiedExploreEvidenceRejection(failure)
}

function readHistoricalDispatchEvidence(attempt: HistoricalDispatch) {
  if (!attempt.spawnRequestJson || !attempt.spawnRequestHash || !attempt.spawnReceiptJson || !attempt.spawnReceiptHash)
    return null
  const request = JSON.parse(attempt.spawnRequestJson) as Record<string, unknown>
  const receipt = JSON.parse(attempt.spawnReceiptJson) as Record<string, unknown>
  if (hash(request) !== attempt.spawnRequestHash || hash(receipt) !== attempt.spawnReceiptHash) return null
  return { request, receipt }
}

export function isProvenHistoricalNonstart(attempt: HistoricalDispatch) {
  if (attempt.status !== 'REFUSED') return false
  try {
    const evidence = readHistoricalDispatchEvidence(attempt)
    if (!evidence) return false
    const request = evidence.request
    if (
      request.attemptId !== attempt.id ||
      request.workItemId !== attempt.workItemId ||
      request.assignmentId !== attempt.assignmentId
    )
      return false
    return validateWorkerSpawnReceipt(evidence.receipt, request).outcome === 'REFUSED'
  } catch {
    return false
  }
}

export async function readHistoricalProviderHubConflict(
  tx: Prisma.TransactionClient,
  scope?: Scope,
  reconcilingRejectedAttemptId?: string,
) {
  const conflictingRun = await tx.qualityJourneyProviderRun.findFirst({
    where: { status: 'CONFLICT', ...scopeFields(scope) },
    select: { id: true },
  })
  if (conflictingRun) return 'CONFLICTING_PROVIDER_EVIDENCE'
  const historical = await tx.qualityJourneyWorkAttempt.findMany({
    where: {
      ...(scope ? { workItem: scopeFields(scope) } : { managedWorkerPoolDispatch: false }),
      providerRun: null,
      OR: [
        { dispatchReservedAt: { not: null } },
        { dispatchStartedAt: { not: null } },
        { status: 'DISPATCH_UNRESOLVED' },
      ],
    },
    select: {
      id: true,
      workItemId: true,
      assignmentId: true,
      status: true,
      failureJson: true,
      managedWorkerPoolDispatch: true,
      dispatchAdapterId: true,
      resultJson: true,
      resultHash: true,
      dispatchKey: true,
      spawnRequestJson: true,
      spawnRequestHash: true,
      spawnReceiptJson: true,
      spawnReceiptHash: true,
    },
  })
  const conflicts = historical.some(attempt => {
    if (isProvenHistoricalNonstart(attempt)) return false
    return !(scope && attempt.id === reconcilingRejectedAttemptId && isRecoverablePreparationRejection(attempt))
  })
  return conflicts ? 'HISTORICAL_PROVIDER_DISPATCH' : null
}

function scopeFields(scope?: Scope) {
  return scope ? { journeyId: scope.journeyId, targetProjectId: scope.targetProjectId } : {}
}

export async function assertManagedJourneyProviderQuiescent(scope: Scope, tx: Prisma.TransactionClient) {
  if ((await readHistoricalProviderHubConflict(tx, scope)) || (await hasUnreconciledProviderEffects(scope, tx)))
    conflict('This Journey has a provider dispatch that requires reconciliation.')
}

export async function assertNoManagedWorkerReservation(scope: Scope, tx: Prisma.TransactionClient) {
  if (
    await tx.qualityJourneyManagedWorkerSlot.count({
      where: {
        ...scopeFields(scope),
        OR: [{ attemptId: { not: null } }, { setupExpiresAt: { gt: new Date() } }],
      },
    })
  )
    conflict('This Journey already has a managed worker or requires reconciliation.')
  if (await readHistoricalProviderHubConflict(tx, scope))
    conflict('This Journey has a provider dispatch that requires reconciliation.')
}

export async function assertHistoricalHubQuiescent(tx: Prisma.TransactionClient) {
  const reason = await readHistoricalProviderHubConflict(tx)
  if (reason === 'CONFLICTING_PROVIDER_EVIDENCE')
    conflict('Conflicting provider evidence requires reconciliation before hub reuse.')
  if (reason === 'HISTORICAL_PROVIDER_DISPATCH')
    conflict('Historical provider dispatch requires reconciliation before hub reuse.')
}
