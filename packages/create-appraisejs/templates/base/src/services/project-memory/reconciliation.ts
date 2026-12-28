import { Prisma, type ProjectMemoryRevision } from '@prisma/client'
import type { ChatCapture } from './chat-capture'
import { digest, identity, normalize } from './contracts'
import { activeClaims } from './claim-window'
import { possibleChange, recoverySource, reviewId } from './possible-change'
import { chatSources } from './sources'
import type { Entry } from './types'

type Fact = ChatCapture['facts'][number]
type DB = Prisma.TransactionClient
type Prior = Pick<
  ProjectMemoryRevision,
  'id' | 'sourceId' | 'revision' | 'subject' | 'property' | 'value' | 'identity' | 'route'
> & { alias?: string }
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
  // A current, grounded subject outranks an older secondary label.
  if (!candidates.length) return page.filter(p => p.alias === key)
  const property = candidates.filter(p => normalize(p.property ?? '') === normalize(fact.property))
  return property.length ? property : candidates
}

type Answer = { fact: Fact; id?: string }
type Message = { id: string; text: string }
type Scope = { targetProjectId: string; entitlement: string; route: string }

async function activeAssertions(db: DB, { targetProjectId, entitlement, route }: Scope, accountKey: string) {
  const { rows, aliases } = await activeClaims(db, { targetProjectId, entitlement })
  const remaining = rows.filter(
    p =>
      p.entitlement === entitlement &&
      p.kind === 'ASSERTION' &&
      p.authority === 'DIRECT' &&
      p.route === route &&
      p.environmentId === '' &&
      p.scopeVersion === 0 &&
      p.messageId,
  )
  const messages = await sourceTexts(db, targetProjectId, accountKey, remaining)
  const active = remaining
    .filter(p => digest(messages.get(p.sourceId)) === p.revision)
    .map(p => ({ ...p, alias: aliases.get(p.id)?.identity }))
  return { active, messages }
}

// Avoid changing ordinary Chat history when no tool was called and there
// is no credible overlap. Repeat the check inside the winning transaction.
export async function mayNeedReview(db: DB, projectId: string, capture: ChatCapture, content: string) {
  const { active, messages } = await activeAssertions(
    db,
    {
      targetProjectId: projectId,
      entitlement: digest('CHATGPT', capture.accountKey),
      route: capture.route,
    },
    capture.accountKey,
  )
  return active.some(p => possibleChange(basis(p, messages.get(p.sourceId)), content))
}
function isShort(value: string) {
  return (
    words(value)
      .split(' ')
      .filter(token => token.length >= 4).length < 3
  )
}
// For a clipped old value, use just its single unambiguous source sentence.
// Do not match an unrelated statement elsewhere in a multi-fact turn.
function basis(p: Pick<Prior, 'value' | 'revision'>, source?: string) {
  const value = p.value ?? ''
  if (!source || !value || !isShort(value) || digest(source) !== p.revision) return value
  const matching = source
    .split(/(?<=[.!?;])\s+/u)
    .filter(line => (' ' + words(line) + ' ').includes(' ' + words(value) + ' '))
  return matching.length === 1 ? matching[0] : value
}
function edge(scope: Scope, p: Prior, id: string, kind: string, sourceGroup = p.id) {
  return {
    targetProjectId: scope.targetProjectId,
    entitlement: scope.entitlement,
    environmentId: '',
    scopeVersion: 0,
    id: digest('hold', p.id, id),
    kind,
    sourceId: p.id,
    sourceGroup,
    revision: id,
    identity: p.identity,
    route: '',
    authority: 'UNKNOWN',
  }
}

// Suppress only a distinct, explicitly quoted leading subject. A different
// fragment from inside the predicate does not rule out the same subject.
function differentSubject(fact: Fact, prior: string) {
  const anchor = words(fact.anchor)
  if (!kinds.includes(fact.relation) || !anchor.includes(' ')) return false
  if (!words(fact.value).startsWith(anchor + ' ')) return false
  const earlier = new Set(words(prior).split(' '))
  return anchor.split(' ').filter(w => earlier.has(w)).length < 2
}

function fallback(scope: Scope, p: Prior, message: Message, answers: Answer[], value: string) {
  const clause = possibleChange(value, message.text)
  if (!clause) return []
  const relevant = answers.filter(a => normalize(clause).includes(normalize(a.fact.value)))
  if (relevant.some(a => a.fact.kind === 'INFERENCE'))
    return [edge(scope, p, reviewId(message), 'UNVERIFIED', message.id)]
  const match = relevant.find(a => possibleChange(value, a.fact.value))
  // An explicit, different anchor can share a common predicate (e.g. an
  // expiry interval). Typed matches have already been linked above.
  if (match && differentSubject(match.fact, value)) return []
  if (match?.id) return [edge(scope, p, match.id, 'POSSIBLE_CHANGE')]
  return [edge(scope, p, reviewId(message), 'RECHECK', message.id)]
}

