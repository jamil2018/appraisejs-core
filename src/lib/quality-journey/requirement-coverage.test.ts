import { expect, it } from 'vitest'
import { designPlan } from '@/services/coordinator/journey-design-gates'
import type { DesignProbe } from './designer'
import { coverageCriteria, coverageGaps, missingDesignCoverage } from './requirement-coverage'

const content = {
  requirements: [
    { requirementId: 'qty', statement: 'Change the item quantity.' },
    { requirementId: 'discount', statement: 'Apply a coupon.' },
  ],
  obligations: [
    {
      obligationId: 'valid',
      requirementId: 'qty',
      statement: 'Change the quantity to two.',
      acceptanceSignals: ['The cart contains two items.', 'The total doubles.'],
    },
    {
      obligationId: 'invalid',
      requirementId: 'qty',
      statement: 'Enter a negative quantity.',
      acceptanceSignals: ['A validation message appears.'],
    },
    {
      obligationId: 'coupon',
      requirementId: 'discount',
      statement: 'Apply a valid coupon.',
      acceptanceSignals: ['The total includes the discount.'],
    },
  ],
  scope: { included: ['Cart'], excluded: ['Checkout'] },
  acceptanceSignals: ['The total doubles.'],
}
const check = (criterionIndex: number, assertionStepIndex = 1) => ({
  criterionIndex,
  actionStepIndex: 0,
  assertionStepIndex,
  wouldFailIf: 'The recorded total or quantity is incorrect.',
})
const quantity = {
  intent: {
    requirementIds: ['qty'],
    steps: [
      { action: 'Change the quantity to two', expected: 'Quantity accepted' },
      { action: 'Read quantity', expected: '2' },
      { action: 'Check the total', expected: '20.00' },
    ],
    coverageChecks: [check(0), check(1, 2)],
  },
}
const invalid = {
  intent: {
    requirementIds: ['qty'],
    steps: [
      { action: 'Enter -1', expected: 'Invalid quantity' },
      { action: 'Check the error', expected: 'Quantity must be positive' },
    ],
    coverageChecks: [check(2)],
  },
}
const coupon = {
  intent: {
    requirementIds: ['discount'],
    steps: [
      { action: 'Apply SAVE10', expected: 'Coupon applied' },
      { action: 'Read total', expected: '18.00' },
    ],
    coverageChecks: [check(3)],
  },
}
const review = (...scenarios: Parameters<typeof coverageGaps>[0]['scenarios']) =>
  coverageGaps({ analysis: { content }, scenarios })

it('requires every outcome and negative case even when all requirement IDs are represented', () => {
  expect(coverageCriteria(content)).toHaveLength(4)
  expect(review(quantity, coupon)).toMatchObject([
    { requirementId: 'qty', reason: expect.stringContaining('validation message') },
  ])
  expect(
    review({ ...quantity, intent: { ...quantity.intent, coverageChecks: [check(0)] } }, invalid, coupon),
  ).toMatchObject([{ requirementId: 'qty', reason: expect.stringContaining('total doubles') }])
  expect(review(quantity, invalid, coupon)).toEqual([])
})
it('does not trust IDs, plausible titles, a different feature, repeated claims, or setup steps', () => {
  for (const intent of [
    { ...coupon.intent, title: 'Apply a coupon', coverageChecks: undefined },
    { ...coupon.intent, coverageChecks: [check(1)] },
    { ...coupon.intent, coverageChecks: [check(3), check(3)] },
    { ...coupon.intent, coverageChecks: [check(3, 50)] },
    { ...coupon.intent, coverageChecks: [{ ...check(3, 0), actionStepIndex: 1 }] },
    {
      ...coupon.intent,
      steps: [coupon.intent.steps[0], { action: 'Find “Checkout” on the page', expected: '“Checkout” is visible.' }],
    },
    {
      ...coupon.intent,
      steps: [coupon.intent.steps[0], { action: 'Navigate to environment base URL', expected: 'Environment is open' }],
    },
    { ...coupon.intent, steps: [coupon.intent.steps[0], { action: 'Assert URL route equals', expected: '/checkout' }] },
  ])
    expect(review(quantity, invalid, { intent })).toMatchObject([{ requirementId: 'discount' }])
  expect(review(quantity, invalid, coupon, { intent: { requirementIds: ['discount'] } })).toHaveLength(1)
})
it('refuses active checks attached to a different feature and credits only genuine visibility claims', () => {
  const charter = { requirements: [{ requirementId: 'help', statement: 'The Help link is visible.' }] }
  const probe = { id: 'help', kind: 'inspect' as const, route: '/', expected: 'Help', requirementIds: ['help'] }
  expect(missingDesignCoverage(charter, [probe])).toBe(false)
  expect(missingDesignCoverage(charter, [{ ...probe, kind: 'search', query: 'Help' }])).toBe(true)
  expect(review(quantity, invalid, coupon)).toEqual([])
  expect(
    coverageGaps({
      analysis: { content: { ...content, acceptanceSignals: ['The item count persists after reloading.'] } },
      scenarios: [quantity, invalid, coupon],
    })[0]?.reason,
  ).toContain('persists')
})

