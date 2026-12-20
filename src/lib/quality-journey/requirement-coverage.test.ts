import { expect, it } from 'vitest'
import { designPlan } from '@/services/coordinator/journey-design-gates'
import type { DesignProbe } from './designer'
import { coverageCriteria, coverageGaps, missingDesignCoverage, pairedRootHeading } from './requirement-coverage'

it('requires separate root-load and exact heading assertions for the paired Local QA charter', () => {
  const charter = {
    requirements: [
      { requirementId: 'home', statement: 'See the heading “Welcome” after the Local QA home page loads.' },
    ],
    obligations: [
      {
        requirementId: 'home',
        caseType: 'CORE',
        statement: 'Open the Local QA home page.',
        acceptanceSignals: ['The root page loads.', 'The heading “Welcome” appears in the main area.'],
      },
    ],
    acceptanceSignals: ['The root page loads.', 'The heading “Welcome” appears in the main area.'],
  }
  const paired = pairedRootHeading(charter)
  expect(paired).toEqual({ name: 'Welcome', loadIndex: 0, headingIndex: 1 })
  const probe: DesignProbe = {
    id: 'root',
    kind: 'inspect',
    route: '/',
    region: 'main',
    targetRole: 'heading',
    expected: 'Welcome',
    requirementIds: ['home'],
    criterionIndices: [0, 1],
  }
  const steps = [
    { action: 'Open / as a visitor', expected: 'The browser reaches /.' },
    { action: 'Find “Welcome” on the page', expected: '“Welcome” is visible.' },
  ]
  const checks = [
    { criterionIndex: 0, actionStepIndex: 0, assertionStepIndex: 0, wouldFailIf: 'The root document does not load.' },
    { criterionIndex: 1, actionStepIndex: 0, assertionStepIndex: 1, wouldFailIf: 'The main heading does not appear.' },
  ]
  const scenario = { intent: { requirementIds: ['home'], steps, coverageChecks: checks } }
  expect(missingDesignCoverage(charter, [probe])).toBe(false)
  expect(missingDesignCoverage(charter, [probe, probe])).toBe(true)
  expect(missingDesignCoverage(charter, [{ ...probe, requirementIds: ['home', 'other'] }])).toBe(true)
  expect(coverageGaps({ analysis: { content: charter }, scenarios: [scenario] })).toEqual([])
  for (const changed of [
    { ...scenario, intent: { ...scenario.intent, coverageChecks: checks.slice(1) } },
    {
      ...scenario,
      intent: { ...scenario.intent, coverageChecks: [{ ...checks[0], assertionStepIndex: 1 }, checks[1]] },
    },
    {
      ...scenario,
      intent: { ...scenario.intent, coverageChecks: [checks[0], { ...checks[1], wouldFailIf: steps[1].expected }] },
    },
    { ...scenario, intent: { ...scenario.intent, steps: [steps[0]] } },
  ])
    expect(coverageGaps({ analysis: { content: charter }, scenarios: [changed] })).toHaveLength(1)
  for (const wrong of [
    { ...charter, obligations: [{ ...charter.obligations[0], acceptanceSignals: ['The root page loads.'] }] },
    {
      ...charter,
      obligations: [
        {
          ...charter.obligations[0],
          acceptanceSignals: ['The root page loads.', 'The heading “Other” appears in the main area.'],
        },
      ],
    },
    {
      ...charter,
      obligations: [
        {
          ...charter.obligations[0],
          acceptanceSignals: [...charter.obligations[0].acceptanceSignals, 'The About link works.'],
        },
      ],
    },
  ])
    expect(pairedRootHeading(wrong)).toBeUndefined()
})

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

