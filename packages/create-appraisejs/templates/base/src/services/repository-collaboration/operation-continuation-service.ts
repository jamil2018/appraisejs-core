import type { CollaborationOperationState, CollaborationPermission, Prisma, PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { ServiceError } from '@/services/shared/errors'

import { updateCollaborationPolicyInTransaction } from './binding-service'
import { appendCollaborationJournalEntry } from './collaboration-journal-service'
import { recoverCollaborationGitOperation } from './git-operation-service'
import {
  continueAcceptedCollaborationOperation,
  normalizeCollaborationDigest,
  recoverCollaborationOperationFilesystem,
} from './operation-service'
import { recordPublicationMessage } from './publication-message-service'

type Transaction = Prisma.TransactionClient

const operationFields = {
  id: true,
  bindingId: true,
  state: true,
  version: true,
  policyVersion: true,
  preparedDigest: true,
  acceptedDigest: true,
  binding: {
    select: {
      policyVersion: true,
      policyGrants: { where: { revokedAt: null, enabled: true }, select: { permission: true, policyVersion: true } },
    },
  },
  steps: { orderBy: { ordinal: 'asc' }, select: { kind: true, state: true, requiredPermission: true } },
} satisfies Prisma.CollaborationOperationSelect

type AuthorizedOperation = Prisma.CollaborationOperationGetPayload<{ select: typeof operationFields }>

export function hasStarted(steps: Array<{ state: string }>) {
  return steps.some(step => step.state === 'COMPLETED' || step.state === 'RUNNING')
}

interface PermissionScope {
  state: CollaborationOperationState
  steps: Array<Pick<AuthorizedOperation['steps'][number], 'state' | 'requiredPermission'>>
}

/** What the operation still needs, in order. Recording a choice between two versions needs its own permission. */
function neededPermissions(operation: PermissionScope): Set<CollaborationPermission> {
  const steps = operation.steps.filter(step => step.state !== 'COMPLETED').map(step => step.requiredPermission)
  return new Set(operation.state === 'WAITING_FOR_DECISION' ? ['RESOLVE', ...steps] : steps)
}

/** The needed permissions that are off now. */
export function missingPermissions(
  operation: PermissionScope & { binding: AuthorizedOperation['binding'] },
): CollaborationPermission[] {
  const granted = new Set(
    operation.binding.policyGrants
      .filter(grant => grant.policyVersion === operation.binding.policyVersion)
      .map(grant => grant.permission),
  )
  return [...neededPermissions(operation)].filter(permission => !granted.has(permission))
}

export interface OperationRequest {
  operationId: string
  expectedVersion: number
  preparedDigest: string
}

export interface AuthorizeOperationInput extends OperationRequest {
  /** Exactly the permissions the engineer was shown and allowed. They stay on, as on the Repository page. */
  allow?: CollaborationPermission[]
  trustedPrincipalId: string
}

const authorizableStates: CollaborationOperationState[] = [
  'QUEUED',
  'WAITING_FOR_DECISION',
  'READY',
  'APPLYING',
  'CANCELLED',
]

function assertAuthorizable(operation: AuthorizedOperation, input: AuthorizeOperationInput) {
  if (
    operation.version !== input.expectedVersion ||
    operation.preparedDigest !== normalizeCollaborationDigest(input.preparedDigest)
  ) {
    throw new ServiceError('This operation changed since you opened it. Review it again.', 'CONFLICT', 409)
  }
  const started = hasStarted(operation.steps)
  const finishable = started && !operation.steps.some(step => step.state === 'BLOCKED')
  if (!authorizableStates.includes(operation.state) || (operation.state === 'CANCELLED' && !finishable)) {
    throw new ServiceError('This operation cannot continue. Prepare a new one.', 'CONFLICT', 409)
  }
  // Nothing has happened yet, so a review prepared under other permissions is simply prepared again.
  if (!started && operation.policyVersion !== operation.binding.policyVersion) {
    throw new ServiceError('Repository permissions changed after this was prepared. Prepare it again.', 'CONFLICT', 409)
  }
}

function assertOnlyNeededPermissions(operation: AuthorizedOperation, allow: CollaborationPermission[]) {
  const needed = neededPermissions(operation)
  if (allow.some(permission => !needed.has(permission))) {
    throw new ServiceError('This operation does not need that permission.', 'VALIDATION', 400)
  }
}

function resumedState(operation: AuthorizedOperation): CollaborationOperationState {
  if (operation.state !== 'CANCELLED') return operation.state
  return operation.steps.some(step => step.state === 'RUNNING') ? 'APPLYING' : 'READY'
}

async function authorizeInTransaction(transaction: Transaction, input: AuthorizeOperationInput) {
  const operation = await transaction.collaborationOperation.findUnique({
    where: { id: input.operationId },
    select: operationFields,
  })
  if (!operation) throw new ServiceError('Collaboration operation was not found.', 'NOT_FOUND', 404)
  assertAuthorizable(operation, input)
  assertOnlyNeededPermissions(operation, input.allow ?? [])
  const missing = missingPermissions(operation)
  const allowed = missing.filter(permission => input.allow?.includes(permission))
  const { policyVersion } = allowed.length
    ? await updateCollaborationPolicyInTransaction(
        {
          bindingId: operation.bindingId,
          changes: Object.fromEntries(allowed.map(permission => [permission, true])),
          trustedPrincipalId: input.trustedPrincipalId,
          provenance: 'local-ui',
        },
        transaction,
      )
    : operation.binding
  const state = resumedState(operation)
  if (policyVersion === operation.policyVersion && state === operation.state) return
  await transaction.collaborationOperation.update({
    where: { id: operation.id },
    data: {
      policyVersion,
      state,
      version: { increment: 1 },
      ...(operation.state === 'CANCELLED' ? { cancelledAt: null, blockerJson: null } : {}),
    },
  })
  await appendCollaborationJournalEntry(transaction, operation.id, 'OPERATION_REAUTHORIZED', {
    allowed,
    previousPolicyVersion: operation.policyVersion,
    policyVersion,
    previousState: operation.state,
    through: 'local-ui',
  })
}

/**
 * Turns on the named permissions and keeps the reviewed operation valid under the new policy version. Any other
 * change to a permission still invalidates an operation that has not started. One that has started already has a
 * commit or a merge in the checkout, so an explicit press in this workspace may finish exactly that work.
 * The contents stay pinned by the prepared digest, and every remaining step still checks its own permission.
 */
export async function authorizeCollaborationOperation(input: AuthorizeOperationInput, client: PrismaClient = prisma) {
  return client.$transaction(async transaction => {
    await authorizeInTransaction(transaction, input)
    return transaction.collaborationOperation.findUniqueOrThrow({ where: { id: input.operationId } })
  })
}

async function recoverInterruptedStep(operationId: string, client: PrismaClient) {
  const interrupted = await client.collaborationOperationStep.findFirst({
    where: { operationId, state: 'RUNNING' },
    select: { kind: true },
  })
  if (!interrupted) return
  if (interrupted.kind === 'INSTALL_SNAPSHOT') await recoverCollaborationOperationFilesystem(operationId, client)
  else await recoverCollaborationGitOperation(operationId, client)
}

/** One press to run an accepted plan to its end, from wherever it is: not started, half done, or interrupted. */
export async function finishCollaborationOperation(
  input: AuthorizeOperationInput & { commitMessage?: string },
  client: PrismaClient = prisma,
) {
  const { commitMessage } = input
  await client.$transaction(async transaction => {
    if (commitMessage !== undefined) await recordPublicationMessage(transaction, input.operationId, commitMessage)
    await authorizeInTransaction(transaction, input)
  })
  await recoverInterruptedStep(input.operationId, client)
  const operation = await client.collaborationOperation.findUniqueOrThrow({ where: { id: input.operationId } })
  if (operation.state === 'BLOCKED') {
    throw new ServiceError('This cannot continue as prepared. The next step is shown here.', 'CONFLICT', 409)
  }
  return continueAcceptedCollaborationOperation({ operationId: operation.id }, client)
}