it('rejects collapsed and duplicated cart behaviors but keeps assertions for one case together', () => {
  const analysis = {
    content: {
      ...content,
      obligations: content.obligations.map(o => ({
        ...o,
        caseType: o.obligationId === 'invalid' ? 'NEGATIVE' : 'CORE',
      })),
    },
  }
  expect(coverageGaps({ analysis, scenarios: [quantity, invalid, coupon] })).toEqual([])
  const collapsed = { intent: { ...quantity.intent, coverageChecks: [check(0), check(1, 2), check(2)] } }
  const duplicate = { intent: { ...invalid.intent, steps: quantity.intent.steps } }
  for (const scenarios of [
    [collapsed, coupon],
    [quantity, duplicate, coupon],
  ])
    expect(coverageGaps({ analysis, scenarios })).toMatchObject([{ requirementId: 'qty' }])
})

it('checks the exact approved interaction, input and newly visible signal at planning and scenario review', () => {
  const content = {
    requirements: [{ requirementId: 'catalog', statement: 'Filter the catalog by title.' }],
    obligations: [
      {
        requirementId: 'catalog',
        statement: 'Type “Birch” into “Filter products” in the main area.',
        acceptanceSignals: ['“Birch table” appears.'],
      },
    ],
  }
  const probe = {
    id: 'filter',
    kind: 'type' as const,
    fieldName: 'Filter products',
    targetRole: 'textbox' as const,
    region: 'main' as const,
    query: 'Birch',
    route: '/',
    expected: 'Birch table',
    criterionIndices: [0],
    requirementIds: ['catalog'],
  }
  expect(missingDesignCoverage(content, [probe])).toBe(false)
  for (const change of [
    { fieldName: 'Help' },
    { expected: 'Pine desk' },
    { query: 'Ash' },
    { targetRole: 'button' as const },
    { region: 'header' as const },
    { criterionIndices: undefined },
    { criterionIndices: [1] },
    { kind: 'inspect' as const, query: undefined, expected: 'Filter products' },
    { pressEnter: true as const },
  ])
    expect(missingDesignCoverage(content, [{ ...probe, ...change }])).toBe(true)
  expect(missingDesignCoverage(content, [probe, probe])).toBe(true)
  const step = { action: 'Type “Birch” in “Filter products”', expected: '“Birch table” is visible.' }
  const review = (change: Partial<typeof step>) =>
    coverageGaps({
      analysis: { content },
      scenarios: [
        { intent: { requirementIds: ['catalog'], steps: [{ ...step, ...change }], coverageChecks: [check(0, 0)] } },
      ],
    })
  expect(review({})).toEqual([])
  for (const change of [
    { action: 'Find “Filter products” on the page' },
    { action: 'Click “Birch”' },
    { action: 'Type “Ash” in “Filter products”' },
    { expected: '“Pine desk” is visible.' },
  ])
    expect(review(change)).toHaveLength(1)
})

