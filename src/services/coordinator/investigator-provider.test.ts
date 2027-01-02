import type { PrismaClient } from '@prisma/client'
import { beforeEach, expect, it, vi } from 'vitest'
import { assessInvestigation } from './investigator-provider'
import type { Experiment, Observation } from './investigation-tools'

const runs = vi.hoisted(() => vi.fn())
const bind = vi.hoisted(() => vi.fn())
const reservation = vi.hoisted(() => vi.fn())
vi.mock('./app-managed-provider-sender', async importOriginal => ({
  ...(await importOriginal<typeof import('./app-managed-provider-sender')>()),
  bindManagedJourneySender: bind,
  assertManagedProviderAtReservation: reservation,
}))
const client = () =>
  ({
    qualityJourney: {
      findFirst: vi.fn().mockResolvedValue({
        managedWorkerProvider: 'CHATGPT',
        managedWorkerModel: 'gpt-6.1-sol',
        managedWorkerEffort: null,
        managedChatGptAccountKey: 'secret-key',
      }),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
  }) as unknown as PrismaClient
const inspect: Experiment = {
  tool: 'inspect',
  route: '/checkout',
  region: 'main',
  role: 'heading',
  field: '',
  value: '',
  expected: '',
  purpose: 'Inspect checkout state',
}
const submit: Experiment = {
  ...inspect,
  tool: 'submit',
  role: 'textbox',
  field: 'Promo code',
  value: 'WELCOME',
  expected: 'Discount applied',
  purpose: 'Check discount',
}
const observed: Observation = { probe: inspect.purpose, outcome: 'observed', detail: 'Promo code field is visible.' }
const run = vi.fn<(action: Experiment) => Promise<Observation>>()
const beforeTriage = vi.fn(async () => undefined)
const providerDispatchStarted = vi.fn()
const providerCleanupChecked = vi.fn<(verified: boolean) => void>()
const base = {
  journeyId: 'journey',
  targetProjectId: 'project',
  attemptId: 'investigation-1',
  context:
    'Approved checkout scenario expects a discount after a valid promo code. Sealed run missed the discount. Understandings describe promo codes on checkout.',
  routes: ['/checkout'],
  signal: new AbortController().signal,
  run,
  beforeTriage,
  providerDispatchStarted,
  providerCleanupChecked,
}
beforeEach(() => {
  vi.clearAllMocks()
  bind.mockImplementation(async () => ({
    run: runs,
    assertReady: vi.fn(),
    cleanupVerified: () => true,
  }))
  run.mockResolvedValueOnce(observed).mockResolvedValueOnce({
    probe: submit.purpose,
    outcome: 'absent',
    detail: 'Expected discount was absent after submission.',
  })
  runs
    .mockResolvedValueOnce(
      JSON.stringify({ plan: [inspect], interpretation: 'Inspect the form.', done: false, completion: 'continue' }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({ plan: [submit], interpretation: 'Try the approved code.', done: false, completion: 'continue' }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({ plan: [], interpretation: 'The discount was absent.', done: true, completion: 'scope' }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({
        verdict: 'TARGET_DEFECT',
        rationale: 'Discount did not appear.',
        citations: [1, 2],
        behaviors: [],
        learning: 'Promo code failed to apply the discount.',
      }),
    )
})
it('adapts experiments across rounds and sends evidence to a separate Triager', async () => {
  const result = await assessInvestigation(base, client())
  expect(result.verdict).toBe('TARGET_DEFECT')
  expect(result.experiments).toEqual([inspect, submit])
  expect(result.observations).toHaveLength(2)
  expect(result.citations).toEqual([1, 2])
  expect(run.mock.calls.map(([action]) => action)).toEqual([inspect, submit])
  expect(beforeTriage).toHaveBeenCalledOnce()
  expect(runs.mock.calls.map(call => call[2].attemptId)).toEqual([
    'investigation-1:investigator-1',
    'investigation-1:investigator-2',
    'investigation-1:investigator-3',
    'investigation-1:triager',
  ])
  const [firstPrompt] = runs.mock.calls[0]
  const [secondPrompt] = runs.mock.calls[1]
  const [triagePrompt] = runs.mock.calls[3]
  expect(firstPrompt).toContain('promo code')
  expect(firstPrompt).not.toMatch(/article|blogen|search query/i)
  expect(secondPrompt).toContain('Promo code field')
  expect(triagePrompt).toContain('Expected discount was absent')
  expect(triagePrompt).toContain('The discount was absent.')
  for (const [prompt, , custody] of runs.mock.calls) {
    expect(prompt).not.toContain('secret-key')
    expect(custody.signal).toBeInstanceOf(AbortSignal)
  }
  expect(reservation).toHaveBeenCalledTimes(4)
  expect(providerDispatchStarted).toHaveBeenCalledTimes(4)
  expect(providerCleanupChecked.mock.calls).toEqual([[true], [true], [true], [true]])
})
it('reports uncertain native cleanup before permitting another provider call', async () => {
  const cleanupVerified = vi.fn().mockReturnValue(false)
  bind.mockResolvedValue({ run: runs, assertReady: vi.fn(), cleanupVerified })
  await expect(assessInvestigation(base, client())).rejects.toThrow('did not confirm cleanup')
  expect(runs).toHaveBeenCalledTimes(1)
  expect(providerDispatchStarted).toHaveBeenCalledOnce()
  expect(providerCleanupChecked).toHaveBeenCalledWith(false)
  const [observe] = providerDispatchStarted.mock.calls[0]
  cleanupVerified.mockReturnValue(true)
  expect(observe()).toBe(true)
  expect(cleanupVerified).toHaveBeenLastCalledWith(runs.mock.calls[0][2].attemptId)
})
it('can reassess sealed evidence when browser scope has no approved routes', async () => {
  runs
    .mockReset()
    .mockResolvedValueOnce(
      JSON.stringify({ plan: [], interpretation: 'The log is ambiguous.', done: true, completion: 'scope' }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({
        verdict: 'INCONCLUSIVE',
        rationale: 'The log is insufficient.',
        citations: [],
        behaviors: [],
        learning: '',
      }),
    )
  expect((await assessInvestigation({ ...base, routes: [] }, client())).verdict).toBe('INCONCLUSIVE')
  expect(run).not.toHaveBeenCalled()
  expect(runs).toHaveBeenCalledTimes(2)
})
it('routes an out-of-scope action through the guarded executor', async () => {
  runs
    .mockReset()
    .mockResolvedValueOnce(
      JSON.stringify({
        plan: [{ ...inspect, route: '/admin' }],
        interpretation: 'Inspect.',
        done: false,
        completion: 'continue',
      }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({
        plan: [],
        interpretation: 'The route is unavailable.',
        done: true,
        completion: 'scope',
      }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({
        verdict: 'INCONCLUSIVE',
        rationale: 'No permitted observation.',
        citations: [1],
        behaviors: [],
        learning: '',
      }),
    )
  run.mockReset().mockResolvedValue({
    probe: inspect.purpose,
    outcome: 'blocked',
    detail: 'Route outside approved scope.',
  })
  const result = await assessInvestigation(base, client())
  expect(run).toHaveBeenCalledWith({ ...inspect, route: '/admin' })
  expect(result.observations[0].outcome).toBe('blocked')
})
it('rejects unsupported tools and invented citations', async () => {
  runs.mockReset().mockResolvedValueOnce(
    JSON.stringify({
      plan: [{ ...inspect, tool: 'executeCode' }],
      interpretation: 'Try code.',
      done: false,
      completion: 'continue',
    }),
  )
  await expect(assessInvestigation(base, client())).rejects.toThrow('invalid assessment')
  runs
    .mockReset()
    .mockResolvedValueOnce(
      JSON.stringify({
        plan: [],
        interpretation: 'Done.',
        done: true,
        completion: 'scope',
      }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({
        verdict: 'TARGET_DEFECT',
        rationale: 'Claim.',
        citations: [1],
        behaviors: [],
        learning: '',
      }),
    )
  await expect(assessInvestigation(base, client())).rejects.toThrow('unavailable observation')
})

it('challenges a reproduction-only stop and extends the budget for informative comparisons', async () => {
  runs.mockReset()
  run.mockReset().mockImplementation(async a => ({
    probe: a.purpose,
    outcome: a.value === 'WELCOME' ? 'absent' : 'observed',
    detail: 'Verified outcome',
  }))
  const plan = (actions: Experiment[]) =>
    JSON.stringify({
      plan: actions,
      interpretation: 'Current evidence',
      done: !actions.length,
      completion: actions.length ? 'continue' : 'characterized',
    })
  runs.mockResolvedValueOnce(plan([submit])).mockResolvedValueOnce(plan([]))
  for (let i = 0; i < 3; i++)
    runs.mockResolvedValueOnce(plan([0, 1, 2].map(n => ({ ...submit, value: 'control' + (3 * i + n) }))))
  runs.mockResolvedValueOnce(plan([])).mockResolvedValueOnce(
    JSON.stringify({
      verdict: 'TARGET_DEFECT',
      rationale: 'Applied only to controls',
      citations: [1, 2],
      learning: 'The welcome code failed.',
      behaviors: [
        {
          label: 'Promo controls',
          statement: 'The control codes were accepted.',
          subfeature: '',
          confidence: 'HIGH',
          citations: [2, 3],
        },
      ],
    }),
  )
  const result = await assessInvestigation(base, client())
  expect(result.rounds).toBe(6)
  expect(result.stopReason).toBe('characterized')
  expect(result.experiments).toHaveLength(10)
  expect(result.behaviors[0].citations).toEqual([2, 3])
  expect(runs.mock.calls[2][0]).toContain('comparable control')
  expect(runs.mock.calls.map(([prompt]) => prompt).join(' ')).not.toMatch(
    /blogen|partial title|single word|multi.word|article|autocomplete/i,
  )
})
it('ends repetitive work with an independent reassessment', async () => {
  runs.mockReset()
  run.mockReset().mockResolvedValue(observed)
  const plan = JSON.stringify({ plan: [inspect], done: false, completion: 'continue', interpretation: 'Inspect' })
  runs
    .mockResolvedValueOnce(plan)
    .mockResolvedValueOnce(plan)
    .mockResolvedValueOnce(plan)
    .mockResolvedValueOnce(
      JSON.stringify({
        verdict: 'INCONCLUSIVE',
        rationale: 'Insufficient evidence.',
        citations: [],
        learning: '',
        behaviors: [],
      }),
    )
  const result = await assessInvestigation(base, client())
  expect(result.stopReason).toBe('stalled')
  expect(beforeTriage).toHaveBeenCalledOnce()
})
