import { expect, it } from 'vitest'
import { normalizeSuiteSelection } from './test-run-helpers'

const selection = (testCaseIds: string[], runAll = false) => ({ testSuiteId: 'suite', runAll, testCaseIds })
const available = ['case-a', 'case-b']

it('never widens a partial case selection to runAll because IDs repeat', () => {
  expect(() => normalizeSuiteSelection(selection(['case-a', 'case-a']), available)).toThrow(/only once/)
  expect(normalizeSuiteSelection(selection(['case-a', 'case-b']), available)).toEqual(selection(['case-a', 'case-b']))
  expect(normalizeSuiteSelection(selection([], true), available)).toEqual(selection([], true))
})

it('refuses empty and stale partial selections', () => {
  expect(() => normalizeSuiteSelection(selection([]), available)).toThrow(/only once/)
  expect(() => normalizeSuiteSelection(selection(['case-a', 'removed']), available)).toThrow(/no longer available/)
})
