import { collaborationHash } from './canonical'
import type { CollaborationRecord } from './contracts'
import { recordKey } from './graph'

export type CollaborationChangeDisposition =
  | 'CREATE'
  | 'ADOPT_REVIEW'
  | 'USE_INCOMING'
  | 'KEEP_LOCAL'
  | 'REBASE'
  | 'UNCHANGED'
  | 'COMBINE'
  | 'CONFLICT'
  | 'TOMBSTONE_ONLY'

export interface PreparedCollaborationRecord {
  recordKey: string
  disposition: CollaborationChangeDisposition
  local: CollaborationRecord | null
  incoming: CollaborationRecord
  baseline: CollaborationRecord | null
  localHash: string | null
  incomingHash: string
  baselineHash: string | null
  requiresDecision: boolean
  /** Set only for COMBINE. */
  combined?: CollaborationRecord
}

function combineMembers(baseline: string[], local: string[], incoming: string[]) {
  const [before, mine, theirs] = [new Set(baseline), new Set(local), new Set(incoming)]
  return [...new Set([...local, ...incoming])]
    .filter(id => (mine.has(id) && theirs.has(id)) || !before.has(id))
    .sort((left, right) => left.localeCompare(right))
}

/**
 * A suite lists its tests and tags. Both engineers adding a test to it is not a disagreement, so each addition and
 * removal is kept. Any other two-sided edit of a suite is still a conflict.
 */
function combineSuiteMembership(
  baseline: CollaborationRecord | null,
  local: CollaborationRecord | null,
  incoming: CollaborationRecord,
): CollaborationRecord | null {
  if (baseline?.kind !== 'test-suite' || local?.kind !== 'test-suite' || incoming.kind !== 'test-suite') return null
  const combined = {
    ...incoming,
    payload: {
      ...incoming.payload,
      testCasePortableIds: combineMembers(
        baseline.payload.testCasePortableIds,
        local.payload.testCasePortableIds,
        incoming.payload.testCasePortableIds,
      ),
      tagPortableIds: combineMembers(
        baseline.payload.tagPortableIds,
        local.payload.tagPortableIds,
        incoming.payload.tagPortableIds,
      ),
    },
  }
  const withoutMembers = (record: typeof combined) => ({
    ...record,
    payload: { ...record.payload, testCasePortableIds: [], tagPortableIds: [] },
  })
  return collaborationHash(withoutMembers(local)) === collaborationHash(withoutMembers(incoming)) ? combined : null
}

function recordHash(record: CollaborationRecord | null): string | null {
  return record ? collaborationHash(record) : null
}

function classifyFirstExchange(input: {
  hasLocal: boolean
  environment: boolean
  incomingArchived: boolean
}): CollaborationChangeDisposition {
  if (!input.hasLocal) return input.incomingArchived ? 'TOMBSTONE_ONLY' : 'CREATE'
  // An environment record is only a shared name, and matching it to a local one was the engineer's review.
  return input.environment ? 'USE_INCOMING' : 'ADOPT_REVIEW'
}

function classifyDisposition(input: {
  hasLocal: boolean
  hasBaseline: boolean
  environment: boolean
  incomingArchived: boolean
  localHash: string | null
  incomingHash: string
  baselineHash: string | null
}): CollaborationChangeDisposition {
  if (!input.hasBaseline) return classifyFirstExchange(input)
  if (!input.hasLocal) return 'CONFLICT'
  if (input.localHash === input.incomingHash) {
    return input.localHash === input.baselineHash ? 'UNCHANGED' : 'REBASE'
  }
  if (input.localHash === input.baselineHash) return 'USE_INCOMING'
  if (input.incomingHash === input.baselineHash) return 'KEEP_LOCAL'
  return 'CONFLICT'
}

export function prepareThreeWayCollaboration(input: {
  incoming: CollaborationRecord[]
  localByKey: Map<string, CollaborationRecord>
  baselineByKey: Map<string, CollaborationRecord>
}): PreparedCollaborationRecord[] {
  return input.incoming.map(incoming => {
    const key = recordKey(incoming)
    const local = input.localByKey.get(key) ?? null
    const baseline = input.baselineByKey.get(key) ?? null
    const localHash = recordHash(local)
    const incomingHash = recordHash(incoming)!
    const baselineHash = recordHash(baseline)
    const classified = classifyDisposition({
      hasLocal: local !== null,
      hasBaseline: baseline !== null,
      environment: incoming.kind === 'environment-reference',
      incomingArchived: incoming.archived,
      localHash,
      incomingHash,
      baselineHash,
    })
    const combined = classified === 'CONFLICT' ? combineSuiteMembership(baseline, local, incoming) : null
    const disposition = combined ? 'COMBINE' : classified

    return {
      recordKey: key,
      disposition,
      local,
      incoming,
      baseline,
      localHash,
      incomingHash,
      baselineHash,
      requiresDecision: disposition === 'ADOPT_REVIEW' || disposition === 'CONFLICT',
      ...(combined ? { combined } : {}),
    }
  })
}

export function resolvePreparedCollaboration(
  prepared: PreparedCollaborationRecord[],
  decisions: Map<string, { decision: 'KEEP_LOCAL' | 'USE_INCOMING' | 'EDIT'; editedRecord?: CollaborationRecord }>,
): CollaborationRecord[] {
  return prepared.flatMap(item => resolvePreparedRecord(item, decisions.get(item.recordKey)))
}

function resolvePreparedRecord(
  item: PreparedCollaborationRecord,
  decision?: { decision: 'KEEP_LOCAL' | 'USE_INCOMING' | 'EDIT'; editedRecord?: CollaborationRecord },
): CollaborationRecord[] {
  if (!decision) {
    if (item.requiresDecision) throw new Error(`Missing decision for ${item.recordKey}`)
    if (item.disposition === 'KEEP_LOCAL') return localRecord(item)
    return [item.combined ?? item.incoming]
  }
  if (decision.decision === 'KEEP_LOCAL') return localRecord(item)
  if (decision.decision === 'EDIT') return editedRecord(item, decision.editedRecord)
  return [item.incoming]
}

function localRecord(item: PreparedCollaborationRecord): CollaborationRecord[] {
  return item.local ? [item.local] : []
}

function editedRecord(item: PreparedCollaborationRecord, record?: CollaborationRecord): CollaborationRecord[] {
  if (!record || recordKey(record) !== item.recordKey) {
    throw new Error(`Edited resolution identity mismatch for ${item.recordKey}`)
  }
  return [record]
}
