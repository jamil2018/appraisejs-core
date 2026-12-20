import { describe, expect, it } from 'vitest'
import { eligibleVerifiedHeading, verifiedHeadingMatch, type VerifiedRun } from './verified-run.ts'
import type { Sample } from './verified-document.ts'

const policy: VerifiedRun = {
  caseId: 'case-1',
  headingScenarioRevisionId: 'revision-1',
  origin: 'https://example.test',
  route: '/',
  kind: 'inspect',
  targetRole: 'heading',
  expected: 'Welcome',
  bindings: { result: 'html > body > main > h1' },
  operations: [
    'browser.navigation.goto',
    'browser.navigation.assertion.assert.url.route.equals',
    'browser.synchronization.wait.for.element.state',
    'browser.assertions.visible',
    'browser.text.assertion.assert.element.equals.text',
  ],
}

const sample: Sample = {
  tree: [
    {
      role: 'heading',
      name: 'Welcome',
      region: 'main',
      inMain: true,
      enabled: true,
      ref: 'n1',
      parent: null,
      locator: 'html > body > main > h1',
    },
  ],
  complete: true,
  limitations: [],
  access: false,
  matches: false,
  hiddenMatches: false,
  visibleResultCount: 0,
  resultSignals: [],
  emptySignals: [],
  fields: [],
  interactions: [],
  links: [],
  documentId: 'doc-1',
}

describe('verified static root heading signal', () => {
  it('requires the exact approved five-operation shape', () => {
    expect(eligibleVerifiedHeading(policy)).toBe(true)
    expect(eligibleVerifiedHeading({ ...policy, operations: policy.operations.slice(0, 4) })).toBe(false)
    expect(
      eligibleVerifiedHeading({ ...policy, operations: [...policy.operations, 'browser.assertions.visible'] }),
    ).toBe(false)
    expect(eligibleVerifiedHeading({ ...policy, operations: [...policy.operations].reverse() })).toBe(false)
    expect(eligibleVerifiedHeading({ ...policy, query: 'Welcome' })).toBe(false)
    expect(eligibleVerifiedHeading({ ...policy, dataRule: {} as VerifiedRun['dataRule'] })).toBe(false)
    expect(eligibleVerifiedHeading({ ...policy, detailRoute: '/detail' })).toBe(false)
    expect(eligibleVerifiedHeading({ ...policy, route: '/other' })).toBe(false)
    expect(eligibleVerifiedHeading({ ...policy, region: 'header' })).toBe(false)
    expect(eligibleVerifiedHeading({ ...policy, headingScenarioRevisionId: undefined })).toBe(false)
  })

  it('accepts only the same visible heading under an explicit main landmark at the exact root URL', () => {
    expect(verifiedHeadingMatch(policy, sample, 'https://example.test/')).toBe(true)
    expect(verifiedHeadingMatch(policy, sample, 'https://example.test/?q=x')).toBe(false)
    expect(verifiedHeadingMatch(policy, { ...sample, complete: false }, 'https://example.test/')).toBe(false)
    expect(verifiedHeadingMatch(policy, { ...sample, access: true }, 'https://example.test/')).toBe(false)
    for (const change of [
      { inMain: false },
      { role: 'text' },
      { name: 'Different' },
      { locator: 'html > body > main > h2' },
      { enabled: false },
    ])
      expect(
        verifiedHeadingMatch(policy, { ...sample, tree: [{ ...sample.tree[0], ...change }] }, 'https://example.test/'),
      ).toBe(false)
    expect(
      verifiedHeadingMatch(
        policy,
        { ...sample, tree: [...sample.tree, { ...sample.tree[0], ref: 'n2' }] },
        'https://example.test/',
      ),
    ).toBe(false)
  })
})
