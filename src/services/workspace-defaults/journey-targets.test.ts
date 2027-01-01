import { expect, it } from 'vitest'
import { hashQualityJourneyRequirement } from '@/lib/quality-journey/requirement-contracts'
import { journeyTargets } from './journey-targets'

const rows = ['other', 'alpha', 'beta'].map(id => ({ id, name: id }))
const requirement = { objective: 'Check basket', environmentIds: ['alpha', 'beta'] }
const revision = { contentJson: JSON.stringify(requirement), contentHash: hashQualityJourneyRequirement(requirement) }
const defaults = { journeyExecutionEnvironmentId: 'beta', journeyExplorationEnvironmentId: 'alpha' }

it('resolves separate reviewed exploration and execution targets without reordering evidence', () => {
  expect(journeyTargets(rows, revision, null, defaults)).toEqual({
    execution: [rows[2], rows[1]],
    discoveryPreference: 'alpha',
  })
  expect(journeyTargets(rows, revision, null, { environmentId: 'other' }).execution).toEqual(rows.slice(1))
  expect(journeyTargets(rows, revision, { environmentId: 'alpha' }, defaults).execution).toEqual([rows[1]])
  expect(journeyTargets(rows, revision, { environmentId: 'missing' }, defaults).execution).toEqual([])
  expect(rows.map(row => row.id)).toEqual(['other', 'alpha', 'beta'])
})
it('ignores defaults without an intact scoped requirement', () => {
  for (const invalid of [null, { ...revision, contentJson: '{' }, { ...revision, contentHash: 'stale' }]) {
    expect(journeyTargets(rows, invalid, null, defaults)).toEqual({ execution: rows, discoveryPreference: undefined })
  }
})
