import { describe, it, expect } from 'vitest'
import { taggedCaseSelection } from './test-run-helpers'

describe('Independent run suite context for selected tags', () => {
  const item = { id: 'case', title: 'Checkout' }
  const plain = { id: 'a', tags: [] }
  const tagged = { id: 'b', tags: [{ id: 'smoke' }] }
  it('resolves a direct case tag in its sole active suite', () => {
    expect(taggedCaseSelection({ ...item, TestSuite: [plain] })).toEqual({ testSuiteId: 'a', testCaseId: 'case' })
  })
  it('uses the selected suite tag to disambiguate a case', () => {
    expect(taggedCaseSelection({ ...item, TestSuite: [plain, tagged] })).toEqual({
      testSuiteId: 'b',
      testCaseId: 'case',
    })
  })
  it('rejects missing and ambiguous contexts before starting execution', () => {
    expect(() => taggedCaseSelection({ ...item, TestSuite: [] })).toThrow(/to a suite/)
    for (const suite of [plain, tagged]) {
      expect(() => taggedCaseSelection({ ...item, TestSuite: [suite, { ...suite, id: 'c' }] })).toThrow(
        /multiple suites/,
      )
    }
  })
})
