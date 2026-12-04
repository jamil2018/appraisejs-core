import { afterEach, expect, it, vi } from 'vitest'
import { defaultOperationDefinitions } from '@/lib/operation-catalog/default-operation-registry'
import { operatorLocatorRequirementId } from '@/lib/quality-journey/automation-contracts'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import { assessNativeJourneyCompatibility, compileReviewedJourney, nativePilotTarget } from './journey-native-plan'

const revision = 'locator-revision'
const scope = {
  projectId: 'checkout',
  baseUrl: 'http://127.0.0.1:4400/checkout',
  browser: 'CHROMIUM',
  hasCredentials: false,
}

function makeCase(
  selector = 'css=#receipt',
  operation = 'browser.assertions.text-contains',
  expectation: Record<string, string | boolean> = { shouldContain: false, elementText: 'Declined' },
  locatorParameter = 'elementName',
) {
  const reviewedSelector = { selector, reason: 'Receipt locator reviewed by the operator' }
  const binding = {
    requirementId: operatorLocatorRequirementId(revision, reviewedSelector),
    parameterName: locatorParameter,
    runtimeParameter: true,
    reviewedSelector,
  }
  const operations = ['browser.navigation.navigate.to.environment.base.url', operation]
  const definitions = operations.map(id => {
    const definition = builtInStepDefinitions.find(candidate => candidate.identity.id === id)!
    return { step: { id, version: '1', definitionHash: computeStepReferenceHash(definition) }, definition }
  })
  const contentHash = 'sha256:' + 'f'.repeat(64)
  const manifest = {
    kind: 'PREPARED_RUNTIME_CAPSULE',
    sourceScenarioRevisionId: revision,
    sourceScenarioContentHash: contentHash,
    locatorRequirements: [binding],
    steps: definitions.map(({ step }, index) => {
      const { id, version, handler } = defaultOperationDefinitions.find(operation => operation.id === step.id)!
      return {
        stepId: 'approved-' + index,
        definition: step,
        operation: { id, version, handler },
        parameters:
          index === 0 ? [] : Object.entries(expectation).map(([name, value]) => ({ name, type: typeof value, value })),
        testData: [],
        locatorRequirements: index === 0 ? [] : [binding],
      }
    }),
  }
  const selection = [
    {
      suite: { id: 'suite', name: 'Checkout' },
      testCase: {
        id: 'case',
        title: 'Checkout receipt',
        description: '',
        steps: definitions.map(({ step, definition }, index) => ({
          id: 'step-' + index,
          order: index,
          label: step.id,
          gherkinStep: definition.human.signature,
          invocation: {
            step,
            inputs: index === 0 ? {} : { ...expectation, [locatorParameter]: binding.requirementId },
          },
        })),
      },
    },
  ]
  const locators = [{ id: binding.requirementId, value: selector }]
  const identity = {
    manifestJson: JSON.stringify(manifest),
    testCaseId: 'case',
    scenarioRevisionId: revision,
    scenarioContentHash: contentHash,
  }
  return { binding, manifest, reviewed: { identity, selection, definitions, locators, baseUrl: scope.baseUrl } }
}

afterEach(() => vi.unstubAllEnvs())

it.each(['playwright', 'selenium'] as const)(
  'pins a strict supplemental locator through selection and deterministic %s source',
  target => {
    const { reviewed } = makeCase()
    const input = { ...scope, manifestJson: reviewed.identity.manifestJson }
    vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', '')
    expect(nativePilotTarget(input)).toBeUndefined()
    vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', scope.projectId)
    vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', target)
    expect(nativePilotTarget(input)).toBe(target)
    expect(nativePilotTarget({ ...input, resourceHashes: [{ id: 'locator:can-shadow-id' }] })).toBeUndefined()
    expect(nativePilotTarget({ ...input, projectId: 'foreign' })).toBeUndefined()

    const executable = compileReviewedJourney({ ...reviewed, target })
    expect(executable.compiler.version).toBe('4')
    expect(executable.source).toContain('"elementName":"#receipt"')
    vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', 'legacy')
    expect(nativePilotTarget(input)).toBeUndefined()
    expect(compileReviewedJourney({ ...reviewed, target })).toEqual(executable)
    const [locator] = reviewed.locators
    for (const locators of [
      [],
      [locator, locator],
      [{ ...locator, value: 'css=#different' }],
      [locator, { name: locator.id, id: 'alias', value: 'css=#different' }],
    ]) {
      expect(() => compileReviewedJourney({ ...reviewed, target, locators })).toThrow(/missing, duplicated or changed/)
    }
    const invocation = reviewed.selection[0].testCase.steps[1].invocation
    invocation.inputs = { ...invocation.inputs, elementName: 'unapproved-selector' }
    expect(() => compileReviewedJourney({ ...reviewed, target })).toThrow(/approved invocation/)
  },
)