it('rejects vague, unchanged, echoed or sensitive interaction examples even if a probe repeats the same text', () => {
  for (const [fieldName, query, expected] of [
    ['Filter', 'Ash', 'Filter'],
    ['Filter', 'Ash', 'Ash'],
    ['Filter', 'Ash', 'The expected result'],
    ['Filter', 'Ash', 'Works as expected'],
    ['Password', 'Ash', 'All items'],
    ['Filter', 'secret', 'All items'],
  ]) {
    const content = {
      requirements: [{ requirementId: 'r', statement: 'Find an item.' }],
      obligations: [
        {
          requirementId: 'r',
          statement: 'Type “' + query + '” into “' + fieldName + '”.',
          acceptanceSignals: ['“' + expected + '” appears.'],
        },
      ],
    }
    expect(
      missingDesignCoverage(content, [
        {
          id: 'probe',
          route: '/',
          requirementIds: ['r'],
          criterionIndices: [0],
          kind: 'type',
          fieldName,
          targetRole: 'textbox',
          region: 'main',
          query,
          expected,
        },
      ]),
    ).toBe(true)
  }
})

const searches: [Partial<DesignProbe>, string, string][] = [
  [
    { kind: 'fill', query: 'Birch' },
    'fill the main search field “Catalog” with “Birch”.',
    'The visible field contains “Birch” without signing in.',
  ],
  [
    { kind: 'blank', expected: 'All items' },
    'submit the main search field “Catalog” blank.',
    '“All items” is visible and the field remains usable.',
  ],
  [
    { kind: 'empty', query: 'Ash', expected: 'Nothing found' },
    'submit the main search field “Catalog” with “Ash”.',
    '“Nothing found” is visible and no unrelated results appear.',
  ],
  [
    { kind: 'detail', query: 'Oak', expected: 'Oak desk', detailRoute: '/desk' },
    'submit the main search field “Catalog” with “Oak” and open “Oak desk”.',
    'The detail page at /desk shows “Oak desk”.',
  ],
]
it.each(searches)(
  'binds explicit search actions to their approved field, route, value and sealed result (%j)',
  (example, action, outcome) => {
    const probe: DesignProbe = {
      id: 'catalog',
      kind: 'search',
      route: '/shop',
      region: 'main',
      fieldName: 'Catalog',
      criterionIndices: [0],
      requirementIds: ['items'],
      ...example,
    }
    const requirement = { requirementId: 'items', statement: 'On /shop, ' + action }
    const content = {
      requirements: [requirement],
      obligations: [{ ...requirement, acceptanceSignals: [outcome] }],
      scope: { included: ['/shop', '/desk'], excluded: ['Account'] },
    }
    expect(missingDesignCoverage(content, [probe])).toBe(false)
    expect(missingDesignCoverage(content, [])).toBe(true)
    expect(missingDesignCoverage(content, [probe, { ...probe, id: 'extra', requirementIds: ['other'] }])).toBe(true)
    expect(
      missingDesignCoverage({ ...content, requirements: [{ ...requirement, statement: 'View unrelated content.' }] }, [
        probe,
      ]),
    ).toBe(true)
    expect(
      missingDesignCoverage(
        { ...content, obligations: [{ ...requirement, acceptanceSignals: ['Another outcome.'] }] },
        [probe],
      ),
    ).toBe(true)
    expect(
      missingDesignCoverage({ ...content, obligations: [...content.obligations, ...content.obligations] }, [probe]),
    ).toBe(true)
    expect(missingDesignCoverage({ ...content, scope: { included: ['/shop'], excluded: [] } }, [probe])).toBe(
      example.kind === 'detail',
    )
    expect(missingDesignCoverage(content, [probe, { ...probe, id: 'duplicate' }])).toBe(true)
    expect(missingDesignCoverage({ ...content, scope: { ...content.scope, excluded: ['Catalog'] } }, [probe])).toBe(
      true,
    )
    expect(missingDesignCoverage({ ...content, scope: { ...content.scope, included: [] } }, [probe])).toBe(true)
    for (const change of [
      { fieldName: 'Products' },
      { route: '/desk' },
      { region: 'header' as const },
      { query: 'Cedar' },
      { query: probe.query ? undefined : 'Pine' },
      { kind: 'search' as const },
      { detailRoute: '/chair' },
      { expected: 'Something else' },
      { criterionIndices: [1] },
      { criterionIndices: undefined },
      { pressEnter: true as const },
      { retainQuery: true as const },
    ])
      expect(missingDesignCoverage(content, [{ ...probe, ...change }])).toBe(true)
    const { intent } = designPlan('https://fixture.invalid', {
      probe,
      id: 'verify',
      observationId: 'observation',
      claimRevisionId: 'claim',
      evidenceHash: 'hash',
      bindings: {
        field: 'main input',
        submit: 'button',
        link: 'a',
        result: 'h1',
        emptyResults: 'li',
        usable: 'main input',
      },
    })
    const verify = (steps: typeof intent.steps, actionStepIndex = 1, charter = content) =>
      coverageGaps({
        analysis: { content: charter },
        scenarios: [
          { intent: { ...intent, steps, coverageChecks: [{ ...check(0, steps.length - 1), actionStepIndex }] } },
        ],
      })
    expect(verify(intent.steps)).toEqual([])
    for (const changed of [
      {
        ...content,
        scope: {
          ...content.scope,
          included: [...content.scope.included, 'Press Enter and check the query remains visible'],
        },
      },
      { ...content, obligations: [{ ...content.obligations[0], caseType: 'STATE' }] },
      { ...content, obligations: [{ ...content.obligations[0], statement: 'Search Catalog for matching results.' }] },
    ]) {
      expect(missingDesignCoverage(changed, [probe])).toBe(true)
      expect(verify(intent.steps, 1, changed)).toHaveLength(1)
    }
    expect(verify(intent.steps, 0)).toHaveLength(1)
    expect(verify(intent.steps.slice(0, -1))).toHaveLength(1)
    for (const index of intent.steps.keys())
      for (const key of ['action', 'expected']) {
        expect(
          verify(intent.steps.map((s, i) => (i === index ? { ...s, [key]: 'A different search result.' } : s))),
        ).toHaveLength(1)
      }
  },
)

