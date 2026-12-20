import { plainMainLinkSelector } from '../../../packages/cucumber-runtime/src/verified-document'
import {
  missingDesignCoverage,
  pairedRootHeading,
  passiveRootLink,
  type CoverageCharter,
} from '@/lib/quality-journey/requirement-coverage'
import { searchSteps, visitorStep, queryDescription } from '@/lib/quality-journey/search-steps'
import { designPinSchema as pinSchema } from '@/lib/quality-journey/designer-pin'
import { z } from 'zod'
import { canonicalContractJson as json } from '@/lib/catalog-contracts'
import { defaultOperationDefinitions } from '@/lib/operation-catalog'
import { hashCanonical as hash } from '@/lib/quality-journey/analysis-contracts'
import {
  automationScenarioMaterializationSchema,
  operatorLocatorRequirementId,
} from '@/lib/quality-journey/automation-contracts'
import type { DesignProbe } from '@/lib/quality-journey/designer'
import type { ScenarioPortfolio } from '@/lib/quality-journey/scenario-contracts'
import { ServiceError } from '@/services/shared/errors'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
  validateStepInvocationInputs,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import type { ObserverCheck } from './journey-observer-contract'

const operation = {
  goto: 'browser.navigation.goto',
  route: 'browser.navigation.assertion.assert.url.route.equals',
  fill: 'browser.forms.fill',
  value: 'browser.assertions.value',
  visible: 'browser.assertions.visible',
  text: 'browser.text.assertion.assert.element.equals.text',
  clear: 'browser.input.clear',
  click: 'browser.mouse.click',
  count: 'browser.element.property.assertion.assert.element.count',
  enabled: 'browser.element.state.assertion.assert.element.enabled',
  enter: 'browser.keyboard.press.key.on.element',
  wait: 'browser.synchronization.wait.for.element.state',
} as const
export const designOperationIds = Object.values(operation)
type Operation = (typeof designOperationIds)[number]
type Scenario = ScenarioPortfolio['scenarios'][number]
type Materialization = z.infer<typeof automationScenarioMaterializationSchema>
type Step = Materialization['steps'][number]
type Check = {
  id: string
  reusableSearchField?: boolean
  claimRevisionId: string
  observationId: string
  evidenceHash: string
  probe: DesignProbe
  bindings: ObserverCheck['bindings']
}
type Action = { id: Operation; css?: string; parameters?: Record<string, string | boolean | number> }
const kind = pinSchema.shape.kind.value
export class DesignFieldError extends ServiceError {
  constructor(
    readonly field: string,
    reason: string,
  ) {
    super(`Scenario design needs a correction at ${field}. ${reason}`, 'CONFLICT', 409, { field })
  }
}
function required(value: string | undefined, field: string) {
  if (!value?.trim()) throw new DesignFieldError(field, 'Inspect this target again or provide an approved example.')
  return value
}
function route(path: string): Action {
  if (path.toLowerCase() !== path || !/^\/(?!\/)[a-z0-9_/-]*$/.test(path))
    throw new DesignFieldError('route', 'The frozen route assertion cannot reproduce this path.')
  return { id: operation.route, parameters: { route: path } }
}
function visible(css: string): Action[] {
  return [
    { id: operation.wait, css, parameters: { state: 'visible' } },
    { id: operation.visible, css },
  ]
}
function exact(css: string, text: string): Action[] {
  return [...visible(css), { id: operation.text, css, parameters: { shouldEqual: true, elementText: text } }]
}