it('requires exact root setup and the approved main heading for page-opening visibility coverage', () => {
  const charter = {
    requirements: [
      { requirementId: 'home', statement: 'Open the home page and confirm its heading reads “Welcome to QA Demo”.' },
    ],
    obligations: [
      {
        requirementId: 'home',
        statement: 'Open the home page at the root path and confirm the heading is shown.',
        acceptanceSignals: ['“Welcome to QA Demo” appears as a heading in the main area.'],
      },
    ],
  }
  const probe: DesignProbe = {
    id: 'heading',
    kind: 'inspect',
    route: '/',
    targetRole: 'heading',
    region: 'main',
    expected: 'Welcome to QA Demo',
    requirementIds: ['home'],
    criterionIndices: [0],
  }
  expect(missingDesignCoverage(charter, [probe])).toBe(false)
  for (const change of [
    { route: '/other' },
    { targetRole: 'link' },
    { region: 'header' },
    { expected: 'Welcome' },
  ] as const)
    expect(missingDesignCoverage(charter, [{ ...probe, ...change }])).toBe(true)
  for (const changed of [
    {
      ...charter,
      requirements: [
        { ...charter.requirements[0], statement: 'Open the home page and confirm its heading reads “Wrong”.' },
      ],
    },
    {
      ...charter,
      obligations: [
        { ...charter.obligations[0], acceptanceSignals: ['“Wrong” appears as a heading in the main area.'] },
      ],
    },
    {
      ...charter,
      obligations: [
        {
          ...charter.obligations[0],
          acceptanceSignals: ['“Welcome to QA Demo” is not visible as a heading in the main area.'],
        },
      ],
    },
    {
      ...charter,
      obligations: [
        {
          ...charter.obligations[0],
          acceptanceSignals: [
            '“Welcome to QA Demo” appears as a heading in the main area and the footer link is visible.',
          ],
        },
      ],
    },
  ])
    expect(missingDesignCoverage(changed, [probe])).toBe(true)
  const scenario = {
    intent: {
      requirementIds: ['home'],
      steps: [
        { action: 'Open / as a visitor', expected: 'The browser reaches /.' },
        { action: 'Find “Welcome to QA Demo” on the page', expected: '“Welcome to QA Demo” is visible.' },
      ],
      coverageChecks: [
        { criterionIndex: 0, actionStepIndex: 1, assertionStepIndex: 1, wouldFailIf: 'The heading text differs.' },
      ],
    },
  }
  expect(coverageGaps({ analysis: { content: charter }, scenarios: [scenario] })).toEqual([])
  for (const steps of [
    scenario.intent.steps.slice(1),
    [{ ...scenario.intent.steps[0], action: 'Open /other as a visitor' }, scenario.intent.steps[1]],
    [scenario.intent.steps[0], { ...scenario.intent.steps[1], expected: '“Wrong” is visible.' }],
  ])
    expect(
      coverageGaps({ analysis: { content: charter }, scenarios: [{ intent: { ...scenario.intent, steps } }] }),
    ).toHaveLength(1)
})

it('credits the exact Local QA main heading after passive root opening', () => {
  const charter = {
    requirements: [
      { requirementId: 'home', statement: 'See the heading “Welcome” after opening the Local QA home page.' },
    ],
    obligations: [
      {
        requirementId: 'home',
        statement: 'Open the Local QA home page and look at the main area.',
        acceptanceSignals: ['The heading “Welcome” appears in the main area.'],
      },
    ],
  }
  const probe: DesignProbe = {
    id: 'heading',
    kind: 'inspect',
    route: '/',
    targetRole: 'heading',
    region: 'main',
    expected: 'Welcome',
    requirementIds: ['home'],
    criterionIndices: [0],
  }
  const scenario = {
    intent: {
      requirementIds: ['home'],
      steps: [
        { action: 'Open / as a visitor', expected: 'The browser reaches /.' },
        { action: 'Find “Welcome” on the page', expected: '“Welcome” is visible.' },
      ],
      coverageChecks: [
        { criterionIndex: 0, actionStepIndex: 1, assertionStepIndex: 1, wouldFailIf: 'The heading text differs.' },
      ],
    },
  }
  expect(missingDesignCoverage(charter, [probe])).toBe(false)
  expect(coverageGaps({ analysis: { content: charter }, scenarios: [scenario] })).toEqual([])
  const generic = JSON.parse(
    JSON.stringify(charter).replaceAll('Local QA home page', 'home page').replaceAll('Welcome', 'Catalog'),
  )
  expect(missingDesignCoverage(generic, [{ ...probe, expected: 'Catalog' }])).toBe(false)
  const inconsistent = JSON.parse(JSON.stringify(charter).replace('Local QA home page', 'home page'))
  expect(missingDesignCoverage(inconsistent, [probe])).toBe(true)
  for (const change of [
    { route: '/other' },
    { targetRole: 'link' as const },
    { region: 'header' as const },
    { expected: 'Wrong' },
  ])
    expect(missingDesignCoverage(charter, [{ ...probe, ...change }])).toBe(true)
  for (const changed of [
    {
      ...charter,
      requirements: [
        { ...charter.requirements[0], statement: 'See the heading “Wrong” after opening the Local QA home page.' },
      ],
    },
    {
      ...charter,
      obligations: [
        { ...charter.obligations[0], acceptanceSignals: ['The heading “Wrong” appears in the main area.'] },
      ],
    },
    {
      ...charter,
      obligations: [
        { ...charter.obligations[0], statement: 'Open the Local QA account page and look at the main area.' },
      ],
    },
    {
      ...charter,
      obligations: [
        {
          ...charter.obligations[0],
          acceptanceSignals: ['The heading “Welcome” appears in the main area and a link is clicked.'],
        },
      ],
    },
  ]) {
    expect(missingDesignCoverage(changed, [probe])).toBe(true)
    expect(coverageGaps({ analysis: { content: changed }, scenarios: [scenario] })).toHaveLength(1)
  }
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
