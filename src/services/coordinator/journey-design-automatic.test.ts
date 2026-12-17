import { describe, expect, it } from 'vitest'
import { designPlan } from './journey-design-gates'
import { coverageGaps, missingDesignCoverage } from '@/lib/quality-journey/requirement-coverage'
import { ambiguousTargets, automaticChecks, searchDesign } from './journey-design-automatic'
import { sensitiveBrief, sensitivePage } from './analysis-browser-grant'

const origin = 'https://example.test'
const env = [{ id: 'env', origin }]
const requirements = [
  { id: 'a', label: 'Search posts is visible in the header' },
  { id: 'b', label: 'Search posts field is enabled' },
]
const search = { role: 'searchbox', region: 'header', enabled: true, name: 'Search posts' }
const page = { path: '/', observed: true, controls: [{ ...search, role: 'link', name: 'Explore' }, search] }
const preview = { environmentId: 'env', origin, pages: [page], recheck: true as const }
it('plans one passive check for a shared field on an approved observed route', () => {
  const plan = automaticChecks(preview, ['/'], env, requirements)
  expect(plan).toMatchObject({
    allowSearch: false,
    useStartGrant: true,
    loadResources: true,
    probes: [
      {
        kind: 'inspect',
        targetRole: 'searchbox',
        expected: 'Search posts',
        region: 'header',
        requirementIds: ['a', 'b'],
      },
    ],
  })
  expect(automaticChecks(preview, ['/other'], env, requirements)).toBeUndefined()
  expect(automaticChecks({ ...preview, recheck: undefined }, ['/'], env, requirements)).toBeUndefined()
  expect(automaticChecks(preview, ['/'], [{ id: 'wrong', origin }], requirements)).toBeUndefined()
  expect(automaticChecks(preview, ['/'], env, [{ id: 'unrelated', label: 'Edit inventory' }])).toBeUndefined()
  for (const controls of [[search, search], [{ ...search, enabled: false }], [{ ...search, name: 'secret token' }]])
    expect(automaticChecks({ ...preview, pages: [{ ...page, controls }] }, ['/'], env, requirements)).toBeUndefined()
})
it('recognizes private path segments without classifying ordinary public pages as sensitive', () => {
  expect(sensitiveBrief('Show my order history')).toBe(true)
  expect(sensitiveBrief('Search for posts')).toBe(false)
  for (const path of ['/userSettings', '/orders/1', '/admin', '/billing', '/patient-records', '/sign-in', '/inbox'])
    expect(sensitivePage(origin, path)).toBe(true)
  for (const path of ['/', '/inventory', '/explore', '/search']) expect(sensitivePage(origin, path)).toBe(false)
})

