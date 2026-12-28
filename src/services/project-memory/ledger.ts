import type { ChatCapture } from './chat-capture'
import type { CaptureCommit } from '@/services/conversation/chat-journal'
import type { Prisma, PrismaClient, ProjectMemoryRevision as Revision } from '@prisma/client'
import { caseSources, runSources, chatSources } from './sources'
import { journeySources } from './journeys'
import { digest, identity, normalize, publicText, routeSchema } from './contracts'
import { changedEvidence } from './drift'
import { decisionLimit, activeClaims, retiredClaims, exactRows, usedSlots } from './claim-window'
import { linkCorrections, applyReviews } from './reconciliation'
import type { Source, Entry, Decision, ReviewDecision } from './types'
type DB = Prisma.TransactionClient
export type Scope = { projectId: string; accountKey?: string }
const local = 'project'
const partition = (scope: Scope) => (scope.accountKey ? digest('CHATGPT', scope.accountKey) : local)
type Versions = Map<string, number>

function sourcePointer(scope: Scope, s: Source, versions: Versions) {
  const entitlement = ['TEST', 'RESULT'].includes(s.kind) ? local : partition(scope)
  const scopeVersion = versions.get(s.environmentId) ?? 0
  const id = digest(
    scope.projectId,
    entitlement,
    s.kind,
    s.sourceId,
    s.revision,
    scopeVersion,
    s.route,
    s.environmentId,
  )
  return {
    id,
    targetProjectId: scope.projectId,
    entitlement,
    kind: s.kind,
    sourceId: s.sourceId,
    revision: s.revision,
    scopeVersion,
    environmentId: s.environmentId,
    route: s.route,
    identity: identity(s),
    authority: s.mode,
    sourceGroup: s.group,
    recordedAt: s.recordedAt,
    caseId: s.kind === 'TEST' ? s.sourceId : null,
  }
}
function safe(s: Source) {
  return (
    s.subject.length <= 120 &&
    s.property.length <= 160 &&
    s.value.length <= 320 &&
    [s.subject, s.property, s.value].every(publicText) &&
    routeSchema.safeParse(s.route).success
  )
}

async function current(db: DB, scope: Scope, versions: Versions) {
  let skippedCase = false
  const cases = await caseSources(db, scope.projectId, undefined, () => {
    skippedCase = true
  })
  const runs = await runSources(db, scope.projectId)
  let truncated = false
  const journeys = await journeySources(db, scope, () => {
    truncated = true
  })
  const live = new Map<string, Source>()
  const witnesses = new Map<string, string>()
  const pointers = []
  for (const s of [...cases.slice(0, 60), ...runs.slice(0, 20), ...journeys.slice(0, 96)].filter(safe)) {
    const p = sourcePointer(scope, s, versions)
    if (live.has(p.id)) continue
    live.set(p.id, s)
    // Preserve the original outcome address for irreversible drift markers.
    // A seal can appear after upgrade or be lost after an integrity check.
    if (s.outcomeRevision) witnesses.set(p.id, sourcePointer(scope, { ...s, revision: s.outcomeRevision }, versions).id)
    pointers.push(p)
  }
  const omitted = journeys.slice(96)
  return {
    live,
    witnesses,
    pointers,
    partial: skippedCase || truncated || cases.length > 60 || runs.length > 20 || omitted.length > 0,
    incompleteRules: truncated || omitted.some(s => s.kind === 'REQUIREMENT'),
  }
}