it('refuses selector engines, ambiguous frozen bindings and unauthenticated substitutions', () => {
  for (const value of ['css=.panel #receipt', 'css=#receipt,button', 'xpath=//button'])
    expect(assessNativeJourneyCompatibility(makeCase(value).reviewed.identity.manifestJson).eligible).toBe(false)

  const { manifest, binding } = makeCase()
  for (const change of [
    { ...manifest, locatorRequirements: [] },
    { ...manifest, sourceScenarioRevisionId: 'wrong-source' },
    { ...manifest, steps: [manifest.steps[0], { ...manifest.steps[1], locatorRequirements: [binding, binding] }] },
    {
      ...manifest,
      steps: [
        manifest.steps[0],
        {
          ...manifest.steps[1],
          parameters: [{ name: 'shouldContain', type: 'string', value: 'false' }, manifest.steps[1].parameters[1]],
        },
      ],
    },
  ])
    expect(assessNativeJourneyCompatibility(JSON.stringify(change)).eligible).toBe(false)
})

it('admits only reviewed direct focus and a literal boolean before native runner consent', () => {
  const focused = 'browser.element.state.assertion.assert.element.focused'
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', scope.projectId)
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', 'playwright')
  const { reviewed } = makeCase('css=#receipt', focused, { expected: false })
  const selected = { ...scope, manifestJson: reviewed.identity.manifestJson }
  expect(nativePilotTarget(selected)).toBe('playwright')
  expect(nativePilotTarget({ ...selected, projectId: 'foreign' })).toBeUndefined()
  expect(compileReviewedJourney({ ...reviewed, target: 'playwright' }).compiler.version).toBe('6')
  for (const invalid of [
    makeCase('css=#host >> #receipt', focused, { expected: true }),
    makeCase('xpath=//input', focused, { expected: true }),
    makeCase('css=#receipt', focused, { expected: 'false' }),
    makeCase('css=#receipt', focused, { expected: true, deep: true }),
    makeCase('css=#receipt', focused, {}),
  ]) {
    const manifestJson = invalid.reviewed.identity.manifestJson
    expect(assessNativeJourneyCompatibility(manifestJson).eligible).toBe(false)
    expect(nativePilotTarget({ ...scope, manifestJson })).toBeUndefined()
  }
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', '')
  expect(nativePilotTarget(selected)).toBeUndefined()
})

it('selects literal checked state and exact positive visibility', () => {
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', scope.projectId)
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', 'selenium')
  const checked = 'browser.assertions.checked'
  const visible = 'browser.assertions.visible'
  const candidate = (operation: string, params: Record<string, string | boolean>, css = 'css=#receipt') =>
    makeCase(css, operation, params, 'target').reviewed
  for (const reviewed of [candidate(checked, { checked: false }), candidate(visible, {})]) {
    expect(nativePilotTarget({ ...scope, manifestJson: reviewed.identity.manifestJson })).toBe('selenium')
    expect(compileReviewedJourney({ ...reviewed, target: 'selenium' }).compiler.version).toBe('7')
  }
  for (const reviewed of [
    candidate(checked, { checked: 'false' }),
    candidate(visible, { expected: false }),
    candidate(visible, {}, 'role=button'),
    candidate('browser.assertions.persisted', {}),
  ]) {
    expect(nativePilotTarget({ ...scope, manifestJson: reviewed.identity.manifestJson })).toBeUndefined()
  }
})

it.each(['playwright', 'selenium'] as const)('keeps valid reviewed edit packets out of native %s consent', target => {
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', scope.projectId)
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', target)
  vi.stubEnv('APPRAISE_NATIVE_TYPED_PREFLIGHT_PROJECT', scope.projectId)
  for (const { reviewed } of [
    makeCase('css=#receipt', 'browser.forms.fill', { value: 'test' }, 'target'),
    makeCase('css=#receipt', 'browser.input.clear', {}),
  ]) {
    const { manifestJson } = reviewed.identity
    expect(assessNativeJourneyCompatibility(manifestJson)).toMatchObject({
      eligible: false,
      stepId: 'approved-1',
      reason: 'This operation has not qualified for managed native execution.',
    })
    expect(nativePilotTarget({ ...scope, manifestJson })).toBeUndefined()
    expect(() => compileReviewedJourney({ ...reviewed, target })).toThrow(/not qualified/)
  }
})