it('binds matching and no-match outcomes to the approved search, never Explore or field visibility', () => {
  const content = {
    requirements: [{ requirementId: 'a', statement: 'Find posts by using the app search feature.' }],
    scope: { included: [], excluded: ['Explore and other non-search header actions.'] },
    obligations: [
      {
        requirementId: 'a',
        statement: 'Enter a matching term in Search posts in the header and press Enter.',
        acceptanceSignals: ['A list of matching posts appears.', 'The typed term remains visible in Search posts.'],
      },
      {
        requirementId: 'a',
        statement: 'Search posts with a no-match term.',
        acceptanceSignals: ['A message that no posts match appears.'],
      },
    ],
  }
  expect(
    automaticChecks(preview, ['/'], env, [{ id: 'a', label: content.requirements[0].statement }], content),
  ).toBeUndefined()
  const unrelated = { kind: 'inspect' as const, expected: 'Explore', id: 'inspect', route: '/', requirementIds: ['a'] }
  expect(missingDesignCoverage(content, [unrelated])).toBe(true)
  expect(missingDesignCoverage(content, [{ ...unrelated, expected: 'Search posts', targetRole: 'searchbox' }])).toBe(
    true,
  )
  const request = searchDesign(preview, ['/'], env, content)!
  expect(request.request).toMatchObject({ label: 'Search posts', match: true, empty: true })
  const match = { query: 'Apricot', expected: 'Apricot Jam' }
  const empty = { query: 'zzfixture', expected: 'No posts found' }
  expect(request.authorize({ type: 'searchExamples', match })).toBeUndefined()
  expect(request.authorize({ type: 'searchExamples', match, empty: match })).toBeUndefined()
  expect(request.authorize({ type: 'searchExamples', match: { ...match, expected: 'Explore' }, empty })).toBeUndefined()
  const plan = request.authorize({ type: 'searchExamples', match, empty })!
  expect(plan.probes.map(p => p.kind)).toEqual(['search', 'empty'])
  const scenarios = plan.probes.map(probe =>
    designPlan(origin, {
      probe,
      id: 'check',
      claimRevisionId: 'claim',
      observationId: 'observation',
      evidenceHash: 'hash',
      bindings: { field: 'input', result: 'a', emptyResults: 'li' },
    }),
  )
  expect(scenarios[0].operations.flat()).toContain('browser.keyboard.press.key.on.element')
  expect(scenarios[1].operations.flat()).toContain('browser.element.property.assertion.assert.element.count')
  expect(coverageGaps({ analysis: { content }, scenarios: scenarios.slice(0, 1) })).toMatchObject([
    { reason: 'No verified check for a search with no matches.' },
  ])
  const reviewed = scenarios.map(({ intent }, index) => ({
    intent: {
      ...intent,
      coverageChecks: (index ? [2] : [0, 1]).map(criterionIndex => ({
        criterionIndex,
        actionStepIndex: 1,
        assertionStepIndex: 2,
        wouldFailIf: 'Submission did not return the expected posts or message.',
      })),
    },
  }))
  expect(coverageGaps({ analysis: { content }, scenarios: reviewed })).toEqual([])
})

it('declines unrelated fields and passive substitutes for other interactions', () => {
  const content = { requirements: [{ requirementId: 'a', statement: 'Search posts in the header' }] }
  expect(
    searchDesign(
      { ...preview, pages: [{ ...page, controls: [{ ...search, name: 'Search users' }] }] },
      ['/'],
      env,
      content,
    ),
  ).toBeUndefined()
  expect(automaticChecks(preview, ['/'], env, [{ id: 'a', label: 'Click Explore and create a post' }])).toBeUndefined()
})

it('plans separate control checks under the same non-search requirement', () => {
  const controls = ['Catalog', 'Filter'].map(name => ({ ...search, name, role: 'button' }))
  const statement = 'Catalog and Filter controls are visible'
  const obligations = controls.map(({ name }, i) => ({
    caseType: 'CORE',
    obligationId: String(i),
    requirementId: 'a',
    statement: name + ' is visible',
    acceptanceSignals: [name + ' is visible'],
  }))
  const plan = automaticChecks(
    { ...preview, pages: [{ ...page, controls }] },
    ['/'],
    env,
    [{ id: 'a', label: statement }],
    { requirements: [{ requirementId: 'a', statement }], obligations },
  )
  expect(plan?.probes.map(p => p.expected)).toEqual(['Catalog', 'Filter'])
})

it('reuses a shared header on the starting page when additional navigation pages were observed', () => {
  const plan = searchDesign({ ...preview, pages: [page, { ...page, path: '/catalog' }] }, ['/', '/catalog'], env, {
    requirements: [{ requirementId: 'a', statement: 'Search posts for matching results' }],
  })
  expect(plan?.request.page).toBe(origin + '/')
})

it('uses catalog data outside search and requires real evidence for actions', () => {
  const examples = [{ title: 'Cedar Desk', role: 'heading' as const }]
  const catalog = { ...preview, pages: [{ ...page, controls: [], examples }] }
  const visible = [{ id: 'a', label: 'The product Cedar Desk is visible.' }]
  expect(automaticChecks(catalog, ['/'], env, visible)?.probes).toMatchObject([
    { kind: 'inspect', expected: 'Cedar Desk', targetRole: 'heading' },
  ])
  expect(
    automaticChecks(catalog, ['/'], env, [{ id: 'a', label: 'Click Cedar Desk and add it to the basket.' }]),
  ).toBeUndefined()
  expect(
    automaticChecks({ ...catalog, pages: [{ ...catalog.pages[0], access: 'PROJECT_SESSION' }] }, ['/'], env, visible),
  ).toBeUndefined()
})

