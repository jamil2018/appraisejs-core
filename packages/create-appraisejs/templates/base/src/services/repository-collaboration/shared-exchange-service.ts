import type { CollaborationBinding, CollaborationOperation, Prisma, PrismaClient } from '@prisma/client'
import { z } from 'zod'

import {
  canonicalJson,
  collaborationHash,
  collaborationRecordSchema,
  readCommittedManifest,
  readRemoteRef,
  recordKey,
  sharedRecordLabel,
  sharedRecordName,
  type CollaborationManifest,
  type CollaborationRecord,
} from '@/lib/repository-collaboration'
import { ServiceError } from '@/services/shared/errors'

import { contactRemote } from './interrupted-step'
import { entityKindByRecordKind } from './materialization-helpers'

type Transaction = Prisma.TransactionClient

const preparedExchangeSchema = z.object({
  incoming: z.array(collaborationRecordSchema),
  local: z.array(collaborationRecordSchema),
  baselines: z.array(collaborationRecordSchema),
})

/**
 * A binding gets its own project identity when it connects. Until it has exchanged anything, the
 * identity already committed on the tracked branch is the one both engineers must use.
 */
export async function adoptSharedProjectIdentity(
  binding: Pick<CollaborationBinding, 'id' | 'portableProjectId'>,
  records: CollaborationRecord[],
  client: PrismaClient,
): Promise<string> {
  const shared = records[0]?.portableProjectId
  if (!shared || shared === binding.portableProjectId) return binding.portableProjectId
  return client.$transaction(async transaction => {
    const [acknowledged, pushed] = await Promise.all([
      transaction.collaborationBaseline.findFirst({
        where: { entityMap: { bindingId: binding.id } },
        select: { id: true },
      }),
      transaction.collaborationOperationStep.findFirst({
        where: { kind: 'PUSH_REMOTE', state: 'COMPLETED', operation: { bindingId: binding.id } },
        select: { id: true },
      }),
    ])
    if (acknowledged || pushed) {
      throw new ServiceError('Portable project identity does not match the local binding.', 'CONFLICT', 409)
    }
    const updated = await transaction.collaborationBinding.update({
      where: { id: binding.id },
      data: { portableProjectId: shared },
    })
    return updated.portableProjectId
  })
}

/** Records exactly what the shared branch now holds, which is what later three-way reviews compare against. */
export async function acknowledgeSharedRecords(
  transaction: Transaction,
  bindingId: string,
  records: CollaborationRecord[],
  repositoryRevision: string | undefined,
) {
  const maps = await transaction.collaborationEntityMap.findMany({
    where: { bindingId },
    select: { id: true, kind: true, portableId: true },
  })
  const idByKey = new Map(maps.map(map => [`${map.kind}:${map.portableId}`, map.id]))
  const acknowledgedAt = new Date()
  for (const record of records) {
    const entityMapId = idByKey.get(`${entityKindByRecordKind[record.kind]}:${record.portableId}`)
    if (!entityMapId) continue
    const baseline = {
      payloadJson: canonicalJson(record),
      payloadHash: collaborationHash(record),
      repositoryRevision,
    }
    await transaction.collaborationBaseline.upsert({
      where: { entityMapId },
      create: { entityMapId, ...baseline },
      update: { ...baseline, acknowledgedAt },
    })
  }
}

const receiveFirst =
  'The tracked branch has shared changes you have not received. Prepare receive and review them, then publish.'

/** After a publication reaches the tracked branch, its records are the shared version. */
export async function acknowledgePublication(
  transaction: Transaction,
  operation: Pick<CollaborationOperation, 'bindingId' | 'intent' | 'preparedJson' | 'sourceRevision'>,
  completedStep: string,
) {
  if (operation.intent !== 'PUBLISH' || completedStep !== 'PUSH_REMOTE') return
  await acknowledgeSharedRecords(
    transaction,
    operation.bindingId,
    preparedExchange(operation.preparedJson).incoming,
    operation.sourceRevision ?? undefined,
  )
}

/** The reviewed records of a prepared operation. Unreadable or legacy payloads describe nothing. */
export function preparedExchange(preparedJson: string | null): {
  incoming: CollaborationRecord[]
  local: CollaborationRecord[]
  baselines: CollaborationRecord[]
} {
  const parsed = preparedExchangeSchema.safeParse(preparedJson ? JSON.parse(preparedJson) : null)
  return parsed.success ? parsed.data : { incoming: [], local: [], baselines: [] }
}

/**
 * Publication replaces the whole shared snapshot with local records. It may only start from a commit
 * whose shared records this project has already received, otherwise it would silently drop them.
 */
export async function assertSharedChangesReceived(input: {
  binding: CollaborationBinding
  head: string
  baselines: CollaborationRecord[]
}): Promise<CollaborationManifest | null> {
  const remoteHead = await contactRemote(
    readRemoteRef({
      repositoryRoot: input.binding.repositoryRoot,
      remote: input.binding.remoteName,
      branch: input.binding.trackedBranch,
    }),
  )
  if (remoteHead !== null && remoteHead !== input.head) {
    throw new ServiceError(
      'Your checkout and the tracked branch are on different commits. Receive newer commits, or push your own, then publish.',
      'CONFLICT',
      409,
    )
  }
  const manifest = await readCommittedManifest(input.binding.repositoryRoot, input.head)
  if (!manifest) return null
  const acknowledged = new Map(input.baselines.map(record => [recordKey(record), collaborationHash(record)]))
  if (
    manifest.portableProjectId !== input.binding.portableProjectId ||
    manifest.records.some(entry => acknowledged.get(recordKey(entry)) !== entry.hash)
  ) {
    throw new ServiceError(receiveFirst, 'CONFLICT', 409)
  }
  return manifest
}

export class SharedNameCollisionError extends ServiceError {}

/** Names are unique in a project, so an item created separately on both sides needs the engineer to rename one. */
export function assertNoSharedNameCollision(incoming: CollaborationRecord[], local: CollaborationRecord[]) {
  const localKeys = new Set(local.map(recordKey))
  const localNames = new Set(local.map(record => `${record.kind}:${sharedRecordName(record)}`))
  const collisions = incoming.filter(
    record =>
      record.kind !== 'environment-reference' &&
      record.kind !== 'journey-reuse-asset' &&
      !record.archived &&
      !localKeys.has(recordKey(record)) &&
      localNames.has(`${record.kind}:${sharedRecordName(record)}`),
  )
  if (!collisions.length) return
  const names = collisions.slice(0, 5).map(sharedRecordLabel)
  throw new SharedNameCollisionError(
    `You and a teammate each created: ${names.join(', ')}${collisions.length > 5 ? ' and more' : ''}. Rename or delete yours, then prepare receive again.`,
    'CONFLICT',
    409,
  )
}