/** Only Appraise-owned transition evidence and approved public examples enter these templates. */
function behavior(origin: string, { probe, bindings }: Check) {
  const steps: Array<{ action: string; expected: string; actions: Action[] }> = []
  const add = (action: string, expected: string, ...actions: Action[]) => steps.push({ action, expected, actions })
  add(
    ...visitorStep(probe.route),
    { id: operation.goto, parameters: { url: new URL(probe.route, origin).href } },
    route(probe.route),
  )
  if (probe.kind === 'inspect') {
    const expected = required(probe.expected, 'expected')
    if (probe.targetRole === 'searchbox' || probe.targetRole === 'textbox') {
      const css = required(bindings.result, 'bindings.result')
      add(`Find the “${expected}” field`, 'The field is visible and enabled.', ...visible(css), {
        id: operation.enabled,
        css,
        parameters: { expected: true },
      })
      return steps
    }
    // This special case proves literal visible link text. A label, descendant,
    // role override or hidden ancestor could change the accessible name.
    const result = required(bindings.result, 'bindings.result')
    const css =
      probe.id === 'inspect_root_link' && probe.targetRole === 'link' && probe.region === 'main' && probe.route === '/'
        ? result + plainMainLinkSelector
        : result
    add(
      probe.id === 'inspect_root_link' && probe.targetRole === 'link' && probe.region === 'main' && probe.route === '/'
        ? `Find the “${expected}” link in the main area`
        : `Find “${expected}” on the page`,
      `“${expected}” is visible.`,
      ...exact(css, expected),
    )
    return steps
  }
  const field = required(bindings.field, 'bindings.field')
  if (probe.kind === 'activate' || probe.kind === 'type') {
    const target = required(probe.fieldName, 'fieldName')
    const text = required(probe.expected, 'expected')
    const value = probe.kind === 'type' ? required(probe.query, 'query') : undefined
    add(
      value ? `Type ${queryDescription(probe)} in “${target}”` : `Click “${target}”`,
      `“${text}” is visible.`,
      value ? { id: operation.fill, css: field, parameters: { value } } : { id: operation.click, css: field },
      ...exact(required(bindings.result, 'bindings.result'), text),
    )
    return steps
  }
  const search = searchSteps(probe)
  if (probe.initialQuery) {
    const value = probe.initialQuery
    add(
      ...search.shift()!,
      ...visible(field),
      { id: operation.fill, css: field, parameters: { value } },
      { id: operation.value, css: field, parameters: { value } },
    )
  }
  const [inputStep, submitStep, detailStep] = search
  if (probe.kind === 'blank') {
    add(
      ...inputStep,
      ...visible(field),
      { id: operation.clear, css: field },
      { id: operation.value, css: field, parameters: { value: '' } },
    )
  } else {
    const value = required(probe.query, 'query')
    add(
      ...inputStep,
      ...visible(field),
      { id: operation.fill, css: field, parameters: { value } },
      { id: operation.value, css: field, parameters: { value } },
    )
  }
  if (probe.kind === 'fill') return steps
  const text = required(probe.expected, 'expected')
  if (probe.live) {
    add(...submitStep, ...exact(required(bindings.result, 'bindings.result'), text))
    return steps
  }
  const submit: Action = bindings.submit
    ? { id: operation.click, css: bindings.submit }
    : { id: operation.enter, css: field, parameters: { key: 'Enter' } }
  const signal = required(probe.kind === 'detail' ? bindings.link : bindings.result, 'bindings.result')
  const actions: Action[] = [submit, ...exact(signal, text)]
  if (probe.kind === 'empty') {
    actions.push({
      id: operation.count,
      css: required(bindings.emptyResults, 'bindings.emptyResults'),
      parameters: { expected: 0 },
    })
  }
  if (probe.kind === 'blank') {
    const usable = required(bindings.usable, 'bindings.usable')
    actions.push(...visible(usable), { id: operation.enabled, css: usable, parameters: { expected: true } })
  }
  if (probe.retainQuery) {
    actions.push(...visible(field), {
      id: operation.value,
      css: field,
      parameters: { value: required(probe.query, 'query') },
    })
  }
  add(...submitStep, ...actions)
  if (probe.kind === 'detail') {
    const detail = required(probe.detailRoute, 'detailRoute')
    add(
      ...detailStep,
      { id: operation.click, css: signal },
      route(detail),
      ...exact(required(bindings.result, 'bindings.result'), text),
    )
  }
  return steps
}