it.each(['playwright', 'selenium'] as const)('keeps a reviewed primary click out of native %s consent', target => {
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', scope.projectId)
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', target)
  vi.stubEnv('APPRAISE_NATIVE_TYPED_PREFLIGHT_PROJECT', scope.projectId)
  const { reviewed } = makeCase('css=#receipt', 'browser.mouse.click', {}, 'target')
  const { manifestJson } = reviewed.identity
  expect(assessNativeJourneyCompatibility(manifestJson)).toEqual({
    eligible: false,
    stepId: 'approved-1',
    operationId: 'browser.mouse.click',
    reason: 'This operation has not qualified for managed native execution.',
  })
  expect(nativePilotTarget({ ...scope, manifestJson })).toBeUndefined()
  expect(() => compileReviewedJourney({ ...reviewed, target })).toThrow(/not qualified/)
})

it.each(['playwright', 'selenium'] as const)('keeps the proposed one-shot click out of native %s admission', target => {
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', scope.projectId)
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', target)
  vi.stubEnv('APPRAISE_NATIVE_TYPED_PREFLIGHT_PROJECT', scope.projectId)
  const { manifest, reviewed } = makeCase('css=#receipt', 'browser.mouse.click', {}, 'target')
  const [start, click] = manifest.steps
  const operationId = 'browser.native.action.click.once'
  const manifestJson = JSON.stringify({
    ...manifest,
    steps: [start, { ...click, operation: { ...click.operation, id: operationId } }],
  })
  expect(assessNativeJourneyCompatibility(manifestJson)).toMatchObject({
    eligible: false,
    operationId,
    reason: 'This operation has not qualified for managed native execution.',
  })
  expect(nativePilotTarget({ ...scope, manifestJson })).toBeUndefined()
  expect(() =>
    compileReviewedJourney({ ...reviewed, identity: { ...reviewed.identity, manifestJson }, target }),
  ).toThrow(/not qualified/)
})

it('admits absence only for the qualified hidden assertion and keeps conditional waits on Cucumber', () => {
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', scope.projectId)
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', 'selenium')
  const hidden = 'browser.assertions.hidden'
  const { reviewed } = makeCase('css=#receipt', hidden, {}, 'target')
  expect(nativePilotTarget({ ...scope, manifestJson: reviewed.identity.manifestJson })).toBe('selenium')
  expect(compileReviewedJourney({ ...reviewed, target: 'selenium' }).compiler.version).toBe('8')
  for (const unsupported of [
    makeCase('css=#receipt, #secondary', hidden, {}, 'target'),
    makeCase('css=#receipt', hidden, { timeout: '1000' }, 'target'),
    makeCase('css=#receipt', 'browser.wait.wait.for.element', {}),
    makeCase('css=#receipt', 'browser.wait.wait.for.element.to.disappear', {}),
    makeCase('css=#receipt', 'browser.synchronization.wait.for.element.state', { state: 'hidden' }),
    makeCase('css=#receipt', 'browser.synchronization.wait.for.element.state', { state: 'visible' }),
  ]) {
    const { manifestJson } = unsupported.reviewed.identity
    expect(assessNativeJourneyCompatibility(manifestJson).eligible).toBe(false)
    expect(nativePilotTarget({ ...scope, manifestJson })).toBeUndefined()
  }
})

it.each(['playwright', 'selenium'] as const)('admits direct enabled and disabled assertions in %s only', target => {
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', scope.projectId)
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', target)
  const enabled = 'browser.element.state.assertion.assert.element.enabled'
  for (const reviewed of [
    makeCase('css=#receipt', enabled, { expected: true }).reviewed,
    makeCase('css=button', enabled, { expected: false }).reviewed,
  ]) {
    expect(nativePilotTarget({ ...scope, manifestJson: reviewed.identity.manifestJson })).toBe(target)
    expect(compileReviewedJourney({ ...reviewed, target }).compiler.version).toBe('9')
  }
  for (const reviewed of [
    makeCase('css=label', enabled, { expected: false }).reviewed,
    makeCase('css=fieldset button', enabled, { expected: false }).reviewed,
    makeCase('role=button', enabled, { expected: false }).reviewed,
    makeCase('css=#receipt', enabled, { expected: 'false' }).reviewed,
    makeCase('css=#receipt', 'browser.active.state.assertion.assert.element.active', { isActive: false }).reviewed,
  ]) {
    expect(nativePilotTarget({ ...scope, manifestJson: reviewed.identity.manifestJson })).toBeUndefined()
  }
})

