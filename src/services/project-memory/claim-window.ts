import type { Prisma, ProjectMemoryRevision as Revision } from '@prisma/client'
import { digest } from './contracts'
import { reviewedLabels } from './reviewed-labels'

type DB = Prisma.TransactionClient
type Scope = { targetProjectId: string; entitlement: string }
export const decisionLimit = 400
const pageSize = 40

// Seek independently in the account and local partitions. A single IN + ORDER
// BY can sort every historical revision even with a small LIMIT.
async function pointers(db: DB, scope: Scope, retired: boolean, before?: number) {
  const limit = retired ? pageSize : decisionLimit
  const rows = []
  for (const entitlement of new Set(['project', scope.entitlement])) {
    rows.push(
      ...(await db.projectMemoryClaim.findMany({
        where: {
          targetProjectId: scope.targetProjectId,
          entitlement,
          retired,
          sequence: before ? { lt: before } : undefined,
        },
        select: { sequence: true, revisionId: true, entitlement: true, aliasId: true },
        orderBy: { sequence: 'desc' },
        take: limit + 1,
      })),
    )
  }
  return rows.sort((a, b) => b.sequence - a.sequence).slice(0, limit + 1)
}

export async function usedSlots(db: DB, scope: Scope) {
  return (await pointers(db, scope, false)).length
}

// Fetch by primary key, then check the canonical partition even if a pointer
// has drifted. Never scan the ledger for links to a short list of decisions.
export async function exactRows(db: DB, scope: Scope, ids: string[]) {
  if (!ids.length) return []
  const rows = await db.projectMemoryRevision.findMany({ where: { id: { in: ids } } })
  return rows.filter(
    r =>
      r.targetProjectId === scope.targetProjectId &&
      (r.entitlement === 'project' || r.entitlement === scope.entitlement),
  )
}
async function hydrate(db: DB, scope: Scope, links: Awaited<ReturnType<typeof pointers>>) {
  const rows = await exactRows(
    db,
    scope,
    links.map(p => p.revisionId),
  )
  const byId = new Map(rows.map(r => [r.id, r]))
  return links.map(p => {
    const row = byId.get(p.revisionId)
    if (!row || row.entitlement !== p.entitlement || !['ASSERTION', 'INFERENCE'].includes(row.kind))
      throw Error('Invalid claim index')
    return row
  })
}
async function retirements(db: DB, scope: Scope, ids: string[]) {
  const rows = await exactRows(
    db,
    scope,
    ids.map(id => digest('retired', id)),
  )
  return rows.filter(r => r.kind === 'RETIREMENT' && r.id === digest('retired', r.sourceId))
}
async function labels(db: DB, scope: Scope, links: Awaited<ReturnType<typeof pointers>>, active: Revision[]) {
  const ids = links.flatMap(p => (p.aliasId ? [p.aliasId] : []))
  const candidates = await exactRows(db, scope, ids)
  if (!candidates.length) return reviewedLabels([], [])
  const prior = active.flatMap((r, i) => (links[i].aliasId && r.predecessor ? [r.predecessor] : []))
  const edges = await retirements(db, scope, [...ids, ...prior])
  return reviewedLabels([...active, ...candidates], edges)
}

export async function activeClaims(db: DB, scope: Scope) {
  const window = await pointers(db, scope, false)
  const links = window.slice(0, decisionLimit)
  const rows = await hydrate(db, scope, links)
  return {
    rows,
    aliases: await labels(db, scope, links, rows),
    limited: window.length > decisionLimit,
    atCapacity: window.length >= decisionLimit,
  }
}

export async function retiredClaims(db: DB, scope: Scope, cursor?: string) {
  const before = cursor
    ? (
        await db.projectMemoryClaim.findUniqueOrThrow({
          where: {
            revisionId: cursor,
            targetProjectId: scope.targetProjectId,
            entitlement: { in: ['project', scope.entitlement] },
            retired: true,
          },
          select: { sequence: true },
        })
      ).sequence
    : undefined
  const window = await pointers(db, scope, true, before)
  const rows = await hydrate(db, scope, window.slice(0, pageSize))
  const edges = await retirements(
    db,
    scope,
    rows.map(r => r.id),
  )
  const successors = new Map(edges.map(e => [e.sourceId, e.revision]))
  return { rows, successors, older: window.length > pageSize ? window[pageSize - 1].revisionId : undefined }
}