// An index miss is recoverable on the next local read. Index only the saved artifact,
// after its own transaction commits, without consulting credentials or sending data.
export async function indexSavedEvidence(
  client: PrismaClient,
  projectId: string,
  target: { caseId: string } | { journeyId: string },
) {
  try {
    await client.$transaction(async db => {
      if ('caseId' in target) {
        const rows = await caseSources(db, projectId, target.caseId)
        return indexSources(
          db,
          rows.filter(safe).map(row => sourcePointer({ projectId }, row, new Map())),
        )
      }
      const journey = await db.qualityJourney.findFirst({
        where: { targetProjectId: projectId, id: target.journeyId, managedWorkerProvider: 'CHATGPT' },
        select: { managedChatGptAccountKey: true },
      })
      if (!journey?.managedChatGptAccountKey) return
      const scope = { projectId, accountKey: journey.managedChatGptAccountKey }
      // Compare freshly published controls with the same bounded set used by
      // lookup. An older Journey outside that window still gets its own pointers.
      const recent = await journeySources(db, scope)
      const own = recent.filter(source => source.journeyId === target.journeyId)
      const rows = own.length ? own : await journeySources(db, scope, undefined, target.journeyId)
      const environments = await db.environment.findMany({
        where: { targetProjectId: projectId, archivedAt: null },
        select: { id: true, scopeVersion: true },
      })
      const versions = new Map(environments.map(e => [e.id, e.scopeVersion]))
      await indexSources(
        db,
        rows.filter(safe).map(row => sourcePointer(scope, row, versions)),
      )
      const controls = new Map<string, Source>()
      for (const item of recent.slice(0, 96).filter(safe)) {
        if (item.observedKey) controls.set(sourcePointer(scope, item, versions).id, item)
      }
      await changedEvidence(db, { targetProjectId: projectId, entitlement: partition(scope) }, controls, true)
    })
  } catch {
    console.warn('Project memory will refresh on the next local read.')
  }
}
// Local index. Only metadata for derived rows is persisted. Provider reads never index or mutate.
async function indexSources(db: DB, rows: ReturnType<typeof sourcePointer>[]) {
  if (!rows.length) return
  const existing = await db.projectMemoryRevision.findMany({
    where: { id: { in: rows.map(r => r.id) } },
    select: { id: true },
  })
  const seen = new Set(existing.map(r => r.id))
  const data = rows.filter(r => !seen.has(r.id))
  if (data.length) await db.projectMemoryRevision.createMany({ data })
}

function status(row: Revision): Entry['status'] {
  if (row.kind === 'REQUIREMENT' && !row.route) return 'PROVISIONAL'
  if (row.authority === 'DIRECT' && ['REQUIREMENT', 'ASSERTION'].includes(row.kind)) return 'ESTABLISHED'
  return 'PROVISIONAL'
}
function reason(kind: string, mode: string) {
  switch (kind) {
    case 'REQUIREMENT':
      return mode === 'DIRECT'
        ? 'Reviewed criterion. Verify scope before reuse.'
        : 'Approval provenance ' + mode.toLowerCase() + '. Confirm intent.'
    case 'TEST':
      return 'Test intent only. The case title stays local.'
    case 'OBSERVATION':
      return 'Observed behavior. Recheck before drawing conclusions.'
    case 'RESULT':
      return 'Historical run result only. Recheck current behavior.'
    case 'INFERENCE':
      return 'Unverified interpretation. Recheck the source.'
    default:
      return mode === 'DIRECT'
        ? 'Confirmed assertion. Does not authorize execution.'
        : 'Unconfirmed assertion. Verify before reuse.'
  }
}
function content(row: Revision, source?: Source) {
  const { subject, property, value: stored } = source ?? row
  const value = stored ?? ''
  const preview = row.kind === 'TEST' ? 'Authored case' : value
  return {
    preview,
    subject: subject ?? 'Retired source',
    property: property ?? row.kind,
    value,
  }
}
function entry(row: Revision, source: Source | undefined, valid: boolean, href: string): Entry {
  const mode = row.authority as Entry['mode']
  return {
    id: row.id,
    ...content(row, source),
    executionRevision: source?.executionRevision,
    environmentId: row.environmentId,
    route: row.route,
    kind: row.kind as Entry['kind'],
    mode,
    sourceId: row.sourceId,
    revision: row.revision,
    group: row.sourceGroup,
    href: source?.href ?? href,
    recordedAt: row.recordedAt.toISOString(),
    status: status(row),
    fresh: valid,
    shareable: valid,
    reason:
      row.kind === 'REQUIREMENT' && !row.route
        ? 'Clarify the applicable page.'
        : !valid
          ? 'Source or scope changed, retired or outside this window. Recheck.'
          : reason(row.kind, mode),
    predecessor: row.predecessor ?? '',
  }
}
function consolidate(entries: Entry[], retired: string[] = []) {
  const replaced = new Set([...retired, ...entries.map(row => row.predecessor).filter(Boolean)])
  const series = new Map<string, Entry[]>()
  for (const e of entries) {
    if (replaced.has(e.id)) {
      Object.assign(e, {
        status: 'SUPERSEDED',
        fresh: false,
        shareable: false,
        reason: 'Replaced by a later decision.',
      })
      continue
    }
    if (!e.fresh || !['ASSERTION', 'REQUIREMENT', 'INFERENCE'].includes(e.kind)) continue
    const key = digest(e.kind, identity(e))
    const alternatives = series.get(key) ?? []
    alternatives.push(e)
    series.set(key, alternatives)
  }
  for (const alternatives of series.values()) {
    if (new Set(alternatives.map(e => normalize(e.value))).size < 2) continue
    for (const e of alternatives)
      Object.assign(e, { status: 'DISPUTED', reason: 'Conflicting values in this scope. Ask for clarification.' })
  }
  return entries
}

