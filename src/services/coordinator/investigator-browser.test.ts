import { beforeEach, expect, it, vi } from 'vitest'
import { createInvestigationBrowser, investigationRoutes } from './investigator-browser'
import type { Experiment } from './investigation-tools'

const mocks = vi.hoisted(() => ({
  inspectAnalysisPage: vi.fn(),
  readPublicExamples: vi.fn(),
  observeJourney: vi.fn(),
  startJourneyObserver: vi.fn(),
  close: vi.fn(),
}))
vi.mock('./journey-observer', () => ({
  inspectAnalysisPage: mocks.inspectAnalysisPage,
  observeJourney: mocks.observeJourney,
}))
vi.mock('./journey-observer-runtime', () => ({
  startJourneyObserver: mocks.startJourneyObserver,
}))
vi.mock('./journey-public-examples', () => ({
  readPublicExamples: mocks.readPublicExamples,
}))

const scope = {
  journeyId: 'journey',
  targetProjectId: 'project',
  environmentId: 'environment',
  scopeHash: 'scope',
  origin: 'https://blogen-eight.vercel.app',
  routes: ['/explore'],
  allowSearch: true,
  loadResources: true as const,
}
it('rechecks only the approved scenario page in the original environment and refuses an unrelated fallback', () => {
  const grant = { baseUrl: scope.origin, environmentId: scope.environmentId, scopeVersion: 1, startPath: '/' }
  const frozen = {
    routes: ['/explore'],
    environmentBindings: [{ environmentId: scope.environmentId, targetOrigin: scope.origin, scopeVersion: 1 }],
  }
  const seen = [{ path: '/explore', observed: true }]
  expect(investigationRoutes(grant, '/explore', frozen, seen)).toEqual(['/explore'])
  expect(investigationRoutes(grant, '/explore', null, seen)).toEqual([])
  expect(investigationRoutes(grant, '/explore', frozen, [])).toEqual([])
  expect(investigationRoutes({ ...grant, scopeVersion: 2 }, '/explore', frozen, seen)).toEqual([])
  expect(investigationRoutes(grant, '/other', frozen, [{ path: '/other', observed: true }])).toEqual([])
  expect(investigationRoutes(grant, undefined, null, seen)).toEqual(['/'])
})
const experiment = (tool: Experiment['tool'], changes: Partial<Experiment> = {}): Experiment => ({
  tool,
  route: '/explore',
  region: 'header',
  role: 'searchbox',
  field: 'Search posts',
  value: 'Visible Article',
  expected: 'Visible Article',
  purpose: 'Check the approved behavior',
  ...changes,
})

beforeEach(() => {
  vi.resetAllMocks()
  mocks.close.mockResolvedValue(undefined)
  mocks.startJourneyObserver.mockResolvedValue({ page: {}, close: mocks.close })
})

it('lets the Investigator inspect current public controls and examples without a fixed recipe', async () => {
  mocks.inspectAnalysisPage.mockResolvedValue({
    controls: [{ name: 'Search posts', role: 'searchbox', region: 'header', enabled: true }],
    examples: [{ role: 'heading', title: 'A current public article' }],
    headings: ['Explore'],
    text: ['Public articles'],
    links: ['/article'],
    partial: false,
  })
  const browser = createInvestigationBrowser({ scope, signal: new AbortController().signal, pageText: true })
  const result = await browser.run(experiment('inspect', { field: '', value: '', expected: '' }))
  expect(result.outcome).toBe('observed')
  expect(JSON.parse(result.detail)).toMatchObject({
    controls: [{ name: 'Search posts' }],
    examples: [{ title: 'A current public article' }],
    headings: ['Explore'],
  })
  expect(mocks.inspectAnalysisPage).toHaveBeenCalledWith(
    {},
    scope,
    '/explore',
    [],
    'analysis',
    expect.objectContaining({ collectExamples: true, collectText: true }),
  )
  expect(mocks.close).toHaveBeenCalledOnce()
})

