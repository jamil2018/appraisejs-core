import { describe, expect, it } from 'vitest'
import { defaultOperationDefinitions } from '@/lib/operation-catalog'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { type DesignProbe } from '@/lib/quality-journey/designer'
import { scenarioPortfolioSchema } from '@/lib/quality-journey/scenario-contracts'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import { appManagedPreparationProjection } from './app-managed-scenario-automation-projection'
import { appManagedScenarioAutomationNativeOutputSchema } from './app-managed-scenario-automation-contract'
import {
  designOperationIds,
  designPlan,
  designProof,
  matchesDesignMapping,
  designMapping,
  designPin,
} from './journey-design-gates'
import { pinnedPlan } from './journey-design-gates-service'

const origin = 'https://fixture.invalid'
const examples: DesignProbe[] = [
  { id: 'header', route: '/explore', region: 'header', kind: 'fill', query: 'Plum', requirementIds: ['header'] },
  {
    id: 'catalog',
    route: '/inventory',
    region: 'header',
    kind: 'activate',
    fieldName: 'Open catalog',
    targetRole: 'link',
    expected: 'Product catalog',
    requirementIds: ['catalog'],
  },
  {
    id: 'filter',
    route: '/inventory',
    region: 'main',
    kind: 'type',
    fieldName: 'Filter inventory',
    targetRole: 'textbox',
    query: 'Plum',
    expected: 'One product',
    requirementIds: ['filter'],
  },
  {
    id: 'detail',
    route: '/explore',
    kind: 'detail',
    detailRoute: '/posts/apricot',
    query: 'Apricot',
    expected: 'Apricot Jam',
    requirementIds: ['detail'],
  },
  {
    id: 'empty',
    route: '/explore',
    kind: 'empty',
    query: 'Kumquat',
    expected: 'No posts found',
    requirementIds: ['empty'],
  },
  { id: 'blank', route: '/explore', kind: 'blank', expected: 'All posts', requirementIds: ['blank'] },
  { id: 'stock', route: '/inventory', kind: 'inspect', expected: 'Show stock', requirementIds: ['stock'] },
]
const plans = examples.map(probe => ({
  discoveryObservationId: 'obs-' + probe.id,
  ...designPlan(origin, {
    probe,
    id: 'verification-' + probe.id,
    observationId: 'observed-' + probe.id,
    claimRevisionId: 'claim-' + probe.id,
    evidenceHash: hashCanonical(probe),
    bindings:
      probe.kind === 'activate'
        ? { field: 'header a', result: 'h1', destination: '/products?view=all#top' }
        : probe.kind === 'type'
          ? { field: 'main input', result: 'output' }
          : {
              field: probe.region === 'header' ? 'header input' : 'main input',
              submit: 'form button',
              link: 'main a',
              result: probe.kind === 'inspect' ? 'button' : 'h1',
              emptyResults: 'article',
              usable: 'main input',
            },
  }),
}))
const resources = [...new Set(plans.flatMap(plan => plan.resources))]
function designer() {
  return appManagedPreparationProjection('TEST_SCENARIO_DESIGNER', {
    cycleId: 'cycle',
    portfolioId: 'portfolio',
    portfolioRevisionId: 'revision',
    discoveryRevisionId: 'discovery',
    discoveryCompletionHash: hashCanonical('discovery'),
    analysisCharter: {
      obligations: [
        {
          requirementId: 'catalog',
          statement: 'Click “Open catalog” in the header.',
          acceptanceSignals: ['“Product catalog” appears.'],
        },
        {
          requirementId: 'filter',
          statement: 'Type “Plum” into “Filter inventory” in the main area.',
          acceptanceSignals: ['“One product” appears.'],
        },
      ],
      requirements: examples.map(probe => ({
        requirementId: probe.id,
        statement: probe.kind === 'inspect' ? 'Show stock is visible.' : 'Verify ' + (probe.expected ?? probe.query),
      })),
    },
    resourceResolution: {
      reusable: resources.map(resourceId => ({ resourceId })),
      incompatible: [],
      crossTarget: [],
      stale: [],
    },
    targetObservation: { observations: examples.map(probe => ({ observationId: 'obs-' + probe.id })) },
    designPlans: plans,
  })
}
function propose() {
  const view = designer()
  if (!('designScenarios' in view.choices)) throw new Error('Missing design scenarios')
  const input = appManagedScenarioAutomationNativeOutputSchema.parse({
    toolName: 'quality_journey_scenarios_submit',
    arguments: {
      idempotencyKey: 'fixed',
      portfolio: {
        coverageRationale: 'Check the approved examples separately and open each page from a fresh session.',
        graph: { edges: [], sharedSetup: [] },
        scenarios: view.choices.designScenarios?.map((s, criterionIndex) => ({
          ...s,
          behavioralIntent: {
            ...s.behavioralIntent,
            coverageChecks: [
              {
                criterionIndex,
                actionStepIndex: 1,
                assertionStepIndex: s.behavioralIntent.steps.length - 1,
                wouldFailIf: 'The observed example does not produce the specified visible outcome.',
              },
            ],
          },
        })),
      },
    },
  })
  if (input.toolName !== 'quality_journey_scenarios_submit') throw new Error('Bad proposal fixture')
  return { view, input }
}
function portfolio() {
  const { view, input } = propose()
  const call = view.compile(input, 'fixed')
  if (!('portfolio' in call.arguments)) throw new Error('Bad proposal fixture')
  return scenarioPortfolioSchema.parse({
    ...call.arguments.portfolio,
    journeyId: 'journey',
    targetProjectId: 'project',
  })
}

