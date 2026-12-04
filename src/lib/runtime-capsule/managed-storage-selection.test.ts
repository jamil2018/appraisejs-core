import { afterEach, expect, it, vi } from 'vitest'

import { defaultOperationDefinitions } from '@/lib/operation-catalog/default-operation-registry'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import { assessNativeJourneyCompatibility, compileReviewedJourney, nativePilotTarget } from './journey-native-plan'

const storage = [
  ['browser.browser.state.set.local.storage.value', { key: 'cart', value: '1' }],
  ['browser.browser.state.set.session.storage.value', { key: 'session-cart', value: '2' }],
  ['browser.browser.assertion.assert.local.storage.value', { key: 'cart', expected: '1' }],
  ['browser.browser.assertion.assert.session.storage.value', { key: 'session-cart', expected: '2' }],
  ['browser.browser.state.clear.web.storage', {}],
] as const

function reviewedStep(id: string, inputs: Record<string, string>) {
  const operation = defaultOperationDefinitions.find(operation => operation.id === id)!
  const definition = builtInStepDefinitions.find(definition => definition.identity.id === id)!
  return {
    stepId: id,
    definition: { id, version: '1', definitionHash: computeStepReferenceHash(definition) },
    operation: { id, version: operation.version, handler: operation.handler },
    parameters: Object.entries(inputs).map(([name, value]) => ({ name, type: 'string', value })),
    testData: [],
    locatorRequirements: [],
  }
}

function manifest(...steps: unknown[]) {
  return JSON.stringify({
    kind: 'PREPARED_RUNTIME_CAPSULE',
    sourceScenarioRevisionId: 'rev',
    sourceScenarioContentHash: 'sha256:' + '1'.repeat(64),
    steps: [reviewedStep('browser.navigation.navigate.to.environment.base.url', {}), ...steps],
  })
}

const scope = { projectId: 'qa', baseUrl: 'http://127.0.0.1:4499/checkout', browser: 'CHROMIUM', hasCredentials: false }
afterEach(() => vi.unstubAllEnvs())

it.each(storage)('declines unreviewed bindings and substitutions for %s', (id, inputs) => {
  const step = reviewedStep(id, inputs)
  expect(assessNativeJourneyCompatibility(manifest(step))).toEqual({ eligible: true, operations: 2 })
  const changed = [
    { ...step, parameters: [...step.parameters, { name: 'runtimeValue', type: 'string', value: 'other' }] },
    { ...step, testData: [{ key: 'fixture', type: 'string', value: 'other' }] },
    { ...step, locatorRequirements: [{ requirementId: 'extra', parameterName: 'target', locatorId: 'other' }] },
    { ...step, operation: { ...step.operation, version: '2' } },
    { ...step, operation: { ...step.operation, id: 'browser.browser.state.unreviewed' } },
  ]
  if (step.parameters.length) {
    const first = step.parameters[0]!
    changed.push(
      { ...step, parameters: [...step.parameters, first] },
      { ...step, parameters: step.parameters.slice(1) },
    )
  }
  for (const invalid of changed) {
    expect(assessNativeJourneyCompatibility(manifest(invalid))).toMatchObject({ eligible: false, stepId: id })
  }
})

it('limits new storage selections to the enrolled project and rolls them back without widening authority', () => {
  const storageSteps = storage.map(([id, args]) => reviewedStep(id, args))
  const input = { ...scope, manifestJson: manifest(...storageSteps) }
  const rows = [reviewedStep('browser.navigation.navigate.to.environment.base.url', {}), ...storageSteps]
  const definitions = rows.map(row => ({
    step: row.definition,
    definition: builtInStepDefinitions.find(definition => definition.identity.id === row.definition.id)!,
  }))
  const selected = rows.map((row, order) => ({
    id: 'selected-' + order,
    order,
    label: row.stepId,
    gherkinStep: definitions[order]!.definition.human.signature,
    invocation: { step: row.definition, inputs: Object.fromEntries(row.parameters.map(p => [p.name, p.value])) },
  }))
  const reviewed = {
    identity: {
      manifestJson: input.manifestJson,
      testCaseId: 'storage-case',
      scenarioRevisionId: 'rev',
      scenarioContentHash: 'sha256:' + '1'.repeat(64),
    },
    selection: [
      {
        suite: { id: 'storage-suite', name: 'Storage' },
        testCase: { id: 'storage-case', title: 'Storage check', description: '', steps: selected },
      },
    ],
    definitions,
    locators: [],
    baseUrl: scope.baseUrl,
  }
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', scope.projectId)
  for (const target of ['selenium', 'playwright'] as const) {
    vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', target)
    expect(nativePilotTarget(input)).toBe(target)
    for (const change of [
      { projectId: 'other' },
      { hasCredentials: true },
      { browser: 'WEBKIT' },
      { baseUrl: 'https://example.test' },
      { baseUrl: 'http://127.0.0.1:4499/?key=value' },
    ])
      expect(nativePilotTarget({ ...input, ...change })).toBeUndefined()
    const frozen = compileReviewedJourney({ ...reviewed, target })
    expect(frozen.compiler.version).toBe('3')
    expect(frozen.approvedStepIds).toEqual(rows.map(row => row.stepId))
    vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', 'legacy')
    expect(nativePilotTarget(input)).toBeUndefined()
    expect(compileReviewedJourney({ ...reviewed, target })).toEqual(frozen)
    const changed = structuredClone(reviewed)
    changed.selection[0]!.testCase.steps[1]!.invocation.inputs.key = 'different-key'
    expect(() => compileReviewedJourney({ ...changed, target })).toThrow(/approved invocation/)
  }
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', '')
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', 'playwright')
  expect(nativePilotTarget(input)).toBeUndefined()
})
