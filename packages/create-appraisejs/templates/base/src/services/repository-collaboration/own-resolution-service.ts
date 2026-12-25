import type { PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { recordKey, type CollaborationRecord } from '@/lib/repository-collaboration'
import { ServiceError } from '@/services/shared/errors'

import { requireCollaborationPermission } from './binding-service'
import { appendCollaborationJournalEntry } from './collaboration-journal-service'
import {
  decideDivergentCollaborationProposal,
  proposeDivergentCollaborationReconciliation,
} from './divergent-reconciliation-service'
import type { OperationRequest } from './operation-continuation-service'
import {
  assertReviewedRecordsAreCurrent,
  dependencyClosed,
  normalizeCollaborationDigest,
  parsePreparedOperation,
  requiredDecisionKeys,
  resolveForExecution,
} from './operation-service'

export interface OwnResolutionInput extends OperationRequest {
  decisions: Array<{ recordKey: string; decision: 'KEEP_LOCAL' | 'USE_INCOMING' }>
  trustedPrincipalId: string
}

/** Every record of both sides, with the engineer's choice where both sides changed the same one. */
function resolvedRecords(
  preparedJson: string | null,
  decisions: OwnResolutionInput['decisions'],
): CollaborationRecord[] {
  const prepared = parsePreparedOperation(preparedJson)
  const required = requiredDecisionKeys(prepared)
  const chosen = new Map(decisions.map(({ recordKey: key, decision }) => [key, { decision }]))
  if (
    chosen.size !== decisions.length ||
    chosen.size !== required.size ||
    [...chosen.keys()].some(k => !required.has(k))
  ) {
    throw new ServiceError('Choose a version for each change that both of you made.', 'VALIDATION', 400)
  }
  const resolved = new Map(resolveForExecution(prepared, chosen).map(record => [recordKey(record), record]))
  for (const record of prepared.local) {
    if (!resolved.has(recordKey(record))) resolved.set(recordKey(record), record)
  }
  // Keeping your deletion of a record a teammate changed retires it for both, where the review can show it.
  for (const record of prepared.incoming) {
    if (!resolved.has(recordKey(record))) resolved.set(recordKey(record), { ...record, archived: true })
  }
  return dependencyClosed([...resolved.values()])
}

async function readUnclaimedReconciliation(input: OwnResolutionInput, client: PrismaClient) {
  const operation = await client.collaborationOperation.findUnique({
    where: { id: input.operationId },
    include: { steps: { select: { requiredPermission: true } } },
  })
  if (
    operation?.intent !== 'RECONCILE' ||
    operation.version !== input.expectedVersion ||
    operation.preparedDigest !== normalizeCollaborationDigest(input.preparedDigest)
  ) {
    throw new ServiceError('This operation changed since you opened it. Review it again.', 'CONFLICT', 409)
  }
  return operation
}

/** Takes the reconciliation out of the agent queue, so an agent and the engineer cannot both resolve it. */
async function takeFromQueue(
  operation: Awaited<ReturnType<typeof readUnclaimedReconciliation>>,
  input: OwnResolutionInput,
  client: PrismaClient,
) {
  await client.$transaction(async transaction => {
    for (const permission of new Set(operation.steps.map(step => step.requiredPermission))) {
      await requireCollaborationPermission(transaction, operation.bindingId, permission, operation.policyVersion)
    }
    await assertReviewedRecordsAreCurrent(transaction, operation)
    const taken = await transaction.collaborationOperation.updateMany({
      where: {
        id: operation.id,
        version: operation.version,
        cancelledAt: null,
        acceptedDigest: null,
        state: { in: ['QUEUED', 'READY'] },
      },
      data: { state: 'READY', queueKey: null, nextAttemptAt: null },
    })
    if (taken.count !== 1) {
      throw new ServiceError(
        'An agent is already working on this. Wait for its proposal, or cancel it.',
        'CONFLICT',
        409,
      )
    }
    await appendCollaborationJournalEntry(transaction, operation.id, 'RESOLVED_BY_CHOICE', {
      decisions: input.decisions,
      through: 'local-ui',
    })
  })
}

/** A resolution that failed its checks leaves the reconciliation open for other choices or an agent. */
async function returnToQueue(operationId: string, client: PrismaClient) {
  await client.collaborationOperation.updateMany({
    where: { id: operationId, state: 'READY', acceptedDigest: null },
    data: { state: 'QUEUED', nextAttemptAt: new Date() },
  })
}

/**
 * Builds the resolution from the engineer's own choices and sends it through the same validation, exact digest
 * and acceptance as an agent's proposal. It records no agent, because none was involved.
 */
export async function resolveDivergenceWithOwnChoices(input: OwnResolutionInput, client: PrismaClient = prisma) {
  const operation = await readUnclaimedReconciliation(input, client)
  const records = resolvedRecords(operation.preparedJson, input.decisions)
  await takeFromQueue(operation, input, client)
  const { review, operationVersion } = await proposeDivergentCollaborationReconciliation(
    { ...input, records },
    client,
  ).catch(async error => {
    await returnToQueue(operation.id, client)
    throw error
  })
  return decideDivergentCollaborationProposal(
    {
      operationId: operation.id,
      expectedVersion: operationVersion,
      preparedDigest: input.preparedDigest,
      reviewDigest: review.reviewDigest,
      decision: 'ACCEPT',
      trustedPrincipalId: input.trustedPrincipalId,
      provenance: 'local-ui',
    },
    client,
  )
}