function scopeIsCurrent(row: Revision, versions: Versions) {
  return !row.environmentId || versions.get(row.environmentId) === row.scopeVersion
}
function resolve(
  row: Revision,
  live: Map<string, Source>,
  messages: Awaited<ReturnType<typeof chatSources>>,
  versions: Versions,
) {
  const source = live.get(row.id)
  const message = messages.find(m => m.id === row.messageId)
  const href = message
    ? '/conversations/' +
      encodeURIComponent(message.conversation) +
      '?project=' +
      encodeURIComponent(row.targetProjectId)
    : ''
  let valid = Boolean(source)
  if (row.value) {
    valid = row.messageId
      ? !!message && row.revision === digest(message.text)
      : row.sourceId === row.id || live.has(row.sourceId)
  }
  return entry(row, source, valid && scopeIsCurrent(row, versions), href)
}
// Separate budgets for decisions, live evidence and historical pointers. In
// particular a long series of case edits must not evict the decisions or their
// retirement markers. History is for local citation only.
async function revisions(db: DB, scope: Scope, live: Map<string, Source>) {
  const key = { targetProjectId: scope.projectId, entitlement: partition(scope) }
  const decisions = await activeClaims(db, key)
  const archive = await retiredClaims(db, key)
  const ids = Array.from(live.keys())
  const derived = await exactRows(db, key, ids)
  const history: Revision[] = []
  // Seek by exact type too. A sparse type must not scan an entire partition
  // of unrelated archived decisions to satisfy its limit.
  for (const entitlement of new Set([local, key.entitlement])) {
    for (const kind of ['TEST', 'RESULT', 'OBSERVATION', 'REQUIREMENT']) {
      history.push(
        ...(await db.projectMemoryRevision.findMany({
          where: { targetProjectId: scope.projectId, entitlement, kind, id: { notIn: ids } },
          orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
          take: 101,
        })),
      )
    }
  }
  const recent = (a: Revision, b: Revision) =>
    b.recordedAt.getTime() - a.recordedAt.getTime() || b.id.localeCompare(a.id)
  return {
    ...decisions,
    rows: [...decisions.rows, ...derived.sort(recent), ...history.sort(recent).slice(0, 100), ...archive.rows],
    partial: history.length > 100,
    retired: archive.rows.map(r => r.id),
    successors: archive.successors,
    older: archive.older,
  }
}

async function olderPage(db: DB, scope: Scope, before: string, versions: Versions) {
  const archive = await retiredClaims(db, { targetProjectId: scope.projectId, entitlement: partition(scope) }, before)
  const ids = archive.rows.flatMap(row => (row.messageId ? [row.messageId] : []))
  const linked = ids.length ? await chatSources(db, scope.projectId, scope.accountKey, ids) : []
  const entries = archive.rows.map(row => ({
    ...resolve(row, new Map(), linked, versions),
    successor: archive.successors.get(row.id),
  }))
  return {
    entries: consolidate(
      entries,
      archive.rows.map(row => row.id),
    ),
    messages: [],
    sourceVersion: digest(before),
    before,
    older: archive.older,
    limited: false,
    atCapacity: false,
    partial: false,
  }
}

function applyLinks(entries: Entry[], stored: Awaited<ReturnType<typeof revisions>>) {
  for (const entry of entries) {
    if (stored.successors.has(entry.id)) entry.successor = stored.successors.get(entry.id)
    const alias = stored.aliases.get(entry.id)
    if (entry.fresh && alias) entry.alias = { subject: alias.subject, property: alias.property }
  }
}

