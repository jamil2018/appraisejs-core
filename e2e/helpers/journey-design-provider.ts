// Copied into the isolated E2E app only. No network, account or credential store.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'

const accountKey = 'a'.repeat(64)
const model = 'gpt-6.1-sol'

export async function readChatGptJourneyConnection() {
  if (process.env.APPRAISE_E2E_MEMORY_OFFLINE) return undefined
  return { key: accountKey }
}

export async function assertChatGptJourneyAccount(key: string | null | undefined) {
  if (key !== accountKey) throw new Error('Incorrect fixture scope')
  return key
}

export async function readChatGptJourneyModelOptions() {
  return [{ value: model, label: 'Controlled fixture' }]
}

const analysis = z.object({
  submissionIdempotencyKey: z.string(),
  immutableRequirement: z.object({
    data: z.object({ objective: z.string(), includedScope: z.array(z.string()).optional() }).passthrough(),
  }),
  cycleId: z.string(),
  requirementRevisionId: z.string(),
  followup: z.object({ predecessorAnalysisRevisionId: z.string() }).optional(),
  answerResolution: z.object({ allowedResolvedQuestionAnswerIds: z.array(z.string()) }),
})

function fixtureCriteria(dynamic: boolean, baseline: boolean, inventory: boolean, ask: boolean) {
  if (dynamic) return [['search', 'The Search posts field is visible to visitors.']]
  if (baseline) return [['heading', 'The Explore heading is visible to visitors.']]
  if (inventory) return [['stock', 'The Show stock label is visible to visitors.']]
  return [
    [
      'header',
      'On /explore, fill the header search field “Search posts” with “Plum”.',
      'The visible field contains “Plum” without signing in.',
    ],
    [
      'detail',
      'On /explore, submit the main search field “Find a post” with “Apricot” and open “Apricot Jam”.',
      'The detail page at /posts/apricot shows “Apricot Jam”.',
    ],
    [
      'empty',
      'On /explore, submit the main search field “Find a post” with “Kumquat”.',
      '“No posts found” is visible and no unrelated results appear.',
    ],
    [
      'blank',
      ask ? 'Clarify the empty query behavior.' : 'On /explore, submit the main search field “Find a post” blank.',
      ask ? 'Clarify the empty query behavior.' : '“All posts” is visible and the field remains usable.',
    ],
  ]
}

// Four pages of one shop: a product page, the cart that its link opens, and two pages with their own address.
const shopPlan = {
  ask: false,
  dynamic: false,
  criteria: [
    ['sizes', 'On /products, click “Show sizes” in the main area.', '“Total: $25 (50% off)” appears.'],
    ['cart', 'On /products, click “View cart” in the main area.', '“Your cart” appears.'],
    ['empty', 'Open /cart/empty.', '“Your cart is empty” appears.'],
    ['full', 'Open /cart/full.', '“Pens: 2 / Total: $5.00” appears.'],
  ],
  included: ['/products', '/cart', '/cart/empty', '/cart/full'],
  // Mentions the controls under test, the way a provider words an exclusion.
  excluded: ['Page controls other than Show sizes and View cart', 'Changing the price of small and large pens'],
  constraints: ['Only anonymous read-only browsing on the specified local fixture.'],
}

// One criterion asks for an address that the brief never named. The revision leaves it out.
function cartPlan(followup: boolean) {
  const criteria = [
    ['summary', 'The Show items button is visible to visitors.'],
    ['empty', 'Open /cart/empty.', '“Your cart is empty” appears.'],
    ['full', 'Open /cart/full.', '“Your cart is full” appears.'],
  ]
  return {
    ask: false,
    dynamic: false,
    criteria: followup ? criteria.slice(0, 2) : criteria,
    included: ['/cart', '/cart/empty'],
    constraints: ['Only anonymous read-only browsing on the specified local fixture.'],
  }
}

// Every criterion changes data, so the run asks a person before each request.
const shoppingPlan = {
  ask: false,
  dynamic: false,
  criteria: [
    ['jam', 'On /jam, click “Add to cart” in the main area.', '“Apricot Jam is in your cart” appears.'],
    ['cake', 'On /cake, click “Add to cart” in the main area.', '“Plum Cake is in your cart” appears.'],
    ['bread', 'On /bread, click “Place order” in the main area.', '“Rye Bread is on its way” appears.'],
  ],
  included: ['/jam', '/cake', '/bread'],
  constraints: ['Shop signed out on the specified local fixture.'],
}

