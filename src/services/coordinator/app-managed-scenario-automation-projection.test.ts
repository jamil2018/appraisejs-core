import { describe, expect, it } from 'vitest'
import { appManagedPreparationProjection } from './app-managed-scenario-automation-projection'
import { appManagedScenarioAutomationOutputSchema } from './app-managed-scenario-automation-contract'
import { builtInStepDefinitions } from '../../../packages/cucumber-runtime/src/step-definitions'
import { defaultOperationDefinitions } from '@/lib/operation-catalog'

const context = {
  cycleId: 'cycle-issued',
  portfolioId: 'portfolio-issued',
  portfolioRevisionId: 'revision-issued',
  discoveryRevisionId: 'discovery-issued',
  discoveryCompletionHash: `sha256:${'a'.repeat(64)}`,
  analysisCharter: {
    requirements: [
      { requirementId: 'REQ-A', statement: 'Checkout is visible.' },
      { requirementId: 'REQ-B', statement: 'The checkout page says Checkout.' },
    ],
  },
  targetObservation: { observations: [{ observationId: 'OBS-A' }, { observationId: 'OBS-B' }] },
  resourceResolution: { reusable: [{ resourceId: 'module:real' }], incompatible: [], stale: [], crossTarget: [] },
  revisionContext: null,
}
function candidate() {
  return appManagedScenarioAutomationOutputSchema.parse({
    toolName: 'quality_journey_scenarios_submit',
    arguments: {
      idempotencyKey: 'fixed-key',
      portfolio: {
        coverageRationale: 'Check two observed behaviors.',
        graph: { edges: [], sharedSetup: [] },
        scenarios: [
          {
            scenarioKey: 'checkout',
            behavioralIntent: {
              title: 'Checkout',
              narrative: 'Open checkout.',
              requirementIds: ['REQ-B', 'REQ-A'],
              expectedSignals: ['Checkout appears.'],
              coverageChecks: [0, 1].map(criterionIndex => ({
                criterionIndex,
                actionStepIndex: 0,
                assertionStepIndex: 0,
                wouldFailIf: 'The checkout heading is missing or has the wrong text.',
              })),
              steps: [{ action: 'Then checkout is displayed', expected: 'Checkout' }],
            },
            enrichment: {
              observationIds: ['OBS-B', 'OBS-A'],
              resourceAssumptionIds: ['module:real'],
              feasibilityNotes: [],
            },
          },
        ],
      },
    },
  })
}

