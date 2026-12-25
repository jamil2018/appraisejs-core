import { createHash, randomUUID } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { canonicalContractJson } from '@/lib/catalog-contracts'

const hash = (value: unknown) => `sha256:${createHash('sha256').update(canonicalContractJson(value)).digest('hex')}`

/**
 * Stores the provider rows an earlier release could have left behind. Nothing in the app creates these rows any more,
 * but recovery, transfer and wake discovery must keep treating them as unresolved work.
 */
export async function seedHistoricalProviderRun(
  client: PrismaClient,
  attemptId: string,
  state: 'PREPARED' | 'CLAIMED' | 'ARMED' = 'PREPARED',
) {
  return client.$transaction(async tx => {
    const attempt = await tx.qualityJourneyWorkAttempt.findUniqueOrThrow({
      where: { id: attemptId },
      include: { workItem: { include: { journey: true } }, sessionBinding: true, authorization: true },
    })
    const { workItem, sessionBinding, authorization } = attempt
    const { journey } = workItem
    const now = new Date()
    const after = (seconds: number) => new Date(now.getTime() + seconds * 1000)
    const armed = state === 'ARMED'
    const sendBoundaryId = armed ? `qjps_${randomUUID()}` : null
    const run = await tx.qualityJourneyProviderRun.create({
      data: {
        id: `qjpr_${randomUUID()}`,
        attemptId,
        journeyId: journey.id,
        targetProjectId: journey.targetProjectId,
        workItemId: workItem.id,
        role: workItem.role,
        sessionId: sessionBinding!.sessionId!,
        coordinatorGeneration: sessionBinding!.coordinatorGeneration!,
        principalId: attempt.externalPrincipalId!,
        assignmentId: attempt.assignmentId!,
        assignmentGeneration: attempt.assignmentGeneration,
        assignmentHash: attempt.assignmentHash!,
        authorizationId: authorization!.id,
        authorizationHash: authorization!.authorizationHash,
        admissionId: attempt.externalAdmissionId!,
        admissionHash: attempt.externalAdmissionHash!,
        leaseId: attempt.leaseId,
        inputHash: workItem.inputHash,
        scopeHash: hash(workItem.authorizationScopeJson),
        revisionHash: hash({
          revisions: journey.activeRevisionIdsJson,
          cycleId: journey.activeCycleId,
          roleContractDigest: workItem.roleContractDigest,
        }),
        providerNamespace: 'historical:provider',
        configurationDigest: hash('configuration'),
        prepareKey: `${attemptId}:prepare`,
        prepareRequestHash: hash('request'),
        policyJson: '{}',
        turnsReserved: armed ? 1 : 0,
        status: armed ? 'UNKNOWN' : 'PREPARED',
        earliestIntentAt: now,
        unresolvedRetentionAt: after(604_800),
      },
    })
    const intent = await tx.qualityJourneyProviderDispatchIntent.create({
      data: {
        id: `qjpdi_${randomUUID()}`,
        providerRunId: run.id,
        turnOrdinal: 1,
        operationKey: run.prepareKey,
        requestHash: run.prepareRequestHash,
        envelopeDigest: hash('envelope'),
        providerNamespace: run.providerNamespace,
        ...(state === 'PREPARED'
          ? {}
          : { status: 'CLAIMED', claimOwner: 'owner', claimEpoch: 1, claimExpiresAt: after(120) }),
        ...(armed
          ? {
              status: 'UNKNOWN',
              sendBoundaryId,
              armedAt: now,
              acknowledgementDueAt: after(60),
              turnDueAt: after(900),
            }
          : {}),
      },
    })
    const slot = armed
      ? { providerRunId: run.id, intentId: intent.id, sendBoundaryId, reservedAt: now, version: 1 }
      : {}
    await tx.qualityJourneyProviderSlot.upsert({ where: { id: 'HUB' }, create: { id: 'HUB', ...slot }, update: slot })
    return { run, intent }
  })
}