it('keeps explicit search input separate from passive controls in a mixed interaction plan', () => {
  const [example, action, outcome] = searches[0]
  const fill = { requirementId: 'field', statement: 'On /shop, ' + action }
  const click = { requirementId: 'help', statement: 'Click “Help” in the main area.' }
  const charter = {
    requirements: [fill, click],
    obligations: [
      { ...fill, acceptanceSignals: [outcome] },
      { ...click, acceptanceSignals: ['“Contact us” appears.'] },
    ],
    scope: { included: ['/shop'], excluded: [] },
  }
  const field = {
    id: 'field',
    requirementIds: ['field'],
    criterionIndices: [0],
    route: '/shop',
    region: 'main' as const,
  }
  const button: DesignProbe = {
    id: 'help',
    requirementIds: ['help'],
    criterionIndices: [1],
    route: '/shop',
    region: 'main',
    fieldName: 'Help',
    kind: 'activate',
    targetRole: 'button',
    expected: 'Contact us',
  }
  expect(missingDesignCoverage(charter, [button, { ...field, kind: 'fill', fieldName: 'Catalog', ...example }])).toBe(
    false,
  )
  expect(
    missingDesignCoverage(charter, [
      button,
      { ...field, kind: 'inspect', targetRole: 'searchbox', expected: 'Catalog' },
    ]),
  ).toBe(true)
})

it('credits a criterion that names a page only when the check opens that page', () => {
  const click = { requirementId: 'cart', statement: 'On /products, click “View cart”.' }
  const charter = { requirements: [click], obligations: [{ ...click, acceptanceSignals: ['“Your cart” appears.'] }] }
  const probe: DesignProbe = {
    id: 'cart',
    requirementIds: ['cart'],
    criterionIndices: [0],
    route: '/products',
    region: 'main',
    fieldName: 'View cart',
    kind: 'activate',
    targetRole: 'link',
    expected: 'Your cart',
  }
  expect(missingDesignCoverage(charter, [probe])).toBe(false)
  expect(missingDesignCoverage(charter, [{ ...probe, route: '/sale' }])).toBe(true)

  const scenario = (page: string) => ({
    intent: {
      requirementIds: ['cart'],
      steps: [
        { action: `Open ${page} as a visitor`, expected: 'The page opens.' },
        { action: 'Click “View cart”', expected: '“Your cart” is visible.' },
      ],
      coverageChecks: [
        { criterionIndex: 0, actionStepIndex: 1, assertionStepIndex: 1, wouldFailIf: 'The cart does not open.' },
      ],
    },
  })
  expect(coverageGaps({ analysis: { content: charter }, scenarios: [scenario('/products')] })).toEqual([])
  expect(coverageGaps({ analysis: { content: charter }, scenarios: [scenario('/sale')] })).toHaveLength(1)
})
