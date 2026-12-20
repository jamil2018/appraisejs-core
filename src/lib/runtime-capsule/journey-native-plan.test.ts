import { afterEach, expect, it, vi } from 'vitest'
import { defaultOperationDefinitions } from '@/lib/operation-catalog/default-operation-registry'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import { nativeOperation } from '@/lib/native-compiler/compiler'
import {
  assessNativeJourneyCompatibility,
  compileReviewedJourney,
  nativePilotTarget,
  unqualifiedManagedOperationReason,
} from './journey-native-plan'
const hash = 'sha256:' + '3'.repeat(64)
const operation = (id: string) => ({
  stepId: id,
  definition: { id, version: '1', definitionHash: hash },
  operation: {
    id,
    version: '1',
    handler: defaultOperationDefinitions.find(op => op.id === id)?.handler ?? { id, version: '1', contentHash: hash },
  },
  parameters: [],
  testData: [],
  locatorRequirements: [],
})
const manifest = {
  kind: 'PREPARED_RUNTIME_CAPSULE',
  sourceScenarioRevisionId: 'rev',
  sourceScenarioContentHash: hash,
  steps: [
    operation(nativeOperation.navigate),
    { ...operation(nativeOperation.title), parameters: [{ name: 'expected', type: 'string', value: 'Checkout' }] },
  ],
}
const input = {
  projectId: 'disposable',
  baseUrl: 'http://127.0.0.1:1234/checkout',
  browser: 'CHROMIUM',
  hasCredentials: false,
  manifestJson: JSON.stringify(manifest),
}
afterEach(() => vi.unstubAllEnvs())
it('retains legacy by default; switches only one project and rolls back new approvals on removal', () => {
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', 'legacy')
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', input.projectId)
  expect(nativePilotTarget(input)).toBeUndefined()
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', '')
  expect(nativePilotTarget(input)).toBe('playwright')
  for (const backend of ['playwright', 'selenium']) {
    vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', backend)
    expect(nativePilotTarget(input)).toBe(backend)
    for (const changed of [
      { projectId: 'other' },
      { hasCredentials: true },
      { browser: 'WEBKIT' },
      { baseUrl: 'https://outside.test' },
      { baseUrl: 'http://127.0.0.1/?token=123' },
      { manifestJson: JSON.stringify({ ...manifest, steps: [operation('unqualified.operation')] }) },
    ])
      expect(nativePilotTarget({ ...input, ...changed })).toBeUndefined()
  }
  vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', '')
  expect(nativePilotTarget(input)).toBeUndefined()
})

it('explains migration blockers against the exact prepared step and handler', () => {
  expect(assessNativeJourneyCompatibility(input.manifestJson)).toEqual({ eligible: true, operations: 2 })
  for (const [change, reason] of [
    [{ operation: { ...manifest.steps[1]!.operation, version: '2' } }, /version/],
    [{ testData: [{ key: 'value', type: 'string', value: 'fixture' }] }, /bindings/],
    [{ parameters: [] }, /expectation/],
    [
      { operation: { id: 'unknown', version: '1', handler: { id: 'unknown', version: '1', contentHash: hash } } },
      /not qualified/,
    ],
    [{ operation: { id: 'invalid' } }, /incomplete|complete/],
  ] as const) {
    const report = assessNativeJourneyCompatibility(
      JSON.stringify({ ...manifest, steps: [manifest.steps[0], { ...manifest.steps[1], ...change }] }),
    )
    expect(report).toMatchObject({
      eligible: false,
      stepId: nativeOperation.title,
      reason: expect.stringMatching(reason),
    })
  }
  expect(assessNativeJourneyCompatibility('{bad')).toMatchObject({ eligible: false })
  expect(
    assessNativeJourneyCompatibility(JSON.stringify({ ...manifest, steps: [operation('unqualified.operation')] })),
  ).toMatchObject({ eligible: false, reason: unqualifiedManagedOperationReason })
  expect(
    assessNativeJourneyCompatibility(
      JSON.stringify({
        ...manifest,
        steps: [
          manifest.steps[0],
          { ...manifest.steps[1], operation: { ...manifest.steps[1].operation, version: '2' } },
        ],
      }),
    ),
  ).not.toMatchObject({ reason: unqualifiedManagedOperationReason })
})

it.each([nativeOperation.title, nativeOperation.fullUrl, nativeOperation.urlContains])(
  'binds approved source, invocation and expectation bytes for %s in preview and runtime compilation',
  assertion => {
    const manifest = {
      kind: 'PREPARED_RUNTIME_CAPSULE',
      sourceScenarioRevisionId: 'rev',
      sourceScenarioContentHash: hash,
      steps: [
        operation(nativeOperation.navigate),
        { ...operation(assertion), parameters: [{ name: 'expected', type: 'string', value: '/Checkout' }] },
      ],
    }
    expect(assessNativeJourneyCompatibility(JSON.stringify(manifest))).toEqual({ eligible: true, operations: 2 })
    const definitions = manifest.steps.map(row => {
      const definition = builtInStepDefinitions.find(x => x.identity.id === row.definition.id)!
      return {
        definition,
        step: { id: definition.identity.id, version: '1', definitionHash: computeStepReferenceHash(definition) },
      }
    })
    const rows = manifest.steps.map((s, i) => ({
      ...s,
      definition: definitions[i]!.step,
      operation: { ...s.operation, handler: defaultOperationDefinitions.find(o => o.id === s.operation.id)!.handler },
    }))
    const selected = rows.map((row, i) => ({
      id: 'qjstep_' + i,
      order: i,
      label: row.stepId,
      gherkinStep: i === 0 ? 'Given open' : 'Then check title',
      invocation: { step: row.definition, inputs: Object.fromEntries(row.parameters.map(p => [p.name, p.value])) },
    }))
    const inputs = {
      identity: {
        manifestJson: JSON.stringify({ ...manifest, steps: rows }),
        testCaseId: 'case',
        scenarioRevisionId: 'rev',
        scenarioContentHash: hash,
      },
      selection: [
        {
          suite: { id: 'suite', name: 'Suite' },
          testCase: { id: 'case', title: 'Checkout', description: 'Checkout', steps: selected },
        },
      ],
      definitions,
      locators: [],
      baseUrl: input.baseUrl,
      target: 'playwright' as const,
    }
    expect(compileReviewedJourney(inputs).approvedStepIds).toEqual(rows.map(row => row.stepId))
    expect(() =>
      compileReviewedJourney({ ...inputs, identity: { ...inputs.identity, scenarioRevisionId: 'other' } }),
    ).toThrow(/approved Journey/)
    expect(() => compileReviewedJourney({ ...inputs, definitions: definitions.slice(0, 1) })).toThrow(
      /frozen definition/,
    )
    const changed = structuredClone(inputs)
    changed.selection[0]!.testCase.steps[1]!.invocation.inputs.expected = 'Different expectation'
    expect(() => compileReviewedJourney(changed)).toThrow(/approved invocation/)
    rows[0]!.operation.handler = { ...rows[0]!.operation.handler, contentHash: hash }
    expect(() =>
      compileReviewedJourney({
        ...inputs,
        identity: { ...inputs.identity, manifestJson: JSON.stringify({ ...manifest, steps: rows }) },
      }),
    ).toThrow(/frozen definition/)
  },
)
