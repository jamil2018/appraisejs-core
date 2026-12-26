import type { Prisma } from '@prisma/client'
import { digest } from './contracts'
import type { Source } from './types'

type Capture = { id: string; source: Source }
type Scope = { targetProjectId: string; entitlement: string }
type DB = Prisma.TransactionClient

// Compare only independently timestamped observations of the same structured
// key. Same-time disagreement is ambiguous, not a reason to pick a winner.
function compare(group: Capture[], changes: Map<string, string>) {
  const ordered = group.sort(
    (a, b) => b.source.recordedAt.getTime() - a.source.recordedAt.getTime() || a.id.localeCompare(b.id),
  )
  const latest = ordered[0]
  const disagree = ordered.find(row => row.source.value !== latest.source.value)
  if (!disagree) return
  // Treat all rows at the first conflicting timestamp as a single bucket.
  // A later clean observation cannot validate either side of an earlier tie.
  for (const row of ordered) {
    if (row.source.recordedAt > disagree.source.recordedAt) continue
    changes.set(row.id, row.source.value === latest.source.value ? disagree.id : latest.id)
  }
}
function observedChanges(live: Map<string, Source>) {
  const groups = new Map<string, Capture[]>()
  for (const [id, source] of live) {
    if (!source.observedKey || !source.environmentId) continue
    const key = digest(source.kind, source.environmentId, source.route, source.observedKey)
    const group = groups.get(key) ?? []
    group.push({ id, source })
    groups.set(key, group)
  }
  const changes = new Map<string, string>()
  for (const group of groups.values()) compare(group, changes)
  return changes
}

function pointer(scope: Scope, sourceId: string, revision: string) {
  const id = digest('observed-change', sourceId)
  return {
    ...scope,
    id,
    kind: 'OBSERVED_CHANGE',
    sourceId,
    revision,
    sourceGroup: sourceId,
    identity: id,
    authority: 'UNKNOWN',
    environmentId: '',
    scopeVersion: 0,
    route: '',
  }
}
// Keep an opaque retirement witness when an observed source later disappears.
// A provider continuation can check freshness but cannot index or mutate.
export async function changedEvidence(db: DB, scope: Scope, live: Map<string, Source>, index: boolean) {
  const changes = observedChanges(live)
  const partitions = new Set(['project', scope.entitlement])
  const ids = Array.from(live)
    .filter(([, s]) => s.observedKey)
    .map(([id]) => id)
  if (!ids.length) return changes
  const existing = await db.projectMemoryRevision.findMany({
    where: {
      targetProjectId: scope.targetProjectId,
      entitlement: { in: [...partitions] },
      kind: 'OBSERVED_CHANGE',
      sourceId: { in: ids },
    },
    select: { sourceId: true, revision: true },
  })
  const missing = new Map(changes)
  for (const row of existing) {
    changes.set(row.sourceId, row.revision)
    missing.delete(row.sourceId)
  }
  if (index && missing.size) {
    const data = Array.from(missing, ([id, next]) =>
      pointer({ ...scope, entitlement: live.get(id)?.kind === 'RESULT' ? 'project' : scope.entitlement }, id, next),
    )
    await db.projectMemoryRevision.createMany({ data })
  }
  return changes
}