function fixturePlan(objective: string, followup: boolean) {
  if (objective === 'Check guest checkout and its order confirmation. Click Place order. Use no personal data.') {
    const expected = followup ? 'Order confirmed for one pen. Order number 1042' : 'Order confirmed for one pen'
    return {
      ask: false,
      dynamic: false,
      criteria: [['checkout', 'Click “Place order” in the main area.', '“' + expected + '” is visible.']],
      included: ['/demo'],
      constraints: ['Only simulate checkout on the local fixture. No payment or network submission.'],
    }
  }
  const inventory = objective.includes('inventory')
  const baseline = objective.includes('Explore heading')
  const dynamic = objective === 'Check dynamic search for posts'
  const ask = !inventory && !followup && !baseline
  return {
    ask,
    dynamic,
    criteria: fixtureCriteria(dynamic, baseline, inventory, ask),
    included: [inventory ? '/inventory' : '/explore', ...(inventory || baseline || dynamic ? [] : ['/posts/apricot'])],
    constraints: ['Only anonymous read-only browsing and search on the specified local fixture.'],
  }
}

function shippingPlan(objective: string) {
  const label = 'The Explore heading is visible to visitors.'
  const brief = objective.split('. ')[0]
  // An example pair is a different property from the shipping policy.
  // Reusing the policy ID would manufacture a disputed requirement.
  const property = brief.startsWith('Expect ') ? 'examples' : 'minimum'
  const criteria = brief.includes('$') ? [[property, brief + '. ' + label, label]] : [['heading', label]]
  return {
    ask: false,
    dynamic: false,
    criteria,
    included: ['/shipping'],
    constraints: ['Anonymous read-only inspection only.'],
  }
}

function planFor(objective: string, followup: boolean) {
  if (objective.includes('/shipping')) return shippingPlan(objective)
  if (objective.startsWith('Check the cart')) return cartPlan(followup)
  if (objective.startsWith('Check adding to the cart')) return shoppingPlan
  return objective.startsWith('Check shopping') ? shopPlan : fixturePlan(objective, followup)
}

function traceChecks(task: z.infer<typeof analysis>, criteria: string[][]) {
  const sourceRefs = Object.keys(task.immutableRequirement.data).map(field => 'intake.' + field)
  const checks = (task.immutableRequirement.data.includedScope ?? []).flatMap(line => {
    const match = /^Memory \[(memory\.[a-f0-9]{64}\.\d)\] (.+)$/.exec(line)
    return match ? [{ ref: match[1], statement: match[2] }] : []
  })
  const requirements = criteria.map(([requirementId, statement]) => ({
    requirementId,
    statement,
    sourceRefs: sourceRefs.filter(ref => !checks.length || ref !== 'intake.includedScope'),
  }))
  for (const [index, { ref, statement }] of checks.entries()) {
    const requirementId = 'boundary-' + index
    requirements.push({ requirementId, statement, sourceRefs: ['intake.includedScope', ref] })
    criteria.push([requirementId, statement])
  }
  return requirements
}
function charter(task: z.infer<typeof analysis>) {
  const objective = task.immutableRequirement.data.objective
  const followup = Boolean(task.followup)
  const cart = objective.startsWith('Check the cart')
  const plan = planFor(objective, followup)
  const { ask, dynamic, criteria, included, constraints } = plan
  const excluded = 'excluded' in plan ? plan.excluded : ['Sign-in']
  const requirements = traceChecks(task, criteria)
  return {
    toolName: 'quality_journey_analysis_submit',
    arguments: {
      idempotencyKey: task.submissionIdempotencyKey,
      predecessorAnalysisRevisionId: task.followup?.predecessorAnalysisRevisionId,
      charter: {
        charterId: randomUUID(),
        analysisRevisionId: randomUUID(),
        cycleId: task.cycleId,
        requirementRevisionId: task.requirementRevisionId,
        objectives: [objective],
        scope: {
          included,
          excluded,
        },
        actors: ['Anonymous visitor'],
        requirements,
        obligations: criteria.map(([requirementId, statement, outcome = statement]) => ({
          obligationId: 'check-' + requirementId,
          requirementId,
          statement,
          acceptanceSignals: [outcome],
        })),
        constraints,
        assumptions: [],
        risks: [],
        acceptanceSignals: criteria.map(([, text, outcome = text]) => outcome),
        retiredRequirementIds: cart && followup ? ['full'] : [],
        questions: ask
          ? [
              {
                questionId: 'blank-choice',
                required: true,
                prompt: dynamic ? 'Which posts should the search field cover?' : 'What should blank search show?',
                rationale: dynamic
                  ? 'Confirm the scope of the search field.'
                  : 'Blank and no-match searches have distinct outcomes.',
                suggestedAnswers: dynamic ? ['All posts', 'Published posts'] : ['All posts', 'No posts found'],
              },
            ]
          : [],
        resolvedQuestionAnswerIds: task.answerResolution.allowedResolvedQuestionAnswerIds,
      },
    },
  }
}

