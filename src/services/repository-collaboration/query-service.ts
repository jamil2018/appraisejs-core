import type { CollaborationOperationState, Prisma, PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { collaborationHash } from '@/lib/repository-collaboration/canonical'
import { missingManifestGuidance } from '@/lib/repository-collaboration/reader'
import { ServiceError } from '@/services/shared/errors'

import { runCollaborationSchedulerTick } from './queue-service'
import { collaborationPublicDigest } from './operation-service'

function parseJson(value: string | null): unknown {
  if (!value) return null
  try {
    return JSON.parse(value) as unknown
  } catch {
    return null
  }
}

function preparedSummary(preparedJson: string | null) {
  if (!preparedJson) return { changeCount: 0, decisionCount: 0, reviewItems: [] }
  let prepared: Array<{ recordKey?: string; disposition?: string; requiresDecision?: boolean }>
  try {
    const value = JSON.parse(preparedJson) as unknown
    prepared =
      value && typeof value === 'object' && 'prepared' in value && Array.isArray(value.prepared)
        ? value.prepared.filter(item => item && typeof item === 'object')
        : []
  } catch {
    prepared = []
  }
  return {
    changeCount: prepared.length,
    decisionCount: prepared.filter(record => record.requiresDecision).length,
    reviewItems: prepared
      .filter(record => record.requiresDecision && record.recordKey)
      .map(record => ({ recordKey: record.recordKey!, disposition: record.disposition ?? 'CONFLICT' })),
  }
}

export async function getCollaborationStatus(
  targetProjectId: string,
  client: PrismaClient = prisma,
  options: { now?: Date; observeRemote?: (bindingId: string) => Promise<void> } = {},
) {
  const now = options.now ?? new Date()
  await runCollaborationSchedulerTick({ now, observeRemote: options.observeRemote }, client)
  const binding = await client.collaborationBinding.findUnique({
    where: { targetProjectId },
    include: {
      policyGrants: { where: { revokedAt: null }, orderBy: { permission: 'asc' } },
      operations: {
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: {
          decisions: { select: { recordKey: true, kind: true, createdAt: true } },
          artifacts: {
            where: { kind: 'DIVERGENT_PROPOSAL_REVIEW' },
            orderBy: { revision: 'desc' },
            take: 1,
            select: { payloadJson: true },
          },
        },
      },
      notifications: { where: { readAt: null }, orderBy: { createdAt: 'desc' }, take: 20 },
      workers: {
        where: { connectionState: 'CONNECTED', expiresAt: { gt: now } },
        orderBy: { lastHeartbeatAt: 'desc' },
        select: { workerIdentity: true, capabilitiesJson: true, lastHeartbeatAt: true, expiresAt: true },
      },
    },
  })
  if (!binding) return null
  return {
    id: binding.id,
    portableProjectId: binding.portableProjectId,
    remoteName: binding.remoteName,
    trackedBranch: binding.trackedBranch,
    enabled: binding.enabled,
    policyVersion: binding.policyVersion,
    connectionState: binding.connectionState,
    connection: {
      mode: binding.workers.length ? 'CONNECTED_WORKER' : 'INTERACTIVE_HANDOFF',
      workerAvailable: binding.workers.length > 0,
      nativeWakeSupported: false,
      observedCapabilities: (() => {
        try {
          const parsed = JSON.parse(binding.observedCapabilitiesJson) as unknown
          return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
        } catch {
          return []
        }
      })(),
      workers: binding.workers.map(worker => ({
        identity: worker.workerIdentity,
        capabilities: (() => {
          const parsed = parseJson(worker.capabilitiesJson)
          return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : []
        })(),
        lastHeartbeatAt: worker.lastHeartbeatAt,
        expiresAt: worker.expiresAt,
      })),
    },
    lastObservedAt: binding.lastObservedAt,
    lastRemoteCheckAt: binding.lastRemoteCheckAt,
    remoteAuthRepairRequired: binding.remoteAuthRepairRequired,
    remoteCheckError: binding.remoteCheckError,
    grants: binding.policyGrants.map(grant => ({ permission: grant.permission, enabled: grant.enabled })),
    operations: binding.operations.map(operation => ({
      id: operation.id,
      intent: operation.intent,
      trigger: operation.trigger,
      state: operation.state,
      version: operation.version,
      idempotencyKey: operation.idempotencyKey,
      sourceRevision: operation.sourceRevision,
      targetRevision: operation.targetRevision,
      preparedDigest: collaborationPublicDigest(operation.preparedDigest),
      acceptedDigest: collaborationPublicDigest(operation.acceptedDigest),
      blocker: parseJson(operation.blockerJson),
      receiptHash: operation.receiptHash,
      createdAt: operation.createdAt,
      updatedAt: operation.updatedAt,
      completedAt: operation.completedAt,
      decisions: operation.decisions,
      divergentReviewDigest: (() => {
        try {
          const review = JSON.parse(operation.artifacts[0]?.payloadJson ?? '{}') as {
            review?: { reviewDigest?: unknown }
          }
          return typeof review.review?.reviewDigest === 'string' ? `sha256:${review.review.reviewDigest}` : null
        } catch {
          return null
        }
      })(),
      ...preparedSummary(operation.preparedJson),
    })),
    notifications: binding.notifications.map(notification => ({
      id: notification.id,
      operationId: notification.operationId,
      kind: notification.kind,
      message: notification.message,
      actionable: notification.actionable,
      createdAt: notification.createdAt,
    })),
  }
}

export async function requireCollaborationOperationForProject(
  operationId: string,
  targetProjectId: string,
  client: PrismaClient = prisma,
) {
  const operation = await client.collaborationOperation.findFirst({
    where: { id: operationId, binding: { targetProjectId } },
    include: {
      decisions: true,
      journalEntries: { orderBy: { sequence: 'asc' } },
      steps: { orderBy: { ordinal: 'asc' } },
    },
  })
  if (!operation) throw new ServiceError('Collaboration operation was not found.', 'NOT_FOUND', 404)
  return operation
}

export async function readCollaborationBinding(targetProjectId: string, client: PrismaClient = prisma) {
  const binding = await client.collaborationBinding.findUnique({
    where: { targetProjectId },
    select: {
      repositoryRoot: true,
      remoteName: true,
      trackedBranch: true,
      observedCapabilitiesJson: true,
      remoteAuthRepairRequired: true,
      policyGrants: {
        where: { revokedAt: null },
        orderBy: { permission: 'asc' },
        select: { permission: true, enabled: true },
      },
      workers: {
        where: { connectionState: 'CONNECTED', expiresAt: { gt: new Date() } },
        select: { id: true },
        take: 1,
      },
    },
  })
  if (!binding) return null
  const capabilities = parseJson(binding.observedCapabilitiesJson)
  return {
    repositoryRoot: binding.repositoryRoot,
    remoteName: binding.remoteName,
    trackedBranch: binding.trackedBranch,
    remoteAuthRepairRequired: binding.remoteAuthRepairRequired,
    grants: binding.policyGrants,
    connection: {
      mode: binding.workers.length ? 'CONNECTED_WORKER' : 'INTERACTIVE_HANDOFF',
      workerAvailable: binding.workers.length > 0,
      nativeWakeSupported: false,
      observedCapabilities: Array.isArray(capabilities)
        ? capabilities.filter((item): item is string => typeof item === 'string')
        : [],
    },
  }
}

const operationReviewFields = {
  blockerJson: true,
  id: true,
  intent: true,
  state: true,
  version: true,
  preparedDigest: true,
  acceptedDigest: true,
  preparedJson: true,
  artifacts: {
    where: { kind: 'DIVERGENT_PROPOSAL_REVIEW' },
    orderBy: { revision: 'desc' },
    take: 1,
    select: { payloadJson: true, payloadHash: true },
  },
} satisfies Prisma.CollaborationOperationSelect

function verifiedHex(value: unknown) {
  return typeof value === 'string' && /^[a-f0-9]{40,64}$/.test(value) ? value : null
}

type OperationReviewRow = Prisma.CollaborationOperationGetPayload<{ select: typeof operationReviewFields }>

function readProposal(artifact: OperationReviewRow['artifacts'][number] | undefined) {
  if (!artifact) return null
  const payload = parseJson(artifact.payloadJson) as {
    review?: {
      reviewDigest?: unknown
      proposedSnapshotHash?: unknown
      preparation?: { sourceRevision?: unknown; targetRevision?: unknown }
    }
  } | null
  if (!payload?.review || artifact.payloadHash !== collaborationHash(payload)) return null
  return summarizeProposal(payload.review)
}

function summarizeProposal(review: {
  reviewDigest?: unknown
  proposedSnapshotHash?: unknown
  preparation?: { sourceRevision?: unknown; targetRevision?: unknown }
}) {
  const digest = verifiedHex(review.reviewDigest)
  if (digest?.length !== 64) return null
  return {
    digest: 'sha256:' + digest,
    snapshot: verifiedHex(review.proposedSnapshotHash),
    source: verifiedHex(review.preparation?.sourceRevision),
    target: verifiedHex(review.preparation?.targetRevision),
  }
}

function boundedString(value: unknown, max: number) {
  return typeof value === 'string' && value.length <= max
}

function reviewItemsForUi(summary: ReturnType<typeof preparedSummary>) {
  if (summary.reviewItems.length !== summary.decisionCount) return []
  return summary.reviewItems.every(item => boundedString(item.recordKey, 512) && boundedString(item.disposition, 128))
    ? summary.reviewItems
    : []
}

// Never expose raw Git diagnostics, checkout paths or other blocker details.
function receiveGuidance(row: OperationReviewRow) {
  if (row.intent !== 'RECEIVE' || row.state !== 'BLOCKED') return null
  const blocker = parseJson(row.blockerJson) as { kind?: unknown; message?: unknown } | null
  return blocker?.kind === 'RECEIVE_POST_FETCH_VALIDATION_FAILED' && blocker.message === missingManifestGuidance
    ? missingManifestGuidance
    : null
}

function operationReview(row: OperationReviewRow) {
  const summary = preparedSummary(row.preparedJson)
  return {
    id: row.id,
    intent: row.intent,
    state: row.state,
    version: row.version,
    preparedDigest: collaborationPublicDigest(row.preparedDigest),
    acceptedDigest: collaborationPublicDigest(row.acceptedDigest),
    guidance: receiveGuidance(row),
    proposal: readProposal(row.artifacts[0]),
    ...summary,
    reviewItems: reviewItemsForUi(summary),
  }
}

export type CollaborationOperationReview = ReturnType<typeof operationReview>

// Exact links are independent of the recent history limit. This read cannot enqueue,
// poll, check a remote, or return raw operation artifacts and diagnostics.
export async function readCollaborationOperation(
  targetProjectId: string,
  operationId: string,
  client: PrismaClient = prisma,
) {
  if (!/^[A-Za-z0-9._:-]{1,200}$/.test(operationId)) return null
  const row = await client.collaborationOperation.findFirst({
    where: { id: operationId, binding: { targetProjectId } },
    select: operationReviewFields,
  })
  return row ? operationReview(row) : null
}

const activeOperationStates = [
  'QUEUED',
  'PREPARING',
  'WAITING_FOR_AGENT',
  'WAITING_FOR_DECISION',
  'READY',
  'APPLYING',
  'BLOCKED',
] satisfies CollaborationOperationState[]

export async function readCollaborationChanges(targetProjectId: string, client: PrismaClient = prisma) {
  const binding = await client.collaborationBinding.findUnique({
    where: { targetProjectId },
    select: { id: true, remoteAuthRepairRequired: true },
  })
  if (!binding) return null
  const where = { bindingId: binding.id, binding: { targetProjectId } }
  const orderBy = [
    { createdAt: 'desc' },
    { id: 'desc' },
  ] satisfies Prisma.CollaborationOperationOrderByWithRelationInput[]
  const [active, history] = await Promise.all([
    client.collaborationOperation.findFirst({
      where: { ...where, state: { in: activeOperationStates } },
      orderBy,
      select: operationReviewFields,
    }),
    client.collaborationOperation.findMany({
      where,
      orderBy,
      take: 50,
      select: { id: true, intent: true, state: true, updatedAt: true },
    }),
  ])
  return { active: active ? operationReview(active) : null, history, needsRepair: binding.remoteAuthRepairRequired }
}