it('discovers public inventory examples without a post instruction, excluding private pages and fixed terms', () => {
  const shop = { ...page, controls: [{ ...search, name: 'Search products' }] }
  const choose = (statement: string, candidate: typeof shop & { access?: 'PROJECT_SESSION' } = shop) =>
    searchDesign({ ...preview, pages: [candidate] }, [candidate.path], env, {
      requirements: [{ requirementId: 'a', statement }],
    })
  const statement = 'Search products and return matching products'
  const plan = choose(statement)?.fromContentExamples([{ role: 'heading', title: 'Cedar Desk' }])
  expect(plan?.probes).toMatchObject([{ kind: 'search', expected: 'Cedar Desk', query: 'Cedar Desk' }])
  expect(choose(statement, { ...shop, access: 'PROJECT_SESSION' })?.source).toBeUndefined()
  expect(choose(statement, { ...shop, path: '/accounts' })?.source).toBeUndefined()
  expect(choose('Search products for the literal "Birch"')?.source).toBeUndefined()
})

it('binds independent ordinary interactions and passive checks to the corresponding observed controls', () => {
  const cases = [
    ['Catalog is visible.', 'Catalog is visible.', 'Catalog', 'heading', 'main'],
    ['Click “Latest” in the main area.', '“Newest stories” appears.', 'Latest', 'button', 'main'],
    ['Click Next page.', 'Page 2 is visible.', 'Next page', 'button', 'main'],
    ['Click "Menu" in the header.', '"Categories" appears.', 'Menu', 'button', 'header'],
    ['Click “Help”.', '“Frequently asked questions” appears.', 'Help', 'link', 'header'],
    [
      'Type “Cedar” into “Filter products” in the main area.',
      '“Cedar Desk” appears.',
      'Filter products',
      'textbox',
      'main',
    ],
  ]
  const controls = cases.map(([, , name, role, region]) => ({ name, role, region, enabled: true }))
  const requirements = [
    { id: 'a', label: 'Browse the catalog' },
    { id: 'b', label: 'Navigate and filter products' },
  ]
  const content = {
    requirements: requirements.map(({ id, label }) => ({ requirementId: id, statement: label })),
    obligations: cases.map(([statement, outcome], i) => ({
      obligationId: String(i),
      caseType: 'CORE',
      requirementId: i < 3 ? 'a' : 'b',
      statement,
      acceptanceSignals: [outcome],
    })),
  }
  const plan = automaticChecks({ ...preview, pages: [{ ...page, controls }] }, ['/'], env, requirements, content)!
  expect(plan).toMatchObject({ useStartGrant: true, allowSearch: false, loadResources: true })
  expect(plan.probes.map(p => p.kind)).toEqual(['inspect', 'activate', 'activate', 'activate', 'activate', 'type'])
  expect(plan.probes[4]).toMatchObject({
    fieldName: 'Help',
    targetRole: 'link',
    region: 'header',
    criterionIndices: [4],
  })
  expect(plan.probes[5]).toMatchObject({ query: 'Cedar', fieldName: 'Filter products', expected: 'Cedar Desk' })
  expect(missingDesignCoverage(content, plan.probes)).toBe(false)
  const scenarios = plan.probes.map((probe, i) => {
    const { intent } = designPlan(origin, {
      probe,
      id: 'check',
      claimRevisionId: 'claim',
      observationId: 'observation',
      evidenceHash: 'hash',
      bindings: { field: '#control', result: '#signal' },
    })
    return {
      intent: {
        ...intent,
        coverageChecks: [
          {
            criterionIndex: i,
            actionStepIndex: 1,
            assertionStepIndex: 1,
            wouldFailIf: 'The control did not show the approved text.',
          },
        ],
      },
    }
  })
  expect(coverageGaps({ analysis: { content }, scenarios })).toEqual([])
  expect(coverageGaps({ analysis: { content }, scenarios: scenarios.slice(0, -1) })).toMatchObject([
    { requirementId: 'b' },
  ])
  for (const [claimed, actual] of [
    [0, 1],
    [1, 0],
  ]) {
    const probes = [...plan.probes]
    probes[claimed] = { ...probes[actual], criterionIndices: [claimed] }
    expect(missingDesignCoverage(content, probes)).toBe(true)
    const forged = [...scenarios]
    forged[claimed] = { intent: { ...scenarios[claimed].intent, steps: scenarios[actual].intent.steps } }
    expect(coverageGaps({ analysis: { content }, scenarios: forged })).toMatchObject([{ requirementId: 'a' }])
  }
})

