import type { Feature, MemoryFact } from './types'

// Stable IDs come from the source, never from a model. Subject identifies versions of the same
// property. Scope, authority and feature must match before comparing or superseding two sources.
export type Evidence = Omit<MemoryFact, 'state' | 'needsReview'> & {
  featureId: string
  subject: string
  scope: string
  correction?: boolean
  disputed?: boolean
}

const normalized = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim()

// Narrow pilot extractor for a named module's monetary properties. Accept one declarative
// assignment only. Do not index entire user messages, tool responses, questions or agent text.
export function monetaryAssertion(text: string, features: Feature[]) {
  if (text.length > 240) return
  const parsed =
    /^(?:(correction|update)[,:] +)?(?:our |the )?([\p{L}][\p{L} -]{1,120}?) *( is now | is | starts at |:|=) *([$£€])([0-9]{1,8}(?:\.[0-9]{1,2})?)\.?$/u.exec(
      normalized(text),
    )
  if (!parsed) return
  const [, correction, label, verb, currency, amount] = parsed
  const matches = features.filter(f => label === normalized(f.name) || label.startsWith(normalized(f.name) + ' '))
  if (matches.length !== 1) return
  const feature = matches[0]
  const property =
    label.slice(normalized(feature.name).length).trim() || (verb.trim() === 'starts at' ? 'threshold' : '')
  const value = currency + Number(amount)
  return {
    feature,
    subject: [property, currency].join('/'),
    statement: [feature.name, property, value].filter(Boolean).join(' '),
    correction: Boolean(correction),
  }
}

function versionKey(row: Evidence) {
  return JSON.stringify([row.scope, row.kind, row.featureId, row.subject])
}

function toFact(row: Evidence): MemoryFact {
  const { disputed, ...fact } = row
  const provisional = fact.kind === 'User assertion'
  return {
    id: fact.id,
    kind: fact.kind,
    feature: fact.feature,
    statement: fact.statement,
    source: fact.source,
    href: fact.href,
    revision: fact.revision,
    recordedAt: fact.recordedAt,
    freshness: fact.freshness,
    environment: fact.environment,
    state: disputed ? 'Disputed' : provisional ? 'Provisional' : 'Established',
    needsReview: Boolean(disputed) || provisional || fact.freshness === 'Stale' || fact.kind === 'Observation',
  }
}

function version(facts: MemoryFact[], row: Evidence) {
  const next = toFact(row)
  const active = facts.filter(fact => fact.state !== 'Superseded')
  if (row.correction && active.length) {
    next.predecessorId = active.at(-1)!.id
    for (const prior of active) {
      prior.state = 'Superseded'
      prior.freshness = 'Stale'
      prior.needsReview = true
    }
  } else if (active.some(prior => prior.statement !== row.statement || prior.state === 'Disputed')) {
    for (const conflict of [...active, next]) {
      conflict.state = 'Disputed'
      conflict.needsReview = true
    }
  }
  facts.push(next)
}

export function consolidate(evidence: Evidence[]) {
  const subjects = new Map<string, MemoryFact[]>()
  const seen = new Set<string>()
  for (const row of [...evidence].sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))) {
    if (seen.has(row.id)) continue
    seen.add(row.id)
    const key = versionKey(row)
    const facts = subjects.get(key) ?? []
    version(facts, row)
    subjects.set(key, facts)
  }
  return [...subjects.values()].flat().sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))
}