export async function snapshot(db: DB, scope: Scope, index = false, before?: string) {
  const targetProjectId = scope.projectId
  const environments = await db.environment.findMany({
    where: { targetProjectId, archivedAt: null },
    select: { id: true, name: true, scopeVersion: true },
    orderBy: { id: 'asc' },
  })
  const versions = new Map(environments.map(e => [e.id, e.scopeVersion]))
  if (before) return { environments, versions, ...(await olderPage(db, scope, before, versions)) }
  const { live, witnesses, pointers, partial, incompleteRules } = await current(db, scope, versions)
  if (index) await indexSources(db, pointers)
  const changes = await changedEvidence(db, { targetProjectId, entitlement: partition(scope) }, live, index, witnesses)
  const messages = await chatSources(db, targetProjectId, scope.accountKey)
  const stored = await revisions(db, scope, live)
  const linked = [...messages]
  const ids = stored.rows.flatMap(r => (r.messageId && !messages.some(m => m.id === r.messageId) ? [r.messageId] : []))
  for (let i = 0; i < ids.length; i += 40)
    linked.push(...(await chatSources(db, targetProjectId, scope.accountKey, ids.slice(i, i + 40))))
  const entries = consolidate(
    stored.rows.map(r => {
      const item = resolve(r, live, linked, versions)
      const later = changes.get(r.kind === 'INFERENCE' ? r.sourceId : r.id)
      if (later) {
        item.fresh = false
        item.shareable = false
        item.reason = 'Observed evidence changed (' + later.slice(0, 8) + '). Recheck the source before reuse.'
      }
      return item
    }),
    stored.retired,
  )
  applyLinks(entries, stored)
  await applyReviews(db, scope.projectId, partition(scope), entries, linked, scope.accountKey)
  for (const e of entries) {
    if (stored.limited || (incompleteRules && e.kind === 'REQUIREMENT')) {
      e.shareable = false
      if (e.fresh) {
        e.status = 'PROVISIONAL'
        e.reason = 'Incomplete conflict set. Check the sources before reuse.'
      }
    }
  }
  // Include live unindexed sources too. Another tab can approve a new rule
  // between local review and a provider continuation without opening memory.
  const sourceVersion = digest([...live.keys()].sort(), incompleteRules, [...changes].sort())
  return {
    entries,
    messages,
    environments,
    versions,
    sourceVersion,
    limited: stored.limited,
    older: stored.older,
    before,
    atCapacity: stored.atCapacity,
    partial: partial || stored.partial,
  }
}

type Snapshot = Pick<
  Awaited<ReturnType<typeof snapshot>>,
  'messages' | 'entries' | 'versions' | 'limited' | 'atCapacity'
>
function origin(view: Snapshot, d: Decision) {
  const source = view.entries.find(e => e.id === d.sourceId && e.fresh)
  const message = view.messages.find(m => m.id === d.sourceId)
  if (!d.sourceId || message) return { message }
  if (!source || d.kind !== 'INFERENCE' || source.kind === 'ASSERTION' || source.kind === 'INFERENCE')
    throw Error('Invalid source')
  if (source.environmentId !== d.environmentId || source.route !== d.route) throw Error('Source scope changed')
  return { source }
}
type Origin = { message?: Snapshot['messages'][number]; source?: Entry }
function evidenceLink(d: Decision, id: string, { message, source }: Origin) {
  if (message)
    return { sourceId: message.id, messageId: message.id, sourceGroup: message.id, revision: digest(message.text) }
  if (source)
    return {
      sourceId: d.sourceId,
      caseId: source.kind === 'TEST' ? source.sourceId : null,
      sourceGroup: source.group,
      revision: source.revision,
    }
  return { sourceId: id, sourceGroup: id, revision: id }
}