it('never chooses a nearby, ambiguous, excluded or disabled target, or an existing result', () => {
  const requirements = [{ id: 'a', label: 'Open the list of topics' }]
  const content = {
    requirements: [{ requirementId: 'a', statement: requirements[0].label }],
    obligations: [
      { requirementId: 'a', statement: 'Click “Menu” in the header.', acceptanceSignals: ['“Topics” appears.'] },
    ],
  }
  const menu = { ...search, name: 'Menu', role: 'button' }
  const plan = (controls: (typeof menu)[], excluded: string[] = []) =>
    automaticChecks({ ...preview, pages: [{ ...page, controls }] }, ['/'], env, requirements, {
      ...content,
      scope: { included: [], excluded },
    })
  expect(plan([menu])?.probes[0].fieldName).toBe('Menu')
  for (const change of [{ name: 'Menu options' }, { enabled: false }, { role: 'heading' }, { region: 'main' }])
    expect(plan([{ ...menu, ...change }])).toBeUndefined()
  expect(plan([menu, { ...menu, role: 'link' }])).toBeUndefined()
  expect(plan([menu, { ...menu, name: 'Topics' }])).toBeUndefined()
  for (const excluded of ['Topics', 'Menu']) expect(plan([menu], [excluded])).toBeUndefined()
})

it('links independent actions and searches to their original criteria in the same Journey', () => {
  const charter = {
    requirements: [
      { requirementId: 's', statement: 'Search posts in the header and show matching posts.' },
      { requirementId: 'b', statement: 'Check navigation' },
    ],
    obligations: [
      {
        requirementId: 'b',
        statement: 'Click “Explore” in the header.',
        acceptanceSignals: ['“New catalog” appears.'],
      },
    ],
  }
  const request = searchDesign(preview, ['/'], env, charter)
  const plan = request?.authorize({ type: 'searchExamples', match: { query: 'Apricot', expected: 'Apricot Jam' } })
  expect(plan?.probes.map(p => p.kind)).toEqual(['search', 'activate'])
  expect(missingDesignCoverage(charter, plan!.probes)).toBe(false)
  expect(missingDesignCoverage(charter, plan!.probes.slice(0, 1))).toBe(true)
  expect(missingDesignCoverage(charter, plan!.probes.slice(1))).toBe(true)
  expect(missingDesignCoverage(charter, [plan!.probes[0], { ...plan!.probes[1], criterionIndices: [0] }])).toBe(true)
})

it('offers only distinct observed locations when the approved action leaves the target ambiguous', () => {
  const req = [{ id: 'a', label: 'Browse the catalog' }]
  const charter = {
    requirements: [{ requirementId: 'a', statement: req[0].label }],
    obligations: [
      {
        obligationId: 'c',
        requirementId: 'a',
        statement: 'Click “Latest”.',
        acceptanceSignals: ['“New catalog” appears.'],
        caseType: 'CORE',
      },
    ],
  }
  const controls = ['header', 'main'].map(region => ({ region, enabled: true, name: 'Latest', role: 'button' }))
  const check = (partial = false) =>
    ambiguousTargets(
      { ...preview, pages: [{ ...page, partial: partial ? true : undefined, controls }] },
      ['/'],
      env,
      req,
      charter,
    )
  expect(check()?.plans.map(p => p.plan.probes[0].region)).toEqual(['header', 'main'])
  expect(check(true)).toBeUndefined()
  controls[1].enabled = false
  expect(check()).toBeUndefined()
  controls[1].enabled = true
  charter.obligations[0].statement = 'Click “Latest” in the main area.'
  expect(check()).toBeUndefined()
})