describe('verified design gates', () => {
  it('uses Enter for both formless and legacy searches with no submit control', () => {
    const { check } = plans.find(plan => plan.check.probe.kind === 'empty')!
    for (const mode of [undefined, 'native', 'keyboard']) {
      const plan = designPlan(origin, {
        ...check,
        bindings: { ...check.bindings, mode, submit: undefined },
      })
      expect(plan.steps[2].actions[0]).toEqual({
        id: 'browser.keyboard.press.key.on.element',
        css: check.bindings.field,
        parameters: { key: 'Enter' },
      })
    }
  })
  it('grounds distinct examples, pins exact claims and expands the reviewed source order without exposing selectors to the provider', () => {
    const { scenarios } = portfolio()
    expect(scenarios).toHaveLength(examples.length)
    expect(JSON.stringify(designer().choices)).not.toContain('header input')
    for (const scenario of scenarios) {
      const pin = designProof(scenario)!
      const id = scenario.behavioralIntent.requirementIds![0]
      expect(pin).toMatchObject({
        claimRevisionId: 'claim-' + id,
        verificationId: 'verification-' + id,
        observationId: 'observed-' + id,
      })
      expect(scenario.enrichment.observationIds).toEqual(['obs-' + id])
      expect(pin.operations).toHaveLength(scenario.behavioralIntent.steps.length)
      const mapped = designMapping(pinnedPlan(scenario, plans, 0), scenario)
      expect(matchesDesignMapping(scenario, mapped)).toBe(true)
      expect(mapped.steps[0].operation.id).toEqual('browser.navigation.goto')
      if (id === 'catalog' || id === 'filter') {
        const click = id === 'catalog'
        const steps = mapped.steps.slice(2)
        expect(steps.map(step => step.operation.id)).toEqual([
          click ? 'browser.mouse.click' : 'browser.forms.fill',
          'browser.synchronization.wait.for.element.state',
          'browser.assertions.visible',
          'browser.text.assertion.assert.element.equals.text',
        ])
        const result = click ? 'css=h1' : 'css=output'
        expect(steps.map(step => step.locatorRequirements[0].reviewedSelector?.selector)).toEqual([
          click ? 'css=header a' : 'css=main input',
          result,
          result,
          result,
        ])
        expect(steps[0].parameters).toEqual(click ? [] : [{ name: 'value', type: 'string', value: 'Plum' }])
        expect(steps.at(-1)?.parameters).toContainEqual({
          name: 'elementText',
          type: 'string',
          value: click ? 'Product catalog' : 'One product',
        })
        expect(scenario.behavioralIntent.title).toBe(
          click ? 'Click “Open catalog”' : 'Type “Plum” in “Filter inventory”',
        )
      }
      if (id === 'empty')
        expect(mapped.steps.at(-1)?.parameters).toContainEqual({ name: 'expected', type: 'number', value: 0 })
      if (id === 'blank')
        expect(mapped.steps.at(-1)?.operation.id).toEqual('browser.element.state.assertion.assert.element.enabled')
      if (id === 'detail')
        expect(mapped.steps.map(s => s.operation.id).filter(id => id === 'browser.mouse.click')).toHaveLength(2)
      if (id === 'header')
        expect(mapped.steps.at(-1)?.locatorRequirements[0]?.reviewedSelector?.selector).toEqual('css=header input')
    }
  })
  it('rejects missing or falsely attributed coverage and placeholder steps, signals, outcomes and descriptions', () => {
    const { view, input } = propose()
    const scenarios = input.arguments.portfolio.scenarios
    const intent = scenarios[0].behavioralIntent
    for (const mutate of [
      () => {
        intent.steps[1].action = 'TBD'
      },
      () => {
        intent.steps[1].expected = 'Works as expected'
      },
      () => {
        intent.expectedSignals = ['OK']
      },
      () => {
        intent.requirementIds = ['stock']
      },
      () => {
        intent.title = 'The visitor can purchase an item'
      },
      () => {
        intent.narrative = 'The visitor completes checkout.'
      },
      () => {
        intent.title = 'placeholder'
      },
      () => {
        intent.narrative = 'Step 1'
      },
      () => {
        scenarios.pop()
      },
    ]) {
      const backup = structuredClone(scenarios)
      mutate()
      expect(() => view.compile(input, 'fixed')).toThrow(/correction/)
      Object.assign(intent, backup[0].behavioralIntent)
    }
  })
  it('rejects placeholder examples even when the page contains that literal', () => {
    const check = plans.at(-1)!.check
    expect(() => designPlan(origin, { ...check, probe: { ...check.probe, expected: 'TBD' } })).toThrow(
      /expected|action/,
    )
  })
  it('blocks supersession, modified review data and locator transplants, keeping unchanged approval context stable across revisions', () => {
    const scenario = portfolio().scenarios[0]
    const plan = pinnedPlan(scenario, plans, 0)
    const mapped = designMapping(plan, scenario)
    const successor = { ...scenario, scenarioRevisionId: 'successor' }
    expect(designPin(plan, successor)).toBe(scenario.enrichment.feasibilityNotes[0])
    expect(() =>
      pinnedPlan(scenario, [{ ...plan, check: { ...plan.check, claimRevisionId: 'replacement' } }], 0),
    ).toThrow(/enrichment/)
    expect(() => matchesDesignMapping(successor, { ...mapped, scenarioRevisionId: 'successor' })).toThrow(/locator/)
    mapped.steps[0].parameters[0].value = 'https://other.invalid'
    expect(matchesDesignMapping(scenario, mapped)).toBe(false)
  })
  it('only accepts every exact mapping, preserving evidence at compilation and recovery', () => {
    const { scenarios } = portfolio()
    const operations = defaultOperationDefinitions.filter(row => designOperationIds.some(id => id === row.id))
    const stepDefinitions = builtInStepDefinitions
      .filter(row => designOperationIds.some(id => id === row.identity.id))
      .map(definition => ({ definition, definitionHash: computeStepReferenceHash(definition) }))
    const view = appManagedPreparationProjection('AUTOMATOR', {
      operations,
      stepDefinitions,
      scenarios,
      designPlans: plans,
      resourceBindings: resources.map(id => ({ id })),
    })
    if (!('designMappings' in view.choices)) throw new Error('Missing design mappings')
    expect(JSON.stringify(view.choices)).not.toContain('css=')
    const input = appManagedScenarioAutomationNativeOutputSchema.parse({
      toolName: 'quality_journey_automation_materialize',
      arguments: { idempotencyKey: 'fixed', scenarios: view.choices.designMappings },
    })
    if (input.toolName !== 'quality_journey_automation_materialize') throw new Error('Bad mapping fixture')
    const call = view.compile(input, 'fixed')
    expect(call.arguments).toEqual({
      idempotencyKey: 'fixed',
      scenarios: scenarios.map((scenario, index) => designMapping(pinnedPlan(scenario, plans, index), scenario)),
    })
    input.arguments.scenarios[0].steps[0].parameters.push({
      name: 'url',
      type: 'string',
      value: 'https://other.invalid',
    })
    expect(() => view.compile(input, 'fixed')).toThrow(/steps\[0\]/)
  })
})