async function retire(
  db: DB,
  view: Snapshot,
  d: Decision,
  next: { projectId: string; entitlement: string; id: string },
) {
  const key = identity(d)
  const { entitlement, id } = next
  const prior = view.entries.find(e => e.id === d.predecessor)
  if (!prior?.fresh || prior.kind !== d.kind || identity(prior) !== key) throw Error('Invalid predecessor')
  const stored = await db.projectMemoryRevision.findUniqueOrThrow({ where: { id: prior.id } })
  if (stored.entitlement !== entitlement || (stored.authority === 'DIRECT' && !d.confirm))
    throw Error('Scope or confirmation changed')
  await db.projectMemoryClaim.update({
    where: { revisionId: prior.id, targetProjectId: next.projectId, entitlement, retired: false },
    data: { retired: true },
  })
  // Keep only an opaque retirement marker if a successor is later erased.
  // Forgetting the new value must never reactivate the policy it corrected.
  await db.projectMemoryRevision.create({
    data: {
      id: digest('retired', prior.id),
      kind: 'RETIREMENT',
      targetProjectId: next.projectId,
      entitlement,
      sourceId: prior.id,
      revision: id,
      identity: key,
      sourceGroup: prior.id,
      authority: 'UNKNOWN',
      environmentId: '',
      scopeVersion: 0,
      route: '',
    },
  })
}

export async function record(db: DB, scope: Scope, d: Decision, view: Snapshot) {
  const prior = view.entries.find(e => e.id === d.predecessor)
  if (prior?.reviews || prior?.pendingReview) throw Error('Review the correction first')
  if (prior && confirmingOriginal(prior, d)) {
    // A recent-message picker limit must not prevent an engineer from
    // confirming the exact proposal on an older conversation.
    const messages = await chatSources(db, scope.projectId, scope.accountKey, [d.sourceId])
    if (!messages.length || digest(messages[0].text) !== prior.revision) throw Error('Source unavailable')
    return save(db, scope, d, { ...view, messages })
  }
  return save(db, scope, d, view)
}
function confirmingOriginal(prior: Entry, d: Decision) {
  return (
    d.confirm &&
    d.kind === 'ASSERTION' &&
    prior.status === 'PROVISIONAL' &&
    prior.fresh &&
    prior.mode === 'UNKNOWN' &&
    !!prior.href &&
    prior.sourceId === d.sourceId &&
    prior.value === d.value &&
    identity(prior) === identity(d)
  )
}
function validateDecision(d: Decision, view: Snapshot) {
  if ((view.atCapacity && !d.predecessor) || view.limited || (d.environmentId && !view.versions.has(d.environmentId)))
    throw Error('Review scope')
  if (d.kind === 'INFERENCE' && d.confirm) throw Error('Inference cannot authorize a requirement')
}
async function save(db: DB, scope: Scope, d: Decision, view: Snapshot) {
  const { message, source } = origin(view, d)
  const entitlement = message || source ? partition(scope) : local
  const key = identity(d)
  const authority = d.confirm ? 'DIRECT' : 'UNKNOWN'
  const scopeVersion = view.versions.get(d.environmentId) ?? 0
  const id = digest(
    scope.projectId,
    entitlement,
    key,
    scopeVersion,
    normalize(d.value),
    d.kind,
    d.sourceId,
    d.predecessor,
    authority,
  )
  if (view.entries.some(e => e.id === id && e.status !== 'SUPERSEDED')) return id
  validateDecision(d, view)
  if (await db.projectMemoryRevision.findUnique({ where: { id: digest('retired', id) }, select: { id: true } }))
    throw Error('Revision already retired')
  if (d.predecessor) await retire(db, view, d, { projectId: scope.projectId, entitlement, id })
  await db.projectMemoryRevision.create({
    data: {
      targetProjectId: scope.projectId,
      id,
      kind: d.kind,
      entitlement,
      subject: d.subject,
      property: d.property,
      value: d.value,
      ...evidenceLink(d, id, { message, source }),
      authority,
      predecessor: d.predecessor || null,
      identity: key,
      environmentId: d.environmentId,
      scopeVersion,
      route: d.route,
    },
  })
  await db.projectMemoryClaim.create({ data: { revisionId: id, targetProjectId: scope.projectId, entitlement } })
  return id
}

