import { expect, it } from 'vitest'
import { rankMemory } from './ranking'
import { eligibleForScope, type Entry } from './types'

const stub: Entry = {
  id: 'item',
  group: 'group',
  sourceId: 'artifact',
  revision: 'v1',
  subject: '',
  property: '',
  value: '',
  href: '',
  environmentId: 'staging',
  route: '/staff',
  fresh: true,
  status: 'PROVISIONAL',
  kind: 'ASSERTION',
  mode: 'UNKNOWN',
  shareable: true,
  preview: '',
  reason: '',
  predecessor: '',
  recordedAt: '',
}
const sources = [
  { ...stub, id: 'account', subject: 'Single sign-on', property: 'Eligibility', value: 'Staff with verified accounts' },
  { ...stub, id: 'digest', subject: 'Scheduled reports', property: 'Retention', value: 'Thirty days' },
  { ...stub, id: 'event', subject: 'Press pass', property: 'Valid dates', value: 'Weekend' },
  { ...stub, id: 'file', subject: 'Download', property: 'Format', value: 'Weekly summaries in PDF' },
  {
    ...stub,
    id: 'grant',
    subject: 'Member roles',
    property: 'Access',
    value: 'Only editors may publish',
    alias: { subject: 'PublicationGate', property: 'Entitlement' },
  },
  { ...stub, id: 'archive', subject: 'Collections', property: 'Visibility', value: 'Archived lists are hidden' },
]
// Expected top result or abstention. A human paraphrase with no lexical or
// reviewed identity link remains a measured miss, not a semantic claim.
const cases = [
  ['Single sign-on', 'account'],
  ['SSO eligibility', 'account'],
  ['report retention', 'digest'],
  ['PDF summaries', 'file'],
  ['PublicationGate', 'grant'],
  ['publication gate', 'grant'],
  ['archived collections', 'archive'],
  ['Who may publish', 'grant'],
  ['How long do recurring exports survive', 'digest'],
  ['scheduledReport', 'digest'],
  ['press passes', 'event'],
  ['payment terms', ''],
  ['luggage allowance', ''],
]
it('compares ranked top hits with literal filtering after excluding stale and out-of-scope records', () => {
  const corpus = [
    ...sources.map(s => ({ ...s, id: 'wrong', route: '/public' })),
    ...sources.map(s => ({ ...s, id: 'old', fresh: false })),
    ...sources.map(s => ({ ...s, id: 'other', environmentId: 'preview' })),
    ...sources,
  ]
  const valid = corpus.filter(e => eligibleForScope(e, 'staging', '/staff'))
  expect(valid).toEqual(sources)
  const ranked = cases.map(([query]) => rankMemory(valid, query, true)[0]?.id ?? '')
  const literal = cases.map(
    ([q]) =>
      valid.find(e =>
        [e.subject, e.property, e.value, e.route, e.id].some(f => f.toLowerCase().includes(q.toLowerCase())),
      )?.id ?? '',
  )
  expect(literal.filter(Boolean)).toEqual(['account'])
  expect(ranked).toEqual(cases.map(([, id], i) => (i === 8 ? '' : id)))
})