describe('approved search data', () => {
  const title = 'The case for a slower kitchen'
  const named = { title, role: 'heading' as const }
  const other = { title: 'Featured story', role: 'link' as const }
  const observed = { ...page, examples: [other, named] }
  const match = 'Enter “' + title + '”, the first named heading, into “Search posts” and press Enter.'
  const empty = 'Enter “' + title + '” twice without a separator into “Search posts”.'
  const choose = (
    statement = match,
    message = '“No posts found” appears.',
    negative = empty,
    candidate: typeof observed & { access?: 'PROJECT_SESSION' } = observed,
    heading = title,
  ) =>
    searchDesign({ ...preview, pages: [candidate] }, ['/'], env, {
      requirements: [{ requirementId: 'a', statement: 'Find posts using search.' }],
      obligations: (
        [
          { searchCase: 'MATCH', statement, acceptanceSignals: ['“' + heading + '” appears as a search result.'] },
          { searchCase: 'NO_MATCH', statement: negative, acceptanceSignals: [message] },
          { searchCase: 'PUNCTUATION', statement: negative + ' Append ?!', acceptanceSignals: [message] },
          {
            searchCase: 'LONG_TERM',
            statement: 'Repeat “' + heading + '” without separators, keep the first 80 characters.',
            acceptanceSignals: [message],
          },
        ] as const
      ).map(o => ({ ...o, acceptanceSignals: [...o.acceptanceSignals], requirementId: 'a' }) as const),
    })

  it('uses the approved public title instead of the first link and preserves derived queries exactly', () => {
    const design = choose()!
    expect(design.source?.needsMessage).toBe(false)
    const plan = design.fromContentExamples([other, named])
    expect(plan?.probes.map(p => [p.query, p.expected])).toEqual([
      [title, title],
      [title + title, 'No posts found'],
      [title + title + '?!', 'No posts found'],
      [title.repeat(3).slice(0, 80), 'No posts found'],
    ])
    expect(design.fromContentExamples([other])).toBeUndefined()
    expect(design.fromContentExamples([{ ...named, role: 'option' }])).toBeUndefined()
  })

  it('keeps the title and message when the doubled title cannot fit the punctuation case', () => {
    const long = 'The case for a slower kitchen in the city'
    const result = choose(
      match.replace(title, long),
      undefined,
      empty.replace(title, long),
      { ...observed, examples: [{ ...named, title: long }] },
      long,
    )!
    expect(result.source).toBeUndefined()
    expect(result.request.known).toEqual({ title: long, emptyMessage: 'No posts found', emptyQuery: undefined })
  })
  it('requests only an unknown empty message, then reuses the approved data', () => {
    expect(choose(match, '"Nothing here" appears.')?.fromContentExamples([named])?.probes[1].expected).toBe(
      'Nothing here',
    )
    const design = choose(match, 'An empty state appears.')!
    expect(design.source?.needsMessage).toBe(true)
    expect(design.fromContentExamples([named])).toBeUndefined()
    expect(design.fromContentExamples([named], 'Nothing here')?.probes[1].expected).toBe('Nothing here')
  })

  it('will not substitute a different example for a conflicting, unseen or private title', () => {
    expect(choose('Enter “Featured story” into “Search posts”.')?.source).toBeUndefined()
    expect(choose(match, undefined, undefined, { ...observed, examples: [other] })?.source).toBeUndefined()
    expect(choose(match, undefined, undefined, { ...observed, access: 'PROJECT_SESSION' })?.source).toBeUndefined()
    const fixed = choose(match, undefined, 'Enter "reviewer input" into "Search posts".')!
    expect(fixed.source).toBeUndefined()
    expect(fixed.request.known).toMatchObject({ title, emptyMessage: 'No posts found' })
  })

  it('ignores quotes around the field alone when selecting an available example', () => {
    const design = searchDesign(preview, ['/'], env, {
      requirements: [{ requirementId: 'a', statement: 'Search for matching posts using "Search posts".' }],
    })
    expect(design?.fromContentExamples([named])?.probes[0].query).toBe(title)
  })
})