async function dismiss(db: DB, scope: Scope, view: Snapshot, prior: Entry, candidateId: string) {
  const entitlement = partition(scope)
  const candidate = view.entries.find(e => e.id === candidateId)
  // A rejected value for the very same key would otherwise keep the
  // conflict open. Cross-label alternatives may be independent facts.
  if (candidate?.pendingReview && identity(prior) === identity(candidate)) {
    await retire(
      db,
      view,
      { ...candidate, kind: 'ASSERTION', predecessor: candidateId, confirm: false, binding: '' },
      { projectId: scope.projectId, entitlement, id: prior.id },
    )
  }
  await db.projectMemoryRevision.update({
    where: { id: digest('hold', prior.id, candidateId), targetProjectId: scope.projectId, entitlement },
    data: { kind: 'DISMISSED' },
  })
}

export async function reconcile(db: DB, scope: Scope, input: ReviewDecision, view: Snapshot) {
  const { priorId, candidateId } = input
  const prior = view.entries.find(e => e.id === priorId)
  if (!prior?.reviews?.some(r => r.candidateId === candidateId)) throw Error('No pending change')
  const entitlement = partition(scope)
  if (input.choice === 'keep') return dismiss(db, scope, view, prior, candidateId)
  const proposed = prior.reviews.find(
    r => r.candidateId === candidateId && ['RECHECK', 'CAPACITY'].includes(r.relation),
  )?.recovery
  if (proposed && prior.reviews.length === 1) {
    const messages = await chatSources(db, scope.projectId, scope.accountKey, [proposed.sourceId])
    await save(
      db,
      scope,
      {
        ...proposed,
        subject: prior.subject,
        property: prior.property,
        route: prior.route,
        environmentId: prior.environmentId,
        predecessor: prior.id,
        confirm: true,
        kind: 'ASSERTION',
        binding: input.binding,
      },
      { ...view, messages },
    )
    return
  }
  const candidate = view.entries.find(e => e.id === candidateId)
  if (
    !candidate?.pendingReview ||
    candidate.mode !== 'UNKNOWN' ||
    candidate.route !== prior.route ||
    candidate.environmentId !== prior.environmentId ||
    prior.reviews.length !== 1
  )
    throw Error('Review other changes first')
  const messages = await chatSources(db, scope.projectId, scope.accountKey, [candidate.sourceId])
  // This is the one explicit human choice. Both input revisions must still
  // be available and in scope, including outside the recent message picker.
  const decision: Decision = {
    subject: prior.subject,
    property: prior.property,
    kind: 'ASSERTION',
    route: prior.route,
    environmentId: prior.environmentId,
    value: candidate.value,
    sourceId: candidate.sourceId,
    confirm: true,
    predecessor: prior.id,
    binding: input.binding,
  }
  const id = await save(db, scope, decision, { ...view, messages })
  await retire(
    db,
    view,
    { ...decision, subject: candidate.subject, property: candidate.property, predecessor: candidate.id },
    { projectId: scope.projectId, entitlement, id },
  )
  if (identity(prior) !== identity(candidate))
    await db.projectMemoryClaim.update({ where: { revisionId: id }, data: { aliasId: candidate.id } })
}

// The completed pair is visible inside the journal transaction. Bind it to
// the exact reply, eligible source, account and revision before writing. Reconciliation is local to
// the confirmed assertions and their linked sources in this exact scope.
export function commitChatCapture(projectId: string, capture: ChatCapture): CaptureCommit {
  return async (db, replyId) => {
    const { accountKey, sourceId, revision, facts } = capture
    const messages = await chatSources(db, projectId, accountKey, [sourceId], replyId)
    const [message] = messages
    if (message?.id !== sourceId || digest(message.text) !== revision) return
    const scope = { projectId, accountKey }
    const used = await usedSlots(db, { targetProjectId: projectId, entitlement: partition(scope) })
    const view: Snapshot = {
      messages,
      entries: [],
      versions: new Map(),
      limited: false,
      atCapacity: used >= decisionLimit,
    }
    const answers = []
    for (const fact of facts) {
      if (used + answers.length >= decisionLimit) {
        answers.push({ fact })
        continue
      }
      const id = await record(
        db,
        scope,
        { ...fact, sourceId, confirm: false, environmentId: '', predecessor: '', binding: revision },
        view,
      )
      answers.push({ fact, id })
    }
    await linkCorrections(
      db,
      { targetProjectId: projectId, entitlement: partition(scope), route: capture.route },
      accountKey,
      message,
      answers,
    )
  }
}
