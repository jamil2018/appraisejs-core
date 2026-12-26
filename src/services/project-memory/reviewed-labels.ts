import type { ProjectMemoryRevision } from '@prisma/client'

type Revision = Pick<
  ProjectMemoryRevision,
  | 'id'
  | 'sourceId'
  | 'messageId'
  | 'authority'
  | 'entitlement'
  | 'identity'
  | 'value'
  | 'route'
  | 'revision'
  | 'environmentId'
  | 'scopeVersion'
  | 'subject'
  | 'property'
  | 'predecessor'
  | 'kind'
>
type Name = { subject: string; property: string; identity: string }
type Retirement = { sourceId: string; revision: string }

// Replacing a differently named proposal retires both the earlier assertion
// and the proposal into one new direct revision. A dismissal lacks this pair.
// Scope and source validation remain mandatory. Never copy an alias into the ledger.
function sameSource(row: Revision, next: Revision) {
  return (
    row.messageId &&
    row.messageId === next.messageId &&
    row.revision === next.revision &&
    row.value === next.value &&
    row.route === next.route &&
    row.environmentId === next.environmentId &&
    row.scopeVersion === next.scopeVersion &&
    row.entitlement === next.entitlement
  )
}
function successor(row: Revision, byId: Map<string, Revision>, links: Map<string, string>) {
  const link = links.get(row.id)
  if (!link) return
  const next = byId.get(link)
  if (!next?.predecessor || next.predecessor === row.id || next.kind !== 'ASSERTION' || next.authority !== 'DIRECT')
    return
  if (links.get(next.predecessor) !== next.id || next.identity === row.identity) return
  return next
}
export function reviewedLabels(rows: Revision[], retired: Retirement[]) {
  const links = new Map(retired.map(edge => [edge.sourceId, edge.revision]))
  const byId = new Map(rows.map(row => [row.id, row]))
  const names = new Map<string, Name>()
  for (const row of rows) {
    if (row.kind !== 'ASSERTION' || row.authority !== 'UNKNOWN') continue
    const next = successor(row, byId, links)
    if (next && row.subject && row.property && sameSource(row, next))
      names.set(next.id, { subject: row.subject, property: row.property, identity: row.identity })
  }
  return names
}