it('keeps an independently guarded public sample when the rest of the page is partial', async () => {
  mocks.inspectAnalysisPage.mockResolvedValue({
    controls: [{ name: 'Search posts', role: 'searchbox', region: 'header', enabled: true }],
    examples: [],
    links: [],
    partial: true,
  })
  mocks.readPublicExamples.mockResolvedValue({
    examples: [{ role: 'heading', title: 'A current public article' }],
  })
  const browser = createInvestigationBrowser({ scope, signal: new AbortController().signal, pageText: false })
  const result = await browser.run(experiment('inspect', { field: '', value: '', expected: '' }))
  expect(result.outcome).toBe('observed')
  expect(JSON.parse(result.detail)).toMatchObject({
    partial: true,
    examples: [{ title: 'A current public article' }],
  })
  expect(mocks.readPublicExamples).toHaveBeenCalledWith(
    { ...scope, routes: ['/explore'], allowSearch: false },
    '/explore',
    false,
    false,
  )
})

it('limits actions to approved public pages and safe values before starting a browser', async () => {
  const browser = createInvestigationBrowser({ scope, signal: new AbortController().signal, pageText: false })
  expect((await browser.run(experiment('submit', { route: '/login' }))).outcome).toBe('blocked')
  expect((await browser.run(experiment('submit', { value: 'bearer token' }))).outcome).toBe('blocked')
  expect((await browser.run(experiment('activate', { field: 'Delete account' }))).outcome).toBe('blocked')
  expect(mocks.startJourneyObserver).not.toHaveBeenCalled()
})

it('distinguishes a confirmed live empty state from a missing signal and a submitted search', async () => {
  const browser = createInvestigationBrowser({ scope, signal: new AbortController().signal, pageText: false })
  const check = {
    status: 'UNRESOLVED',
    reason: 'SIGNAL_NOT_FOUND',
    signal: 'Live search showed an empty result state.',
  }
  mocks.observeJourney
    .mockResolvedValueOnce([check])
    .mockResolvedValueOnce([check])
    .mockResolvedValueOnce([{ ...check, signal: 'Unknown' }])
  expect((await browser.run(experiment('fill'))).outcome).toBe('absent')
  expect((await browser.run(experiment('submit'))).outcome).toBe('unknown')
  expect((await browser.run(experiment('fill'))).outcome).toBe('unknown')
})

it('reports absence only for the guarded observer’s confirmed empty results', async () => {
  const browser = createInvestigationBrowser({ scope, signal: new AbortController().signal, pageText: false })
  mocks.observeJourney.mockResolvedValueOnce([
    { status: 'UNRESOLVED', reason: 'SIGNAL_NOT_FOUND', signal: 'No reliable observation' },
  ])
  expect((await browser.run(experiment('submit'))).outcome).toBe('unknown')
  mocks.observeJourney.mockResolvedValueOnce([
    { status: 'UNRESOLVED', reason: 'SIGNAL_NOT_FOUND', signal: 'The search returned no results.' },
  ])
  expect((await browser.run(experiment('submit'))).outcome).toBe('absent')
  expect(mocks.close).toHaveBeenCalledTimes(2)
})

it('falls back to keyboard submission when the guard finds a keyboard form', async () => {
  const browser = createInvestigationBrowser({ scope, signal: new AbortController().signal, pageText: false })
  mocks.observeJourney
    .mockResolvedValueOnce([{ status: 'PERMISSION', reason: 'UNSUPPORTED_FORM', signal: 'No reliable observation' }])
    .mockResolvedValueOnce([{ status: 'VERIFIED', reason: 'TRANSITION_OBSERVED', signal: 'Visible Article' }])
  expect((await browser.run(experiment('submit'))).outcome).toBe('observed')
  expect(mocks.observeJourney.mock.calls.map(call => call[2][0].pressEnter)).toEqual([undefined, true])
  expect(mocks.close).toHaveBeenCalledTimes(2)
})