export function designPlan(origin: string, check: Check) {
  const steps = behavior(origin, check)
  for (const [index, step] of steps.entries()) {
    requireConcrete(step.action, `steps[${index}].action`)
    requireConcrete(step.expected, `steps[${index}].expected`)
  }
  const operations = steps.map(step => step.actions.map(action => action.id))
  const resources = [...new Set(operations.flat().flatMap(id => [`operation:${id}:1`, `step:${id}:1`]))].sort()
  const { probe } = check
  const title = {
    activate: steps[1].action,
    type: steps[1].action,
    inspect: `Find “${probe.expected}”`,
    fill: `Enter text in the ${probe.region === 'header' ? 'header' : 'page'} search field`,
    search: probe.initialQuery
      ? probe.dataRule?.setup === 'TYPO'
        ? 'Correct a typo in the search field'
        : 'Replace the current search with another record'
      : `Search for ${queryDescription(probe)}`,
    detail: `Find and open “${probe.expected}”`,
    empty: `Search with no matches for ${queryDescription(probe)}${probe.live ? ' while typing' : ''}`,
    blank: 'Submit an empty search',
  }[probe.kind]
  const intent = {
    title,
    narrative: steps
      .slice(1)
      .map(step => step.action + '.')
      .join(' '),
    requirementIds: [...new Set(probe.requirementIds)].sort(),
    steps: steps.map(({ action, expected }) => ({ action, expected })),
    expectedSignals: steps.map(({ expected }) => expected),
  }
  return { check, steps, operations, resources, intent }
}
type SinglePlan = ReturnType<typeof designPlan> & { discoveryObservationId: string }
export type DesignPlan = SinglePlan &
  ({ searchSetup?: never; followUpCriterion?: never } | { searchSetup: SinglePlan; followUpCriterion: number })

export function designScenarioKey(plan: DesignPlan) {
  return plan.searchSetup ? 'search_follow_up_' + plan.followUpCriterion : plan.check.probe.id
}

export function designObservations(plan: DesignPlan) {
  return plan.searchSetup
    ? [plan.searchSetup.discoveryObservationId, plan.discoveryObservationId].sort()
    : [plan.discoveryObservationId]
}

// Both checks retain their own evidence. Only the opening navigation of the
// second check is omitted so its assertion runs in the first search's state.
export function repeatSearch(setup: SinglePlan, result: SinglePlan, criterion: number): DesignPlan {
  const steps = [...setup.steps, ...result.steps.slice(1)]
  return {
    ...result,
    searchSetup: setup,
    followUpCriterion: criterion,
    steps,
    operations: steps.map(step => step.actions.map(action => action.id)),
    resources: [...new Set([...setup.resources, ...result.resources])].sort(),
    intent: {
      ...result.intent,
      title: result.intent.title + ' after a completed search',
      narrative: setup.intent.narrative + ' ' + result.intent.narrative,
      steps: steps.map(({ action, expected }) => ({ action, expected })),
      expectedSignals: steps.map(({ expected }) => expected),
    },
  }
}

function mapping(action: Action, stepId: string, revisionId: string, evidenceHash: string): Step {
  const { id, css, parameters = {} } = action
  const op = defaultOperationDefinitions.find(row => row.id === id && row.version === '1')
  const def = builtInStepDefinitions.find(row => row.identity.id === id && row.identity.version === '1')
  if (
    !op ||
    !def ||
    def.execution.kind !== 'operation' ||
    def.execution.handlerId !== op.handler.id ||
    def.execution.handlerVersion !== op.handler.version
  )
    throw new DesignFieldError('stepDefinition', 'No compatible built-in operation is available.')
  const locator = op.inputs.find(input => input.type === 'locator')
  const reviewedSelector = css
    ? {
        selector: 'css=' + css,
        reason: css.startsWith(':text-is(')
          ? 'Check the exact approved text during execution.'
          : 'Verified by the current Journey in the approved environment.',
        evidenceHash,
      }
    : null
  const locatorRequirements =
    reviewedSelector && locator
      ? [
          {
            requirementId: operatorLocatorRequirementId(revisionId, reviewedSelector),
            parameterName: locator.name,
            runtimeParameter: true,
            reviewedSelector,
          },
        ]
      : []
  const inputs = {
    ...parameters,
    ...Object.fromEntries(locatorRequirements.map(row => [row.parameterName, row.requirementId])),
  }
  validateStepInvocationInputs(def, inputs)
  return {
    sourceScenarioStepId: stepId,
    stepDefinition: { id, version: '1', definitionHash: computeStepReferenceHash(def) },
    operation: { id, version: '1', handler: op.handler },
    parameters: Object.entries(parameters).map(([name, value]) => ({ name, type: typeof value, value })),
    testData: [],
    locatorRequirements,
  }
}