async function sourceTexts(db: DB, targetProjectId: string, accountKey: string, active: Prior[]) {
  const messages = new Map<string, string>()
  const ids = Array.from(new Set(active.map(p => p.sourceId)))
  for (let i = 0; i < ids.length; i += 40) {
    for (const source of await chatSources(db, targetProjectId, accountKey, ids.slice(i, i + 40)))
      messages.set(source.id, source.text)
  }
  return messages
}
export async function linkCorrections(db: DB, scope: Scope, accountKey: string, message: Message, answers: Answer[]) {
  const { active, messages } = await activeAssertions(db, scope, accountKey)
  const changes = answers.filter(({ fact }) => fact.kind === 'ASSERTION' && kinds.includes(fact.relation))
  const data = changes.flatMap(({ fact, id }) =>
    targets(active, fact, messages)
      .filter(p => normalize(p.value ?? '') !== normalize(fact.value))
      .map(p => (id ? edge(scope, p, id, fact.relation) : edge(scope, p, reviewId(message), 'CAPACITY', message.id))),
  )
  const linked = new Set(data.map(row => row.sourceId))
  for (const prior of active) {
    if (!linked.has(prior.id))
      data.push(...fallback(scope, prior, message, answers, basis(prior, messages.get(prior.sourceId))))
  }
  const unique = new Map(data.map(row => [row.id, row]))
  if (unique.size) await db.projectMemoryRevision.createMany({ data: Array.from(unique.values()) })
}

// Literal type predicate matches SQLite's sparse memory_review_source index.
// Bind every identifier separately. No scan of links on superseded decisions.
async function pendingLinks(db: DB, project: string, entitlement: string, ids: string[]) {
  if (!ids.length) return []
  return db.$queryRaw<
    Pick<ProjectMemoryRevision, 'kind' | 'sourceId' | 'revision' | 'sourceGroup'>[]
  >`SELECT "kind","sourceId","revision","sourceGroup"
    FROM "ProjectMemoryRevision"
    WHERE "targetProjectId" = ${project} AND "entitlement" = ${entitlement} AND "sourceId" IN (${Prisma.join(ids)})
      AND "kind" IN ('CORRECTION','EXCEPTION','RECHECK','POSSIBLE_CHANGE','UNVERIFIED','CAPACITY')
    ORDER BY "id" ASC`
}

// A disappearing candidate leaves only an opaque pointer. Losing evidence must
// not restore trust in the original assertion without an explicit decision.
export async function applyReviews(
  db: DB,
  targetProjectId: string,
  entitlement: string,
  entries: Entry[],
  messages: Message[],
  accountKey?: string,
) {
  const current = entries.filter(e => e.fresh && e.kind === 'ASSERTION')
  const byId = new Map(current.map(e => [e.id, e]))
  const holds = await pendingLinks(
    db,
    targetProjectId,
    entitlement,
    current.filter(e => e.mode === 'DIRECT').map(e => e.id),
  )
  const sources = await reviewSources(db, targetProjectId, accountKey, holds, messages)
  const originals = new Map(messages.map(m => [m.id, m.text]))
  for (const hold of holds) {
    const prior = byId.get(hold.sourceId)
    if (prior?.mode !== 'DIRECT') continue
    prior.status = 'DISPUTED'
    prior.shareable = false
    prior.reason = 'Possible correction. Withheld from planning until reviewed.'
    prior.reviews ??= []
    const recovery = recoverySource(basis(prior, originals.get(prior.sourceId)), sources.get(hold.revision))
    prior.reviews.push({ candidateId: hold.revision, relation: hold.kind, recovery })
    const candidate = byId.get(hold.revision)
    if (candidate) {
      candidate.pendingReview = true
      candidate.reason = 'Possible change to a confirmed assertion. Clarify before reuse.'
    }
  }
}

// The picker contains the most recent 40 messages. A pending review can
// outlive that window. Fetch only its linked, still-authorized sources.
async function reviewSources(
  db: DB,
  project: string,
  key: string | undefined,
  holds: { sourceId: string; sourceGroup: string; revision: string }[],
  messages: Message[],
) {
  const sources = new Map(messages.map(m => [reviewId(m), m]))
  const missing = holds.filter(h => h.sourceGroup !== h.sourceId && !sources.has(h.revision))
  const ids = Array.from(new Set(missing.map(h => h.sourceGroup))).slice(0, 400)
  for (let i = 0; i < ids.length; i += 40) {
    const batch = await chatSources(db, project, key, ids.slice(i, i + 40))
    for (const m of batch) sources.set(reviewId(m), m)
  }
  return sources
}