const operations = new Set([
  'browser.navigation.goto',
  'browser.navigation.assertion.assert.url.route.equals',
  'browser.forms.fill',
  'browser.assertions.value',
  'browser.assertions.visible',
  'browser.text.assertion.assert.element.equals.text',
  'browser.input.clear',
  'browser.mouse.click',
  'browser.element.property.assertion.assert.element.count',
  'browser.element.state.assertion.assert.element.enabled',
  'browser.keyboard.press.key.on.element',
  'browser.synchronization.wait.for.element.state',
])

function resources(value: unknown) {
  const task = z
    .object({
      resources: z.array(z.object({ kind: z.string(), resourceIndex: z.number(), id: z.string() })),
      requirements: z.array(z.object({ requirementIndex: z.number() })),
    })
    .parse(value)
  const destination = task.resources.find(item => item.kind === 'MODULE')
  if (!destination) throw new Error('Missing destination')
  const selection = task.resources.filter(
    row => row === destination || row.kind === 'LOCATOR' || operations.has(row.id.split(':')[1]),
  )
  return {
    destinationResourceIndex: destination.resourceIndex,
    classifications: task.requirements.flatMap(({ requirementIndex }) =>
      selection.map(({ resourceIndex }) => ({
        resourceIndex,
        requirementIndex,
        classification: 'COMPATIBLE',
        rationale: 'Available for the read-only navigation and control checks.',
      })),
    ),
    missing: [],
  }
}

function readPacket(prompt: string) {
  return prompt
    .split('\n\n')
    .filter(line => line.startsWith('{'))
    .map(line => JSON.parse(line))
    .find(packet => packet.task || packet.role)
}
function requireComparedText(step: { comparedWith?: string }) {
  if (!step.comparedWith?.startsWith('Order confirmed'))
    throw new Error('Expected the approved text that the assertion compared')
}
function fixtureResponse(prompt: string) {
  const value = readPacket(prompt)
  if (value.role === 'TRIAGER' && value.assignment.targetProjectId === '00000000-0000-4000-8000-000000000444') {
    const { testRunId, scenarioRevisionId, evidenceReceiptId, evidence } = value.assignment.runs[0]
    const { requirementId } = value.assignment.analysis.content.requirements[0]
    // Synthetic review notes describe the configured fixture. Never credit an unexpected result.
    const failed = checkoutMismatch(evidence.result)
    if (evidence.result !== (failed ? 'FAILED' : 'PASSED')) throw new Error('Unexpected checkout evidence')
    requireComparedText(value.reportedSteps[0].steps[5])
    const observation = failed ? 'Checkout displayed order #1047.' : 'Checkout displayed order #1042.'
    return {
      toolName: 'quality_journey_triage_submit',
      arguments: {
        idempotencyKey: value.submissionIdempotencyKey,
        report: {
          summary: observation,
          findings: failed
            ? [
                {
                  findingId: 'checkout-mismatch',
                  testRunId,
                  scenarioRevisionId,
                  evidenceReceiptId,
                  requirementIds: [requirementId],
                  kind: 'TARGET_DEFECT',
                  targetOutcome: 'FAILED',
                  confidence: 'HIGH',
                  unresolved: false,
                  rationale: observation,
                  competingHypotheses: [],
                  postmortem: {
                    observation,
                    expectedBehavior: 'Show order #1042.',
                    causalAnalysis: 'The local order number differs.',
                    nextAction: 'Correct the order number.',
                  },
                },
              ]
            : [],
          coverage: [
            {
              requirementId,
              testRunIds: [testRunId],
              scenarioRevisionIds: [scenarioRevisionId],
              outcome: failed ? 'FAILED' : 'PASSED',
              rationale: observation,
              ...(!failed && {
                // A reviewer can cite every assertion of the approved step.
                verifiedChecks: [4, 5].map(reportStepIndex => ({
                  criterionIndex: 0,
                  reportStepIndex,
                  testRunId,
                  scenarioRevisionId,
                  observation,
                })),
              }),
            },
          ],
          residualRisks: [],
          recommendations: ['Check the order number.'],
        },
      },
    }
  }
  return proposal(prompt, value)
}

