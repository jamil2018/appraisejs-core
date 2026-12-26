import { describe, expect, it } from 'vitest'
import { consolidate, monetaryAssertion, type Evidence } from './facts'

const feature = { id: 'module', name: 'Free shipping' }
const assertion: Evidence = {
  kind: 'User assertion',
  id: 'one',
  scope: 'north',
  feature: feature.name,
  featureId: feature.id,
  subject: 'threshold/USD',
  statement: 'Threshold $50',
  source: 'Chat',
  href: '/conversations/1',
  revision: 'Message 1',
  recordedAt: '2026-01-01',
  freshness: 'Current',
}
const later = { ...assertion, id: 'two', statement: 'Threshold $75', recordedAt: '2026-02-01' }

describe('scoped evidence', () => {
  it('links equivalent threshold statements to the module without accepting questions or ambiguous assignments', () => {
    const initial = monetaryAssertion('Our free shipping threshold is $50.', [feature])
    const correction = monetaryAssertion('Correction, FREE shipping starts at $75.', [feature])
    expect(initial).toMatchObject({ subject: 'threshold/$', correction: false })
    expect(correction).toMatchObject({
      subject: initial?.subject,
      correction: true,
      statement: 'Free shipping threshold $75',
    })
    expect(monetaryAssertion('Free shipping is $25?', [feature])).toBeUndefined()
    expect(monetaryAssertion('Free shipping is $25 or $50.', [feature])).toBeUndefined()
    expect(monetaryAssertion('Free shipping is $25.', [feature, { id: 'other', name: 'Free' }])).toBeUndefined()
  })
  it('retains the original version but excludes it from active context after an explicit correction', () => {
    const [current, history] = consolidate([{ ...later, correction: true }, assertion, assertion])
    expect(current).toMatchObject({
      state: 'Provisional',
      predecessorId: 'one',
      needsReview: true,
      freshness: 'Current',
    })
    expect(history).toMatchObject({ state: 'Superseded', freshness: 'Stale', statement: 'Threshold $50' })
  })
  it('flags incompatible sources without letting recency or repetition confer authority', () => {
    expect(consolidate([assertion, later]).every(row => row.state === 'Disputed' && row.needsReview)).toBe(true)
    expect(consolidate([assertion, { ...assertion, id: 'echo' }]).every(row => row.state === 'Provisional')).toBe(true)
  })
  it('never supersedes a distinct feature, authority or scope', () => {
    const rows = consolidate([
      assertion,
      { ...later, correction: true, scope: 'acme' },
      { ...later, id: 'other', correction: true, featureId: 'refunds' },
      { ...later, id: 'observed', kind: 'Observation', freshness: 'Stale' },
    ])
    expect(rows).toHaveLength(4)
    expect(rows.find(row => row.id === 'one')?.state).toBe('Provisional')
    expect(rows.find(row => row.id === 'observed')).toMatchObject({
      state: 'Established',
      needsReview: true,
      freshness: 'Stale',
    })
  })
})