describe('managed preparation projection', () => {
  function automator(
    operationId = 'browser.text.assertion.assert.element.equals.text',
    approvedStep = { action: 'Assert element equals text for locator confirmation', expected: 'Order confirmed' },
  ) {
    const operation = defaultOperationDefinitions.find(row => row.id === operationId)!
    const definition = builtInStepDefinitions.find(
      row => row.execution.kind === 'operation' && row.execution.handlerId === operation.handler.id,
    )!
    return appManagedPreparationProjection('AUTOMATOR', {
      stepDefinitions: [{ definition, definitionHash: `sha256:${'b'.repeat(64)}` }],
      operations: [operation],
      scenarios: [
        {
          scenarioRevisionId: 'scenario-issued',
          behavioralIntent: {
            steps: [{ stepId: 'step-issued', ...approvedStep }],
          },
        },
      ],
      resourceBindings: [{ id: 'locator:confirmation' }],
    })
  }
  function automation() {
    return appManagedScenarioAutomationOutputSchema.parse({
      toolName: 'quality_journey_automation_materialize',
      arguments: {
        idempotencyKey: 'fixed-key',
        scenarios: [
          {
            scenarioKey: 'scenario-1',
            steps: [
              {
                bindingId: 'binding-1',
                parameters: [
                  { name: 'elementName', type: 'locator', value: 'confirmation' },
                  { name: 'shouldEqual', type: 'boolean', value: true },
                  { name: 'elementText', type: 'string', value: 'Order confirmed' },
                ],
                testData: [],
                locatorRequirements: [],
              },
            ],
          },
        ],
      },
    })
  }
  it('gives the Automator the same ordered action contract enforced at submission', () => {
    const navigation = 'browser.navigation.navigate.to.environment.base.url'
    const projection = automator(navigation, {
      action: 'Open the checkout environment and reload the page',
      expected: 'Environment is open',
    })
    expect(projection.choices).toMatchObject({
      scenarios: [
        {
          behavioralIntent: {
            steps: [
              {
                sourceStepIndex: 0,
                approvedBinding: { kind: 'ACTION_SEQUENCE', operations: [navigation, 'browser.navigation.reload'] },
              },
            ],
          },
        },
      ],
    })
    const output = automation()
    if (output.toolName !== 'quality_journey_automation_materialize') throw new Error('Invalid fixture')
    output.arguments.scenarios[0].steps[0].parameters = []
    expect(() => projection.compile(output, 'fixed-key')).toThrow('changed an approved browser action')
  })

  it('binds configured environment navigation without accepting a provider URL', () => {
    const approved = { action: 'Navigate to environment base URL', expected: 'Environment is open' }
    const navigation = 'browser.navigation.navigate.to.environment.base.url'
    const output = automation()
    if (output.toolName !== 'quality_journey_automation_materialize') throw new Error('Invalid fixture')
    const step = output.arguments.scenarios[0].steps[0]
    step.parameters = []
    expect(automator(navigation, approved).compile(output, 'fixed-key').arguments).toMatchObject({
      scenarios: [{ steps: [{ operation: { id: navigation }, parameters: [] }] }],
    })
    step.parameters = [{ name: 'url', type: 'string', value: 'http://127.0.0.1:45123/checkout' }]
    expect(() => automator('browser.navigation.goto', approved).compile(output, 'fixed-key')).toThrow(
      'changed an approved browser action',
    )
  })

  it('supplies the frozen base navigation itself and rejects both a replacement and a changed assertion', () => {
    const navigation = 'browser.navigation.navigate.to.environment.base.url'
    const title = 'browser.browser.assertion.assert.page.title'
    const operations = [navigation, title, 'browser.navigation.goto'].map(id =>
      defaultOperationDefinitions.find(row => row.id === id)!,
    )
    const stepDefinitions = operations.map(operation => ({
      definition: builtInStepDefinitions.find(
        row => row.execution.kind === 'operation' && row.execution.handlerId === operation.handler.id,
      )!,
      definitionHash: `sha256:${'b'.repeat(64)}`,
    }))
    const projection = appManagedPreparationProjection(
      'AUTOMATOR',
      {
        stepDefinitions,
        operations,
        scenarios: [
          {
            scenarioRevisionId: 'scenario-issued',
            behavioralIntent: {
              steps: [
                { stepId: 'opening', action: 'Navigate to environment base URL', expected: 'Environment is open' },
                { stepId: 'check', action: 'Assert page title', expected: 'Receipt ready' },
              ],
            },
          },
        ],
        resourceBindings: [],
      },
      undefined,
      true,
    )
    expect(projection.appOwnedNavigation).toBe(true)
    const binding = (operationId: string) =>
      projection.choices.bindings!.find(row => row.operationId === operationId)!.bindingId
    const output = automation()
    if (output.toolName !== 'quality_journey_automation_materialize') throw new Error('Invalid fixture')
    const proposal = output.arguments.scenarios[0]
    const assertion = {
      ...proposal.steps[0],
      sourceStepIndex: 1,
      bindingId: binding(title),
      parameters: [{ name: 'expected', type: 'string' as const, value: 'Receipt ready' }],
    }
    proposal.steps = [assertion]
    expect(projection.compile(output, 'fixed-key').arguments).toMatchObject({
      scenarios: [
        {
          steps: [
            { sourceScenarioStepId: 'opening', operation: { id: navigation }, parameters: [] },
            { sourceScenarioStepId: 'check', operation: { id: title } },
          ],
        },
      ],
    })
    proposal.steps = [
      {
        ...assertion,
        sourceStepIndex: 0,
        bindingId: binding('browser.navigation.goto'),
        parameters: [{ name: 'url', type: 'string', value: 'http://127.0.0.1:45123/other' }],
      },
      assertion,
    ]
    expect(() => projection.compile(output, 'fixed-key')).toThrow('app-owned environment navigation')
    proposal.steps = [{ ...assertion, parameters: [{ name: 'expected', type: 'string', value: 'Wrong' }] }]
    expect(() => projection.compile(output, 'fixed-key')).toThrow('changed an approved browser assertion')
  })

  it('preserves the approved pathname operand and rejects a changed value, reference, or comparator', () => {
    const routeEquals = 'browser.navigation.assertion.assert.url.route.equals'
    const approved = { action: 'Verify the checkout route', expected: '/checkout' }
    const route = automator(routeEquals, approved)
    const submit = (projection: typeof route, name: string, value: unknown) =>
      projection.compile(
        appManagedScenarioAutomationOutputSchema.parse({
          toolName: 'quality_journey_automation_materialize',
          arguments: {
            idempotencyKey: 'fixed-key',
            scenarios: [
              {
                scenarioKey: 'scenario-1',
                steps: [
                  {
                    bindingId: 'binding-1',
                    sourceStepIndex: 0,
                    parameters: [{ name, type: 'string', value }],
                    testData: [],
                    locatorRequirements: [],
                  },
                ],
              },
            ],
          },
        }),
        'fixed-key',
      )

    expect(submit(route, 'route', '/checkout').arguments).toMatchObject({
      scenarios: [
        {
          steps: [
            {
              sourceScenarioStepId: 'step-issued',
              operation: { id: routeEquals },
              parameters: [{ name: 'route', value: '/checkout' }],
            },
          ],
        },
      ],
    })
    expect(() => submit(route, 'route', '/fixture-other')).toThrow('changed an approved browser assertion')
    expect(() => submit(route, 'route', { ref: 'environment', key: 'ROUTE' })).toThrow(
      'changed an approved browser assertion',
    )
    expect(() =>
      submit(automator('browser.browser.assertion.assert.url.contains', approved), 'expected', '/checkout'),
    ).toThrow('changed an approved browser assertion')
    expect(() =>
      submit(automator(routeEquals, { ...approved, expected: 'a checkout page is visible' }), 'route', '/checkout'),
    ).toThrow('review needs an explicit browser assertion')
  })

  it.each([
    ['browser.browser.assertion.assert.url.contains', 'Assert URL contains', '/checkout'],
    ['browser.browser.assertion.assert.full.url', 'Assert full URL', 'http://127.0.0.1:44081/checkout'],
    ['browser.browser.assertion.assert.page.title', 'Assert page title', 'Receipt'],
  ])('binds the reviewed literal for %s', (operation, action, expected) => {
    const projection = automator(operation, { action, expected })
    const output = automation()
    if (output.toolName !== 'quality_journey_automation_materialize') throw new Error('Invalid source fixture')
    const [scenario] = output.arguments.scenarios
    const [step] = scenario!.steps
    step!.parameters = [{ name: 'expected', type: 'string', value: expected }]
    expect(projection.compile(output, 'fixed-key').arguments).toMatchObject({
      scenarios: [{ steps: [{ parameters: [{ value: expected }] }] }],
    })
    step!.parameters[0]!.value = 'different'
    expect(() => projection.compile(output, 'fixed-key')).toThrow('changed an approved browser assertion')
  })

  it('projects frozen locator-typed inputs into canonical locator requirements without changing retained output', () => {
    const output = automation()
    const original = JSON.stringify(output)
    const projection = automator()
    const compiled = projection.compile(output, 'fixed-key')
    expect(compiled.arguments).toMatchObject({
      scenarios: [
        {
          scenarioRevisionId: 'scenario-issued',
          steps: [
            {
              sourceScenarioStepId: 'step-issued',
              parameters: [{ name: 'shouldEqual' }, { name: 'elementText' }],
              locatorRequirements: [
                {
                  parameterName: 'elementName',
                  locatorId: 'confirmation',
                  requirementId: expect.stringMatching(/^locator-requirement:/),
                },
              ],
            },
          ],
        },
      ],
    })
    expect(JSON.stringify(output)).toBe(original)
    expect(projection.compile(output, 'fixed-key')).toEqual(compiled)
    expect(projection.choices.bindings?.[0].inputs[0]).toMatchObject({ channel: 'locatorRequirements' })
  })
  it('rejects an invented locator and duplicate locator channels before canonical submission', () => {
    const output = automation()
    if (output.toolName !== 'quality_journey_automation_materialize') throw new Error('Invalid fixture')
    output.arguments.scenarios[0].steps[0].parameters[0].value = 'another-target'
    expect(() => automator().compile(output, 'fixed-key')).toThrow('outside the frozen resources')
    output.arguments.scenarios[0].steps[0].parameters[0].value = 'confirmation'
    output.arguments.scenarios[0].steps[0].locatorRequirements = [
      { requirementId: 'duplicate', parameterName: 'elementName', locatorId: 'confirmation' },
    ]
    expect(() => automator().compile(output, 'fixed-key')).toThrow('inputs do not match')
  })
  it('rejects repeating an approved standalone assertion', () => {
    const output = automation()
    if (output.toolName !== 'quality_journey_automation_materialize') throw new Error('Invalid fixture')
    const step = { ...output.arguments.scenarios[0].steps[0], sourceStepIndex: 0 }
    output.arguments.scenarios[0].steps = [step, step]
    expect(() => automator().compile(output, 'fixed-key')).toThrow('changed an approved browser assertion')
  })

  it('requires review for the same free-form title check regardless of the proposed operation', () => {
    const freeform = { action: 'Confirm the browser shows the correct title for this page', expected: 'Receipt ready' }
    for (const operation of ['browser.navigation.reload', 'browser.browser.assertion.assert.page.title']) {
      const output = automation()
      if (output.toolName !== 'quality_journey_automation_materialize') throw new Error('Invalid fixture')
      output.arguments.scenarios[0].steps[0].parameters =
        operation === 'browser.navigation.reload' ? [] : [{ name: 'expected', type: 'string', value: 'Receipt ready' }]
      expect(() => automator(operation, freeform).compile(output, 'fixed-key')).toThrow(
        'needs an explicit browser assertion',
      )
    }
  })

  it('rejects interactive supplemental selectors and unresolved runtime locators before a claim', () => {
    const output = automation()
    if (output.toolName !== 'quality_journey_automation_materialize') throw new Error('Invalid fixture')
    const step = output.arguments.scenarios[0].steps[0]
    step.parameters = []
    step.locatorRequirements = [
      {
        requirementId: 'injected',
        parameterName: 'target',
        runtimeParameter: true,
        reviewedSelector: { selector: 'css=main > p', reason: 'Operator observation of the fixture paragraph.' },
      },
    ]
    expect(() => automator('browser.mouse.click').compile(output, 'fixed-key')).toThrow('noninteractive observation')
    const visible = automator('browser.assertions.visible', {
      action: 'Assert visible selector css=main > p',
      expected: 'Element is visible',
    })
    expect(() => visible.compile(output, 'fixed-key')).not.toThrow()
    delete step.locatorRequirements[0].reviewedSelector
    expect(() => visible.compile(output, 'fixed-key')).toThrow('exact reviewed supplemental selector or frozen locator')
  })
  it('prepares an interactive operation with its exact approved locator and rejects a later locator', () => {
    const output = automation()
    if (output.toolName !== 'quality_journey_automation_materialize') throw new Error('Invalid fixture')
    const step = output.arguments.scenarios[0].steps[0]
    step.parameters = []
    step.locatorRequirements = [{ requirementId: 'reviewed-click', parameterName: 'target', locatorId: 'confirmation' }]
    const projection = automator('browser.mouse.click', {
      action: 'Click locator confirmation',
      expected: 'Click performed',
    })
    expect(projection.choices).toMatchObject({ locatorIds: ['confirmation'] })
    expect(projection.compile(output, 'fixed-key').arguments).toMatchObject({
      scenarios: [
        {
          steps: [
            {
              sourceScenarioStepId: 'step-issued',
              locatorRequirements: [{ locatorId: 'confirmation', parameterName: 'target' }],
            },
          ],
        },
      ],
    })
    step.locatorRequirements[0].locatorId = 'added-after-approval'
    expect(() => projection.compile(output, 'fixed-key')).toThrow('outside the frozen resources')
  })
  it('injects immutable identities and canonicalizes reference order without asking the model for hashes', () => {
    const projection = appManagedPreparationProjection('TEST_SCENARIO_DESIGNER', context)
    const compiled = projection.compile(candidate(), 'fixed-key')
    expect(compiled).toEqual(projection.compile(candidate(), 'fixed-key'))
    expect(compiled.arguments).toMatchObject({
      portfolio: {
        portfolioId: 'portfolio-issued',
        portfolioRevisionId: 'revision-issued',
        cycleId: 'cycle-issued',
        discoveryRevisionId: 'discovery-issued',
        discoveryCompletionHash: context.discoveryCompletionHash,
        scenarios: [
          {
            stableScenarioId: expect.stringMatching(/^scenario:/),
            scenarioRevisionId: expect.stringMatching(/^scenario-revision:/),
            behavioralIntent: {
              requirementIds: ['REQ-A', 'REQ-B'],
              steps: [{ stepId: expect.stringMatching(/^scenario-step:/) }],
            },
            enrichment: { observationIds: ['OBS-A', 'OBS-B'] },
          },
        ],
      },
    })
    expect(compiled.arguments).not.toHaveProperty('journeyId')
  })
  it('rejects invented evidence and changed submission identity before canonical submission', () => {
    const projection = appManagedPreparationProjection('TEST_SCENARIO_DESIGNER', context)
    const call = candidate()
    if (call.toolName !== 'quality_journey_scenarios_submit') throw new Error('Invalid test fixture')
    call.arguments.portfolio.scenarios[0].enrichment.observationIds = ['invented']
    expect(() => projection.compile(call, 'fixed-key')).toThrow('outside completed Discovery')
    expect(() => projection.compile(candidate(), 'changed-key')).toThrow('fixed submission identity')
  })
  it('rejects model-supplied immutable metadata rather than silently treating it as authority', () => {
    const call = candidate()
    if (call.toolName !== 'quality_journey_scenarios_submit') throw new Error('Invalid test fixture')
    expect(() =>
      appManagedScenarioAutomationOutputSchema.parse({
        ...call,
        arguments: {
          ...call.arguments,
          portfolio: { ...call.arguments.portfolio, discoveryCompletionHash: context.discoveryCompletionHash },
        },
      }),
    ).toThrow()
  })
})
