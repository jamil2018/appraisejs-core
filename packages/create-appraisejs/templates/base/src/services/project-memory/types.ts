export type Source = {
  outcomeRevision?: string
  executionRevision?: string
  observedKey?: string
  journeyId?: string
  kind: 'REQUIREMENT' | 'OBSERVATION' | 'TEST' | 'RESULT'
  sourceId: string
  revision: string
  subject: string
  property: string
  value: string
  environmentId: string
  route: string
  mode: 'DIRECT' | 'DELEGATED' | 'UNKNOWN'
  href: string
  group: string
  recordedAt: Date
}
export type Claim = { subject: string; property: string; value: string; route: string; environmentId: string }
export type ReviewDecision = { priorId: string; candidateId: string; choice: 'keep' | 'replace'; binding: string }
export type Entry = Claim & {
  executionRevision?: string
  successor?: string
  alias?: { subject: string; property: string }
  reviews?: { candidateId: string; relation: string; recovery?: { sourceId: string; value: string } }[]
  pendingReview?: boolean
  shareable: boolean
  preview: string
  id: string
  kind: Source['kind'] | 'ASSERTION' | 'INFERENCE'
  mode: Source['mode']
  sourceId: string
  revision: string
  href: string
  status: 'PROVISIONAL' | 'ESTABLISHED' | 'DISPUTED' | 'SUPERSEDED'
  fresh: boolean
  reason: string
  predecessor: string
  group: string
  recordedAt: string
}
export type View = {
  older?: string
  before?: string
  sourceVersion?: string
  canAsk: boolean
  model?: string
  entries: Entry[]
  messages: { id: string; text: string }[]
  environments: { id: string; name: string }[]
  account: string
  binding: string
  limited: boolean
  atCapacity?: boolean
  partial?: boolean
}
export type Context = { projectId: string; journeyId?: string; conversationId?: string }
export type RequestScope = {
  binding: string
  route: string
  environmentId: string
  ids: string[]
  question: string
  messageId?: string
  model?: string
  planning?: { objective: string; browserGrant: import('@/lib/quality-journey/analysis-browser').AnalysisBrowserGrant }
}
export type Proposal = Claim & { sourceId: string; predecessor: string; kind: 'ASSERTION' | 'INFERENCE' }
export type Decision = Proposal & { confirm: boolean; binding: string }

export function eligibleForScope(entry: Entry, environmentId: string, route: string) {
  if (!entry.shareable || !entry.fresh || entry.status === 'SUPERSEDED') return false
  if (entry.environmentId && entry.environmentId !== environmentId) return false
  if (entry.route) return entry.route === route
  return !route || entry.kind === 'ASSERTION'
}

export function canRecord(view: View, replacing = false) {
  return (!view.atCapacity || replacing) && !view.limited
}
