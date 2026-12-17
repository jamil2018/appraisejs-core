import { describe, expect, it } from 'vitest'
import { exploreEvidenceMismatch, isVerifiedExploreEvidenceRejection } from './managed-automator-preparation-rejection'
import { showsPrematureExploreAssertion } from './explore-timing-repair-proof'
import { explorePreparationOperations, exploreWaitOperation } from './explore-preparation-evidence'

const action = 'Inspect the initial unfiltered Explore list'
const report = (error: string, trailing = 'skipped') => [
  {
    elements: [
      {
        steps: [
          { name: 'Open Explore', result: { status: 'passed' } },
          { name: action, result: { status: 'failed', error_message: error } },
          { name: 'Compare inventory', result: { status: trailing } },
        ],
      },
    ],
  },
]
const missing =
  'OperationExecutionError: Locator input "target" for operation "browser.assertions.visible@1" must match exactly one element; found 0.'

describe('Explore timing repair', () => {
  it('recognizes only the sealed absence at the expected source step', () => {
    const check = { action, kind: 'inventory' as const, index: 1 }
    expect(showsPrematureExploreAssertion(report(missing), check)).toBe(true)
    expect(showsPrematureExploreAssertion(report(missing.replace('found 0', 'found 2')), check)).toBe(false)
    expect(showsPrematureExploreAssertion(report(missing, 'passed'), check)).toBe(false)
    expect(showsPrematureExploreAssertion(report(missing), { ...check, action: 'Other action' })).toBe(false)
  })

  it('requires the failure on the selected case when two scenarios share report bytes', () => {
    const check = { action, kind: 'inventory' as const, index: 1, testCaseId: 'inventory' }
    const tagged = (id: string, error: string) => ({ ...report(error)[0].elements[0], tags: [{ name: '@tc_' + id }] })
    const inventory = tagged('inventory', missing)
    const search = tagged('search', 'different error')
    expect(showsPrematureExploreAssertion([{ elements: [search, inventory] }], check)).toBe(true)
    expect(showsPrematureExploreAssertion([{ elements: [search] }, { elements: [inventory] }], check)).toBe(true)
    expect(
      showsPrematureExploreAssertion([{ elements: [inventory, search] }], { ...check, testCaseId: 'search' }),
    ).toBe(false)
    expect(showsPrematureExploreAssertion([{ elements: [inventory, inventory] }], check)).toBe(false)
  })

  it('recognizes only the exact canonical comparison refusal with proven cleanup', () => {
    const marker = {
      stage: 'CANONICAL_SUBMISSION',
      senderCleanupVerified: true,
      canonicalSubmissionStarted: true,
      recoveryEligible: true,
      rejection: { kind: 'CANONICAL', code: 'CONFLICT', message: exploreEvidenceMismatch },
    }
    expect(isVerifiedExploreEvidenceRejection(marker)).toBe(true)
    expect(isVerifiedExploreEvidenceRejection({ ...marker, senderCleanupVerified: false })).toBe(false)
    expect(
      isVerifiedExploreEvidenceRejection({ ...marker, rejection: { ...marker.rejection, message: 'other failure' } }),
    ).toBe(false)
  })

  it('adds waits without weakening or replacing any approved assertion', () => {
    const example = { id: 'a8888888-8888-4888-8888-888888888888', title: 'Example' }
    const evidence = {
      origin: 'https://example.test',
      inventorySource: 'https://source.test',
      example,
      observedAt: new Date(0).toISOString(),
      inventory: [example, { id: 'a7777777-7777-4777-8777-777777777777', title: 'Another' }],
    }
    const original = explorePreparationOperations(evidence)
    const repaired = explorePreparationOperations({ ...evidence, loadingRaceVerified: true })
    for (const kind of ['search', 'inventory'] as const) {
      expect(repaired[kind].map(ops => ops.filter(op => op.operation !== exploreWaitOperation))).toEqual(original[kind])
      expect(repaired[kind].flat().filter(op => op.operation === exploreWaitOperation).length).toBeGreaterThan(0)
    }
    expect(repaired.search[4]?.[0]).toMatchObject({
      operation: exploreWaitOperation,
      state: 'visible',
      css: expect.stringContaining(':not(:has('),
    })
  })
})
