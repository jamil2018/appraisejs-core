import type { Prisma, ProjectMemoryRevision } from '@prisma/client'
import type { ChatCapture } from './chat-capture'
import { digest, identity, normalize } from './contracts'
import { chatSources } from './sources'
import type { Entry } from './types'

type Fact = ChatCapture['facts'][number]
type DB = Prisma.TransactionClient
type Prior = Pick<
  ProjectMemoryRevision,
  'id' | 'sourceId' | 'revision' | 'subject' | 'property' | 'value' | 'identity' | 'route'
>
const kinds = ['CORRECTION', 'EXCEPTION']
const words = (text: string) =>
  normalize(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(' ')

// Only an explicit replacement or exception can suggest a cross-label link.
// A shared generic word or a matching predicate alone is not an identity.
function adjacentSource(prior: Prior, anchor: string, messages: Map<string, string>) {
  // Older captures could quote just the predicate. Only use the bound,
  // unchanged message to check the words immediately before that excerpt.
  const message = messages.get(prior.sourceId)
  if (!message || digest(message) !== prior.revision || !prior.value) return false
  const excerpt = normalize(prior.value)
  return normalize(message)
    .split(/[.!?;](?:\s+|$)/u)
    .some(clause => (' ' + words(clause) + ' ').includes(' ' + anchor + ' ' + words(excerpt) + ' '))
}
function matches(prior: Prior, fact: Fact, messages: Map<string, string>) {
  const anchor = words(fact.anchor)
  if (!anchor.includes(' ')) return false
  const subject = words(prior.subject ?? '')
  return (
    subject.replaceAll(' ', '') === anchor.replaceAll(' ', '') ||
    (' ' + words(prior.value ?? '') + ' ').includes(' ' + anchor + ' ') ||
    adjacentSource(prior, anchor, messages)
  )
}

function targets(active: Prior[], fact: Fact, messages: Map<string, string>) {
  const key = identity({ ...fact, environmentId: '' })
  const page = active.filter(p => p.route === fact.route)
  const exact = page.filter(p => p.identity === key)
  if (exact.length) return exact
  const candidates = page.filter(p => matches(p, fact, messages))
  const property = candidates.filter(p => normalize(p.property ?? '') === normalize(fact.property))
  return property.length ? property : candidates
}

// Resolve only on-device. No candidate ID, source text or match result is
// included in the provider request. A hold never changes approval provenance.
export async function linkCorrections(
  db: DB,
  targetProjectId: string,
  entitlement: string,
  accountKey: string,
  answers: { fact: Fact; id: string }[],
) {
  const changes = answers.filter(({ fact }) => fact.kind === 'ASSERTION' && kinds.includes(fact.relation))
  if (!changes.length) return
  const scope = { targetProjectId, entitlement, environmentId: '', scopeVersion: 0 }
  const prior = await db.projectMemoryRevision.findMany({
    where: { ...scope, kind: 'ASSERTION', authority: 'DIRECT', route: { in: changes.map(c => c.fact.route) } },
    select: {
      id: true,
      sourceId: true,
      revision: true,
      subject: true,
      property: true,
      value: true,
      identity: true,
      route: true,
    },
    take: 400,
  })
  const retired = await db.projectMemoryRevision.findMany({
    where: { targetProjectId, entitlement, kind: 'RETIREMENT', sourceId: { in: prior.map(p => p.id) } },
    select: { sourceId: true },
  })
  const inactive = new Set(retired.map(r => r.sourceId))
  const active = prior.filter(p => !inactive.has(p.id))
  const messages = new Map<string, string>()
  const ids = Array.from(new Set(active.map(p => p.sourceId)))
  for (let i = 0; i < ids.length; i += 40) {
    for (const source of await chatSources(db, targetProjectId, accountKey, ids.slice(i, i + 40)))
      messages.set(source.id, source.text)
  }
  const data = changes.flatMap(({ fact, id }) =>
    targets(active, fact, messages)
      .filter(p => normalize(p.value ?? '') !== normalize(fact.value))
      .map(p => ({
        ...scope,
        id: digest('hold', p.id, id),
        kind: fact.relation,
        sourceId: p.id,
        sourceGroup: p.id,
        revision: id,
        identity: p.identity,
        route: '',
        authority: 'UNKNOWN',
      })),
  )
  if (data.length) await db.projectMemoryRevision.createMany({ data })
}

// A disappearing candidate leaves only an opaque pointer. Losing evidence must
// not restore trust in the original assertion without an explicit decision.
export async function applyReviews(db: DB, targetProjectId: string, entitlement: string, entries: Entry[]) {
  const current = entries.filter(e => e.fresh && e.kind === 'ASSERTION')
  const byId = new Map(current.map(e => [e.id, e]))
  const holds = await db.projectMemoryRevision.findMany({
    where: { targetProjectId, entitlement, kind: { in: kinds }, sourceId: { in: current.map(e => e.id) } },
    select: { kind: true, sourceId: true, revision: true },
    orderBy: { id: 'asc' },
  })
  for (const hold of holds) {
    const prior = byId.get(hold.sourceId)
    if (prior?.mode !== 'DIRECT') continue
    prior.status = 'DISPUTED'
    prior.shareable = false
    prior.reason = 'Possible correction. Withheld from planning until reviewed.'
    prior.reviews ??= []
    prior.reviews.push({ candidateId: hold.revision, relation: hold.kind })
    const candidate = byId.get(hold.revision)
    if (candidate) {
      candidate.pendingReview = true
      candidate.reason = 'Possible change to a confirmed assertion. Clarify before reuse.'
    }
  }
}
