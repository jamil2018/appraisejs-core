import { describe, expect, it } from 'vitest'
import { eligibleVerifiedLink, verifiedLinkMatch, type VerifiedRun } from './verified-run.ts'
import type { Sample } from './verified-document.ts'

const policy: VerifiedRun = {
  caseId: 'case-1',
  linkScenarioRevisionId: 'revision-1',
  origin: 'https://example.test',
  route: '/',
  kind: 'inspect',
  region: 'main',
  targetRole: 'link',
  expected: 'About',
  bindings: { result: 'html > body > main > a' },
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
      role: 'link',
      name: 'About',
      region: 'main',
      inMain: true,
      plainMainLink: true,
      enabled: true,
      ref: 'n1',
      parent: null,
      locator: 'html > body > main > a',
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

describe('verified passive root link signal', () => {
  it('requires the one approved operation sequence and policy', () => {
    expect(eligibleVerifiedLink(policy)).toBe(true)
    for (const changed of [
      { linkScenarioRevisionId: undefined },
      { headingScenarioRevisionId: 'other' },
      { operations: policy.operations.slice(0, 4) },
      { operations: [...policy.operations, 'browser.mouse.click'] },
      { route: '/other' },
      { region: 'header' as const },
      { targetRole: 'heading' },
      { query: 'About' },
      { fieldName: 'About' },
      { initialQuery: 'About' },
      { pressEnter: true as const },
      { retainQuery: true as const },
      { bindings: { result: policy.bindings.result, field: 'input' } },
      { detailRoute: '/about' },
      { dataRule: {} as VerifiedRun['dataRule'] },
    ])
      expect(eligibleVerifiedLink({ ...policy, ...changed })).toBe(false)
  })
  it('requires complete, unique plain text in the observed root main link', () => {
    expect(verifiedLinkMatch(policy, sample, 'https://example.test/')).toBe(true)
    expect(verifiedLinkMatch(policy, sample, 'https://example.test/?q=x')).toBe(false)
    expect(verifiedLinkMatch(policy, { ...sample, complete: false }, 'https://example.test/')).toBe(false)
    expect(verifiedLinkMatch(policy, { ...sample, access: true }, 'https://example.test/')).toBe(false)
    expect(verifiedLinkMatch(policy, { ...sample, limitations: ['policy'] }, 'https://example.test/')).toBe(false)
    for (const change of [
      { role: 'heading' },
      { name: 'Other' },
      { inMain: false },
      { plainMainLink: undefined },
      { locator: 'main > a:nth-child(2)' },
      { enabled: false },
    ])
      expect(
        verifiedLinkMatch(policy, { ...sample, tree: [{ ...sample.tree[0], ...change }] }, 'https://example.test/'),
      ).toBe(false)
    expect(
      verifiedLinkMatch(
        policy,
        { ...sample, tree: [sample.tree[0], { ...sample.tree[0], ref: 'n2' }] },
        'https://example.test/',
      ),
    ).toBe(false)
    expect(
      verifiedLinkMatch(
        policy,
        { ...sample, tree: [sample.tree[0], { ...sample.tree[0], ref: 'n2', locator: 'main > a:nth-child(2)' }] },
        'https://example.test/',
      ),
    ).toBe(false)
  })
})