it('maps agent chosen fill and activation into the existing guarded observer', async () => {
  const browser = createInvestigationBrowser({ scope, signal: new AbortController().signal, pageText: false })
  mocks.observeJourney.mockResolvedValueOnce([
    { status: 'VERIFIED', reason: 'VALUE_ACCEPTED', signal: 'The visible search field accepted the probe' },
  ])
  const accepted = await browser.run(experiment('fill', { expected: '' }))
  expect(accepted.outcome).toBe('observed')
  expect(accepted.detail).toContain('No suggestion or submitted result was verified')
  expect(mocks.observeJourney.mock.calls[0][2][0]).toMatchObject({
    kind: 'fill',
    targetRole: 'searchbox',
    query: 'Visible Article',
  })
  mocks.observeJourney.mockResolvedValueOnce([
    { status: 'VERIFIED', reason: 'OBSERVED_CHANGE', signal: 'Visible Article' },
  ])
  await browser.run(experiment('activate', { role: 'link', field: 'Explore', value: '', expected: 'Visible Article' }))
  expect(mocks.observeJourney.mock.calls[1][2][0]).toMatchObject({
    kind: 'activate',
    targetRole: 'link',
    fieldName: 'Explore',
    expected: 'Visible Article',
  })
})

it('checks a live suggestion separately from accepted input', async () => {
  const browser = createInvestigationBrowser({ scope, signal: new AbortController().signal, pageText: false })
  mocks.observeJourney.mockResolvedValueOnce([
    { status: 'VERIFIED', reason: 'VALUE_ACCEPTED', signal: 'The visible search field accepted the probe' },
  ])
  const acceptanceOnly = await browser.run(experiment('fill'))
  expect(acceptanceOnly.outcome).toBe('unknown')
  expect(mocks.observeJourney.mock.calls[0][2][0]).toMatchObject({
    kind: 'search',
    live: true,
    query: 'Visible Article',
    expected: 'Visible Article',
  })
  mocks.observeJourney.mockResolvedValueOnce([
    { status: 'VERIFIED', reason: 'LIVE_RESULT_OBSERVED', signal: 'Visible Article' },
  ])
  const suggestion = await browser.run(experiment('fill'))
  expect(suggestion.outcome).toBe('observed')
  expect(suggestion.detail).toContain('live suggestion')
})

it('permits agent chosen word, partial, multiword, and case comparisons through one guarded search contract', async () => {
  const browser = createInvestigationBrowser({ scope, signal: new AbortController().signal, pageText: false })
  const examples = ['Visible', 'Visib', 'Visible Article', 'visible article']
  mocks.observeJourney.mockResolvedValue([
    { status: 'VERIFIED', reason: 'TRANSITION_OBSERVED', signal: 'Visible Article' },
  ])
  for (const value of examples) {
    const result = await browser.run(experiment('submit', { value }))
    expect(result.outcome).toBe('observed')
    expect(result.detail).toContain('after submission')
  }
  expect(
    mocks.observeJourney.mock.calls.map((call: unknown[]) => (call[2] as Array<{ query: string }>)[0].query),
  ).toEqual(examples)
  expect(mocks.startJourneyObserver).toHaveBeenCalledTimes(examples.length)
})

it('keeps approval gated interactions blocked', async () => {
  const browser = createInvestigationBrowser({ scope, signal: new AbortController().signal, pageText: false })
  mocks.observeJourney.mockResolvedValue([
    { status: 'UNRESOLVED', reason: 'ASKS_DURING_RUN', effect: { kind: 'guarded' } },
  ])
  expect((await browser.run(experiment('activate', { role: 'button', field: 'Open', value: '' }))).outcome).toBe(
    'blocked',
  )
})

it('does not launch a browser after cancellation', async () => {
  const controller = new AbortController()
  controller.abort()
  const browser = createInvestigationBrowser({ scope, signal: controller.signal, pageText: false })
  expect((await browser.run(experiment('inspect'))).outcome).toBe('unknown')
  expect(mocks.startJourneyObserver).not.toHaveBeenCalled()
})
