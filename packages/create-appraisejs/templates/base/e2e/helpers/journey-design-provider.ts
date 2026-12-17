// Copied into the isolated E2E app only. No network, account or credential store.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'

const accountKey = 'a'.repeat(64)
const model = 'gpt-6.1-sol'

export async function readChatGptJourneyConnection() {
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
  immutableRequirement: z.object({ data: z.object({ objective: z.string() }).passthrough() }),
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
    ['header', 'Header search accepts Plum without sign-in.'],
    ['detail', 'Searching for Apricot returns Apricot Jam and opens its detail page.'],
    ['empty', 'Searching for Kumquat shows No posts found without unrelated matches.'],
    [
      'blank',
      ask ? 'Clarify the empty query behavior.' : 'A blank submission shows All posts and leaves search usable.',
    ],
  ]
}

function charter(task: z.infer<typeof analysis>) {
  const objective = task.immutableRequirement.data.objective
  const inventory = objective.includes('inventory')
  const baseline = objective.includes('Explore heading')
  const dynamic = objective === 'Check dynamic search for posts'
  const ask = !inventory && !task.followup && !baseline
  const criteria = fixtureCriteria(dynamic, baseline, inventory, ask)
  const sourceRefs = Object.keys(task.immutableRequirement.data).map(field => 'intake.' + field)
  const requirements = criteria.map(([requirementId, statement]) => ({ requirementId, statement, sourceRefs }))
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
          included: [
            inventory ? '/inventory' : '/explore',
            ...(inventory || baseline || dynamic ? [] : ['/posts/apricot']),
          ],
          excluded: ['Sign-in'],
        },
        actors: ['Anonymous visitor'],
        requirements,
        obligations: requirements.map(({ requirementId, statement }) => ({
          obligationId: 'check-' + requirementId,
          requirementId,
          statement,
          acceptanceSignals: [statement],
        })),
        constraints: ['Only anonymous read-only browsing and search on the specified local fixture.'],
        assumptions: [],
        risks: [],
        acceptanceSignals: criteria.map(([, text]) => text),
        retiredRequirementIds: [],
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

function proposal(prompt: string) {
  const value = prompt
    .split('\n\n')
    .filter(line => line.startsWith('{'))
    .map(line => JSON.parse(line))
    .find(packet => packet.task || packet.role)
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
        (scenario: { behavioralIntent: { requirementIds: string[]; steps: unknown[] } }) => ({
          ...scenario,
          behavioralIntent: {
            ...scenario.behavioralIntent,
            coverageChecks: choices.coverageCriteria
              .filter((c: { requirementId: string }) =>
                scenario.behavioralIntent.requirementIds.includes(c.requirementId),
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
  runtime?: { journeyId: string },
) {
  // The checkout pilot supplies its own reviewed analysis. Leave the role unclaimed there.
  if (runtime && process.env.APPRAISE_E2E_CONTROLLED_DESIGN === '0') throw new Error('Disposable provider is offline.')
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
      return JSON.stringify(proposal(prompt))
    },
  }
}