it.each(['playwright', 'selenium'] as const)(
  'admits direct editable-state packets only in the enrolled project for %s',
  target => {
    vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', scope.projectId)
    vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', target)
    const editable = 'browser.element.state.assertion.assert.element.editable'
    for (const reviewed of [
      makeCase('css=#receipt', editable, { expected: true }).reviewed,
      makeCase('css=textarea', editable, { expected: false }).reviewed,
      makeCase('css=select', editable, { expected: true }).reviewed,
    ]) {
      const { manifestJson } = reviewed.identity
      expect(nativePilotTarget({ ...scope, manifestJson })).toBe(target)
      expect(nativePilotTarget({ ...scope, projectId: 'not-enrolled', manifestJson })).toBeUndefined()
      expect(compileReviewedJourney({ ...reviewed, target }).compiler.version).toBe('10')
    }
    for (const reviewed of [
      makeCase('css=button', editable, { expected: true }).reviewed,
      makeCase('role=textbox', editable, { expected: true }).reviewed,
      makeCase('css=input[type=file]', editable, { expected: true }).reviewed,
      makeCase('css=label input', editable, { expected: false }).reviewed,
      makeCase('css=#receipt', editable, { expected: 'true' }).reviewed,
    ]) {
      const { manifestJson } = reviewed.identity
      expect(assessNativeJourneyCompatibility(manifestJson).eligible).toBe(false)
      expect(nativePilotTarget({ ...scope, manifestJson })).toBeUndefined()
    }
  },
)

it.each([
  ['browser.navigation.goto', { url: '/receipt' }],
  ['browser.navigation.go.back', {}],
  ['browser.browser.state.go.forward', {}],
  ['browser.navigation.assertion.assert.url.route.equals', { route: '/receipt' }],
] as const)('keeps valid %s navigation packets on Cucumber before consent', (operation, inputs) => {
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', scope.projectId)
  const { manifest } = makeCase('css=#receipt', operation, inputs)
  const manifestJson = JSON.stringify({
    ...manifest,
    locatorRequirements: [],
    steps: manifest.steps.map(step => ({ ...step, locatorRequirements: [] })),
  })
  expect(assessNativeJourneyCompatibility(manifestJson)).toMatchObject({
    eligible: false,
    stepId: 'approved-1',
    reason: 'This operation has not qualified for managed native execution.',
  })
  expect(nativePilotTarget({ ...scope, manifestJson })).toBeUndefined()
})

it.each(['playwright', 'selenium'] as const)(
  'compiles the saved locator ID with its approved selector for %s',
  target => {
    const { manifest, reviewed } = makeCase()
    const snapshot = {
      id: 'saved-receipt',
      name: 'Receipt',
      value: 'css=#receipt',
      updatedAt: '2026-12-02T04:00:00.000Z',
      locatorGroupId: 'checkout-result',
      targetProjectId: scope.projectId,
    }
    const reference = { requirementId: 'receipt-field', parameterName: 'elementName', locatorId: snapshot.id }
    const saved = {
      ...manifest,
      savedLocators: [snapshot],
      locatorRequirements: [reference],
      steps: [manifest.steps[0], { ...manifest.steps[1], locatorRequirements: [reference] }],
    }
    const manifestJson = JSON.stringify(saved)
    const invocation = reviewed.selection[0].testCase.steps[1].invocation
    invocation.inputs = { ...invocation.inputs, elementName: snapshot.id }
    vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', scope.projectId)
    vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', target)
    expect(nativePilotTarget({ ...scope, manifestJson })).toBe(target)
    expect(
      nativePilotTarget({
        ...scope,
        manifestJson: JSON.stringify({ ...saved, savedLocators: [{ ...snapshot, targetProjectId: 'elsewhere' }] }),
      }),
    ).toBeUndefined()
    for (const savedLocators of [undefined, [{ ...snapshot, value: 'text=Receipt' }], [snapshot, snapshot]]) {
      expect(assessNativeJourneyCompatibility(JSON.stringify({ ...saved, savedLocators })).eligible).toBe(false)
    }
    const input = { ...reviewed, identity: { ...reviewed.identity, manifestJson }, locators: [snapshot], target }
    const compiled = compileReviewedJourney(input)
    expect(compiled.compiler.version).toBe('4')
    expect(compiled.source).toContain('"elementName":"#receipt"')
    expect(() => compileReviewedJourney({ ...input, locators: [{ ...snapshot, value: 'css=#changed' }] })).toThrow(
      /missing, duplicated or changed/,
    )
    invocation.inputs = { ...invocation.inputs, elementName: snapshot.name }
    expect(() => compileReviewedJourney(input)).toThrow(/approved invocation/)
  },
)