export function designMapping(
  plan: DesignPlan,
  scenario: Pick<Scenario, 'scenarioRevisionId' | 'behavioralIntent'>,
): Materialization {
  const {
    scenarioRevisionId,
    behavioralIntent: { steps },
  } = scenario
  return automationScenarioMaterializationSchema.parse({
    scenarioRevisionId,
    steps: plan.steps.flatMap(({ actions }, index) =>
      actions.map(action =>
        mapping(
          action,
          steps[index]!.stepId,
          scenarioRevisionId,
          plan.searchSetup && index < plan.searchSetup.steps.length
            ? plan.searchSetup.check.evidenceHash
            : plan.check.evidenceHash,
        ),
      ),
    ),
  })
}

// Operator locator keys include the revision id. Normalize only that derived key so an unchanged
// successor keeps its approval. Re-derive and compare every key when consuming the actual mapping.
function digest(mapping: Materialization) {
  return hash(
    mapping.steps.map(step => ({
      ...step,
      locatorRequirements: step.locatorRequirements.map(row => {
        if (
          !row.reviewedSelector ||
          row.requirementId !== operatorLocatorRequirementId(mapping.scenarioRevisionId, row.reviewedSelector)
        )
          throw new DesignFieldError('locatorRequirements', 'The locator is not bound to this scenario revision.')
        return {
          parameterName: row.parameterName,
          runtimeParameter: row.runtimeParameter,
          reviewedSelector: row.reviewedSelector,
        }
      }),
    })),
  )
}
function verification({ id: verificationId, claimRevisionId, observationId, evidenceHash }: Check) {
  return { verificationId, claimRevisionId, observationId, evidenceHash }
}
export function designPin(plan: DesignPlan, scenario: Pick<Scenario, 'scenarioRevisionId' | 'behavioralIntent'>) {
  return json(
    pinSchema.parse({
      kind,
      ...verification(plan.check),
      ...(plan.searchSetup && { searchSetup: verification(plan.searchSetup.check) }),
      operations: plan.operations,
      ...((plan.check.probe.dataRule || plan.searchSetup?.check.probe.dataRule) && {
        publicDataHash: hash([
          'public-record/v1',
          plan.searchSetup?.check.probe.dataRule ?? null,
          plan.check.probe.dataRule ?? null,
        ]),
      }),
      mappingHash: digest(designMapping(plan, scenario)),
    }),
  )
}
export function designProof(scenario: Scenario) {
  const note = scenario.enrichment.feasibilityNotes[0]
  if (!note?.startsWith('{')) return null
  try {
    const parsed = pinSchema.safeParse(JSON.parse(note))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
export function matchesDesignMapping(scenario: Scenario, mapping: Materialization) {
  const proof = designProof(scenario)
  return !!proof && mapping.scenarioRevisionId === scenario.scenarioRevisionId && proof.mappingHash === digest(mapping)
}
function assignedCriteria(plan: DesignPlan) {
  return plan.followUpCriterion === undefined ? plan.check.probe.criterionIndices : [plan.followUpCriterion]
}
function rootChecks(plan: DesignPlan, charter: CoverageCharter) {
  const pair = pairedRootHeading(charter)
  if (!pair || plan.steps.length !== 2 || missingDesignCoverage(charter, [plan.check.probe])) return
  return {
    coverageChecks: [
      {
        criterionIndex: pair.loadIndex,
        actionStepIndex: 0,
        assertionStepIndex: 0,
        wouldFailIf: 'The browser lands on a different path instead of the root page.',
      },
      {
        criterionIndex: pair.headingIndex,
        actionStepIndex: 0,
        assertionStepIndex: 1,
        wouldFailIf: 'The expected heading is missing or its visible text differs.',
      },
    ],
  }
}

function rootLinkChecks(plan: DesignPlan, charter: CoverageCharter) {
  const probe = plan.check.probe
  const link = passiveRootLink(charter, probe.expected ?? '')
  if (
    !link ||
    probe.id !== 'inspect_root_link' ||
    probe.kind !== 'inspect' ||
    probe.route !== '/' ||
    probe.region !== 'main' ||
    probe.targetRole !== 'link' ||
    plan.steps.length !== 2 ||
    missingDesignCoverage(charter, [probe])
  )
    return
  return {
    coverageChecks: [
      {
        criterionIndex: link.criterionIndex,
        actionStepIndex: 0,
        assertionStepIndex: 1,
        wouldFailIf: 'The selected main-area link is absent or its visible text differs.',
      },
    ],
  }
}

export function designChoices(plans: DesignPlan[], charter: CoverageCharter) {
  return plans.map(plan => ({
    ...(assignedCriteria(plan) && { criterionIndices: assignedCriteria(plan) }),
    scenarioKey: designScenarioKey(plan),
    behavioralIntent: {
      ...plan.intent,
      ...rootChecks(plan, charter),
      ...rootLinkChecks(plan, charter),
      ...((plan.check.probe.kind === 'search' || plan.check.probe.kind === 'empty') &&
        plan.check.probe.dataRule &&
        !plan.searchSetup &&
        plan.check.probe.criterionIndices && {
          coverageChecks: plan.check.probe.criterionIndices.map(criterionIndex => ({
            criterionIndex,
            actionStepIndex: plan.steps.length - 2,
            assertionStepIndex: plan.steps.length - 1,
            wouldFailIf:
              plan.check.probe.kind === 'empty'
                ? 'A matching item remains or the expected empty message is missing.'
                : 'The results omit the selected record after the query changes.',
          })),
        }),
      ...(plan.searchSetup && {
        coverageChecks: [
          {
            criterionIndex: plan.followUpCriterion,
            actionStepIndex: plan.steps.length - 2,
            assertionStepIndex: plan.steps.length - 1,
            wouldFailIf: 'The second search keeps the previous empty state or omits the expected result.',
          },
        ],
      }),
    },
    enrichment: {
      observationIds: designObservations(plan),
      resourceAssumptionIds: plan.resources,
      feasibilityNotes: [],
    },
  }))
}

const placeholder =
  /\b(?:tbd|todo|placeholder|tbc|n\/a|lorem ipsum|to be (?:determined|confirmed|defined)|works? as expected|expected outcome|appropriate result|desired result|step \d+|as specified)\b|^\W*$/i
export function requireConcrete(text: string, field: string) {
  if (placeholder.test(text) || text.trim().length < 4 || /css=|sha256:|\bbrowser\.[\w.]+/i.test(text))
    throw new DesignFieldError(field, 'Describe the specific behavior and observable result.')
}
export function assertDesignIntent(plan: DesignPlan, intent: Scenario['behavioralIntent'], index: number) {
  const path = `scenarios[${index}].behavioralIntent`
  requireConcrete(intent.title, path + '.title')
  requireConcrete(intent.narrative, path + '.narrative')
  const correct = (field: string): never => {
    throw new DesignFieldError(
      path + '.' + field,
      'Use the exact approved example, verified behavior and requirement references.',
    )
  }
  const assigned = assignedCriteria(plan)
  if (assigned && assigned.some(id => !intent.coverageChecks?.some(c => c.criterionIndex === id)))
    correct('coverageChecks')
  if (
    assigned &&
    (plan.check.probe.kind === 'search' || plan.check.probe.kind === 'empty') &&
    (intent.coverageChecks?.length !== assigned.length ||
      intent.coverageChecks.some(
        check =>
          check.actionStepIndex < plan.steps.length - 2 ||
          check.actionStepIndex > check.assertionStepIndex ||
          check.assertionStepIndex !== plan.steps.length - 1,
      ))
  )
    correct('coverageChecks')
  if (intent.title !== plan.intent.title) correct('title')
  if (intent.narrative !== plan.intent.narrative) correct('narrative')
  if (intent.steps.length !== plan.steps.length) correct('steps')
  for (const [index, step] of intent.steps.entries()) {
    for (const key of ['action', 'expected'] as const) {
      if (step[key] !== plan.intent.steps[index][key]) correct(`steps[${index}].${key}`)
    }
  }
  for (const key of ['expectedSignals', 'requirementIds'] as const) {
    if (!intent[key] || json(intent[key]) !== json(plan.intent[key])) correct(key)
  }
  if (intent.exploratoryRationale)
    throw new DesignFieldError(path + '.exploratoryRationale', 'Only approved requirements can be prepared.')
}
