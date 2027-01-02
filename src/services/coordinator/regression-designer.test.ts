import { expect, it } from 'vitest'
import { bindRegressions, selectedRegressions } from './regression-designer'

const facts = [{ statement: 'Changing a field sometimes clears its value.', features: ['Profile / Edit'] }]
const scenario = {
  title: 'Keep the selected value',
  action: 'Select a public option and leave the field.',
  expected: 'The selected option remains visible.',
  source: 1,
  transform: 'NONE',
}
function bind(...scenarios: unknown[]) {
  return bindRegressions(JSON.stringify({ scenarios }), facts, ['MATCH'])
}
it('binds evidence from the issued project context, independently from proposed expectations', () => {
  expect(bind(scenario)).toEqual([{ ...scenario, feature: 'Profile / Edit', source: facts[0].statement }])
  expect(bind()).toEqual([])
})
it('does not accept phantom citations, provider-owned evidence, executable fields or unknown input rules', () => {
  for (const invalid of [
    { source: 0 },
    { source: 2 },
    { source: facts[0].statement },
    { evidence: 'passed' },
    { selector: 'button' },
    { transform: 'RUN_SCRIPT' },
    { action: 'Enter password' },
  ]) {
    expect(() => bind({ ...scenario, ...invalid })).toThrow()
  }
})
it('rejects repeated actions, previously covered input rules and duplicate variants', () => {
  expect(() => bind({ ...scenario, transform: 'MATCH' })).toThrow()
  expect(() => bind(scenario, { ...scenario, action: scenario.action.toUpperCase() })).toThrow()
  expect(() =>
    bind({ ...scenario, transform: 'WORD' }, { ...scenario, action: 'Another action', transform: 'WORD' }),
  ).toThrow()
})

it('only accepts transforms for a compatible assignment', () => {
  const input = JSON.stringify({ scenarios: [{ ...scenario, transform: 'WORD' }] })
  expect(() => bindRegressions(input, facts)).toThrow()
  expect(bindRegressions(input, facts, ['MATCH'])[0].transform).toBe('WORD')
})
it('recovers the selected source and action across review without treating other feedback as a proposal', () => {
  const items = bind(scenario)
  const feedback = 'Selected checks\n' + JSON.stringify(items[0])
  expect(selectedRegressions(JSON.stringify({ commandId: 'review-criteria-change:1', feedback }))).toEqual(items)
  expect(selectedRegressions(JSON.stringify({ commandId: 'analysis-revision:2', feedback }))).toEqual([])
  expect(selectedRegressions('not json')).toEqual([])
})
