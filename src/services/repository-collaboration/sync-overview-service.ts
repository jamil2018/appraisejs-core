import type { CollaborationPermission, Prisma, PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import {
  collaborationHash,
  collaborationRecordSchema,
  compareWithTrackedTip,
  inspectRepository,
  readCommittedManifest,
  readTrackingRef,
  recordKey,
  sharedChanges,
  type BranchRelation,
  type CollaborationManifest,
  type CollaborationRecord,
} from '@/lib/repository-collaboration'

import { hasStarted, missingPermissions } from './operation-continuation-service'
import { baselineRecords, collaborationPublicDigest } from './operation-service'
import { projectSnapshotInTransaction } from './projection-helpers'
import { preparedExchange } from './shared-exchange-service'

/** A commit or merge AppraiseJS made in this checkout that has not reached the tracked branch. */
export interface UnfinishedPush {
  operationId: string
  version: number
  preparedDigest: string
  commit: string
  changes: number
  missing: CollaborationPermission[]
}

export interface CollaborationSyncOverview {
  tracked: string
  trackedBranch: string
  /** Null when the checkout is on no branch or cannot be read. */
  checkedOutBranch: string | null
  /** Null until the tracked branch has been seen, or when the checkout cannot be read. */
  relation: BranchRelation | null
  /** Shared records that differ from the version received last. */
  incoming: number | null
  /** Local records that differ from the shared version. */
  outgoing: number | null
  /** How many of the incoming records also have a different local edit. */
  overlapping: number
  unfinished: UnfinishedPush | null
  lastCheckedAt: Date | null
  lastCheckFailed: boolean
  needsRepair: boolean
}

const bindingFields = {
  id: true,
  repositoryRoot: true,
  remoteName: true,
  trackedBranch: true,
  lastRemoteCheckAt: true,
  connectionState: true,
  remoteAuthRepairRequired: true,
} satisfies Prisma.CollaborationBindingSelect

type Binding = Prisma.CollaborationBindingGetPayload<{ select: typeof bindingFields }>

class PreviewComplete extends Error {
  constructor(readonly records: { local: CollaborationRecord[]; baselines: CollaborationRecord[] }) {
    super('The projection preview was rolled back.')
  }
}

/** Projecting assigns portable ids to new records. Opening a page must not, so the transaction is rolled back. */
async function previewRecords(bindingId: string, client: PrismaClient) {
  try {
    return await client.$transaction(async (transaction): Promise<never> => {
      const snapshot = await projectSnapshotInTransaction(transaction, bindingId)
      const local = [...snapshot.files]
        .filter(([file]) => file !== 'manifest.json')
        .map(([, content]) => collaborationRecordSchema.parse(JSON.parse(content)))
      throw new PreviewComplete({ local, baselines: await baselineRecords(transaction, bindingId) })
    })
  } catch (error) {
    if (error instanceof PreviewComplete) return error.records
    return null
  }
}

const absent = { head: null, checkedOutBranch: null, tip: null, relation: null, manifest: null }

/** Reads only what is already in the checkout. Checking the remote is a separate, visible step. */
async function readCheckout(binding: Binding) {
  const { repositoryRoot, remoteName: remote, trackedBranch: branch } = binding
  try {
    const { head, branch: checkedOutBranch } = await inspectRepository(repositoryRoot)
    const tip = await readTrackingRef({ repositoryRoot, remote, branch })
    if (!tip) return { ...absent, head, checkedOutBranch }
    const [relation, manifest] = await Promise.all([
      compareWithTrackedTip({ repositoryRoot, head, tip }),
      readCommittedManifest(repositoryRoot, tip),
    ])
    return { head, checkedOutBranch, tip, relation, manifest }
  } catch {
    return absent
  }
}

function hashes(records: CollaborationRecord[]) {
  return new Map(records.map(record => [recordKey(record), collaborationHash(record)]))
}

function countChanges(
  records: NonNullable<Awaited<ReturnType<typeof previewRecords>>>,
  manifest: CollaborationManifest | null,
) {
  const [mine, received] = [hashes(records.local), hashes(records.baselines)]
  const shared = new Map(manifest?.records.map(entry => [recordKey(entry), entry.hash]))
  const incoming = [...shared].filter(([key, hash]) => received.get(key) !== hash)
  const overlapping = incoming.filter(([key, hash]) => {
    // Tests that both sides add to one suite are combined without a question.
    if (key.startsWith('test-suite:') || !mine.has(key)) return false
    return mine.get(key) !== received.get(key) && mine.get(key) !== hash
  })
  // A deletion is outgoing only while the tracked branch still has the record in use.
  const retired = new Set(records.baselines.filter(record => record.archived).map(recordKey))
  const outgoing = sharedChanges(records.baselines, records.local).filter(
    change => change.kind !== 'removed' || (shared.has(change.recordKey) && !retired.has(change.recordKey)),
  )
  return { incoming: incoming.length, overlapping: overlapping.length, outgoing: outgoing.length }
}

/** Offered only while the checkout still sits on exactly the commit that the operation made. */
async function readUnfinishedPush(
  bindingId: string,
  head: string | null,
  client: PrismaClient,
): Promise<UnfinishedPush | null> {
  if (!head) return null
  const operation = await client.collaborationOperation.findFirst({
    where: {
      bindingId,
      sourceRevision: head,
      intent: { in: ['PUBLISH', 'RECONCILE'] },
      state: { in: ['READY', 'APPLYING', 'CANCELLED'] },
      acceptedDigest: { not: null },
      steps: {
        some: { kind: 'PUSH_REMOTE', state: { in: ['PENDING', 'RUNNING'] } },
        none: { state: 'BLOCKED' },
      },
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      version: true,
      preparedDigest: true,
      preparedJson: true,
      state: true,
      steps: { select: { state: true, requiredPermission: true } },
      binding: { select: { policyVersion: true, policyGrants: { where: { revokedAt: null, enabled: true } } } },
    },
  })
  const digest = collaborationPublicDigest(operation?.preparedDigest ?? null)
  if (!operation || !digest || !hasStarted(operation.steps)) return null
  const { baselines, local } = preparedExchange(operation.preparedJson)
  return {
    operationId: operation.id,
    version: operation.version,
    preparedDigest: digest,
    commit: head,
    changes: sharedChanges(baselines, local).length,
    missing: missingPermissions(operation),
  }
}

/** Where this project stands against the tracked branch, as of the last check. */
export async function readCollaborationSyncOverview(
  targetProjectId: string,
  client: PrismaClient = prisma,
): Promise<CollaborationSyncOverview | null> {
  const binding = await client.collaborationBinding.findUnique({ where: { targetProjectId }, select: bindingFields })
  if (!binding) return null
  const checkout = await readCheckout(binding)
  const records = await previewRecords(binding.id, client)
  const counts = records ? countChanges(records, checkout.manifest) : null
  return {
    tracked: `${binding.remoteName}/${binding.trackedBranch}`,
    trackedBranch: binding.trackedBranch,
    checkedOutBranch: checkout.checkedOutBranch,
    relation: checkout.relation,
    incoming: checkout.tip && counts ? counts.incoming : null,
    outgoing: counts?.outgoing ?? null,
    overlapping: counts?.overlapping ?? 0,
    unfinished: await readUnfinishedPush(binding.id, checkout.head, client),
    lastCheckedAt: binding.lastRemoteCheckAt,
    lastCheckFailed: binding.connectionState === 'STALE',
    needsRepair: binding.remoteAuthRepairRequired,
  }
}