type ReportedRun = {
  testRunId: string
  scenarioRevisionId: string
  steps: { status: string; comparedWith?: string }[]
}
// Credits a requirement only through a passing step that compared its own approved text.
function shopReport(value: {
  submissionIdempotencyKey: string
  coverageCriteria: { criterionIndex: number; requirementId: string; outcome: string }[]
  reportedSteps: ReportedRun[]
}) {
  const coverage = value.coverageCriteria.map(({ criterionIndex, requirementId, outcome }) => {
    const text = /“(.+)”/.exec(outcome)?.[1]
    const run = value.reportedSteps.find(item => item.steps.some(step => step.comparedWith === text))
    if (!run) throw new Error('No reported step compared “' + text + '”')
    const reportStepIndex = run.steps.findIndex(step => step.comparedWith === text)
    const { testRunId, scenarioRevisionId } = run
    const observation = 'The page showed “' + text + '”.'
    return {
      requirementId,
      testRunIds: [testRunId],
      scenarioRevisionIds: [scenarioRevisionId],
      outcome: 'PASSED',
      rationale: observation,
      verifiedChecks: [{ criterionIndex, reportStepIndex, testRunId, scenarioRevisionId, observation }],
    }
  })
  return {
    toolName: 'quality_journey_triage_submit',
    arguments: {
      idempotencyKey: value.submissionIdempotencyKey,
      report: {
        summary: 'Every page showed its approved text.',
        findings: [],
        coverage,
        residualRisks: [],
        recommendations: ['Repeat these checks after cart changes.'],
      },
    },
  }
}
function proposal(prompt: string, value: ReturnType<typeof readPacket>) {
  if (value.role === 'TRIAGER') return shopReport(value)
  if (value.immutableRequirement?.data?.objective.includes('dynamic search')) {
    const evidence = JSON.parse(prompt.split('\n\n').at(-1)!)
    if (
      evidence.status !== 'BROWSER_INSPECTED' ||
      !evidence.pages.some(
        (page: { path: string; controls: { role: string }[] }) =>
          page.path === '/explore' && page.controls.some(control => control.role === 'searchbox'),
      ) ||
      prompt.includes('raw-private-value')
    )
      throw new Error('Expected rendered controls before analysis')
  }

  if (value.immutableRequirement) return charter(analysis.parse(value))
  if (value.role === 'RESOURCE_EXPLORER') return resources(value)
  if (value.role === 'SCOUT')
    return {
      factIndexes: (value.reviewedPages ?? [value.selectedSnapshot]).flatMap(
        (page: { facts: { factIndex: number }[] }) => page.facts.map(fact => fact.factIndex),
      ),
    }
  const choices = value.permissibleChoices
  const idempotencyKey = value.submissionIdempotencyKey
  if (value.role === 'TEST_SCENARIO_DESIGNER') {
    if (!choices.designScenarios) throw new Error('Expected verified design scenarios')
    const portfolio = {
      coverageRationale: 'Each case checks an approved behavior.',
      scenarios: choices.designScenarios.map(
        ({
          criterionIndices,
          ...scenario
        }: {
          criterionIndices?: number[]
          behavioralIntent: { requirementIds: string[]; steps: unknown[] }
        }) => ({
          ...scenario,
          behavioralIntent: {
            ...scenario.behavioralIntent,
            coverageChecks: choices.coverageCriteria
              .filter((c: { requirementId: string; criterionIndex: number }) =>
                criterionIndices
                  ? criterionIndices.includes(c.criterionIndex)
                  : scenario.behavioralIntent.requirementIds.includes(c.requirementId),
              )
              .map((c: { criterionIndex: number }) => ({
                criterionIndex: c.criterionIndex,
                actionStepIndex: 1,
                assertionStepIndex: scenario.behavioralIntent.steps.length - 1,
                wouldFailIf: 'The specific observed result is absent from the page.',
              })),
          },
        }),
      ),
      graph: { edges: [], sharedSetup: [] },
    }
    return { toolName: value.toolName, arguments: { idempotencyKey, portfolio } }
  }
  if (value.role === 'AUTOMATOR' && choices.designMappings)
    return { toolName: value.toolName, arguments: { idempotencyKey, scenarios: choices.designMappings } }
  throw new Error('Unexpected controlled Journey dispatch')
}

export async function bindChatGptJourneySender(
  key: string | null | undefined,
  selected?: string | null,
  runtime?: { journeyId: string; targetProjectId: string },
) {
  // The historical pilot supplies its own reviewed analysis. Only the scoped checkout uses this provider in chat tests.
  if (
    runtime &&
    runtime.targetProjectId !== '00000000-0000-4000-8000-000000000444' &&
    process.env.APPRAISE_E2E_CONTROLLED_DESIGN === '0'
  )
    throw new Error('Disposable provider is offline.')
  await assertChatGptJourneyAccount(key)
  if (selected && selected !== model) throw new Error('Unexpected model')
  let sent = false
  return {
    accountKey,
    model,
    assertCurrentAccount: async () => {
      await assertChatGptJourneyAccount(key)
    },
    cleanupVerified: () => sent,
    async run(prompt: string, _schema: object | undefined, signal: AbortSignal) {
      signal.throwIfAborted()
      if (sent) throw new Error('Duplicate controlled send')
      sent = true
      return JSON.stringify(fixtureResponse(prompt))
    },
  }
}

function checkoutMismatch(result: string) {
  return (
    process.env.APPRAISE_E2E_ORDER_MISMATCH === '1' && (process.env.APPRAISE_E2E_RETRY !== '1' || result === 'FAILED')
  )
}
