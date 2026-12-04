import { afterEach, expect, it, vi } from 'vitest'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import { nativeOperation, type NativeTarget } from '@/lib/native-compiler/compiler'
import { defaultOperationDefinitions } from '@/lib/operation-catalog/default-operation-registry'
import { compileReviewedJourney, nativePilotTarget } from './journey-native-plan'

const baseUrl = 'http://127.0.0.1:4317/checkout'
const rows = [
  { operationId: nativeOperation.navigate },
  { operationId: nativeOperation.fullUrl, expected: baseUrl },
  { operationId: nativeOperation.urlContains, expected: '/checkout' },
].map(({ operationId, expected }, index) => {
  const definition = builtInStepDefinitions.find(row => row.identity.id === operationId)!
  const operation = defaultOperationDefinitions.find(row => row.id === operationId)!
  const step = { id: operationId, version: '1', definitionHash: computeStepReferenceHash(definition) }
  const inputs: Record<string, string> = {}
  if (expected !== undefined) inputs.expected = expected
  return {
    closure: { definition, step },
    reviewed: {
      stepId: 'approved-' + index,
      definition: step,
      operation: { id: operationId, version: operation.version, handler: operation.handler },
      parameters: Object.entries(inputs).map(([name, value]) => ({ name, type: 'string', value })),
      testData: [],
      locatorRequirements: [],
    },
    selected: {
      id: 'qjstep_' + index,
      order: index,
      label: operationId,
      gherkinStep: definition.human.signature,
      invocation: { step, inputs },
    },
  }
})
const scenarioRevisionId = 'frozen-revision'
const scenarioContentHash = 'sha256:' + '3'.repeat(64)
const manifestJson = JSON.stringify({
  kind: 'PREPARED_RUNTIME_CAPSULE',
  sourceScenarioRevisionId: scenarioRevisionId,
  sourceScenarioContentHash: scenarioContentHash,
  steps: rows.map(row => row.reviewed),
})
const scope = { projectId: 'disposable', baseUrl, browser: 'CHROMIUM', hasCredentials: false, manifestJson }
const reviewed = {
  identity: { manifestJson, testCaseId: 'case', scenarioRevisionId, scenarioContentHash },
  selection: [
    {
      suite: { id: 'suite', name: 'Checkout' },
      testCase: { id: 'case', title: 'Checkout', description: 'Checkout', steps: rows.map(row => row.selected) },
    },
  ],
  definitions: rows.map(row => row.closure),
  locators: [],
  baseUrl,
}

afterEach(() => vi.unstubAllEnvs())

it.each<NativeTarget>(['playwright', 'selenium'])(
  'rolls back new URL-check selection while preserving reviewed %s compilation',
  target => {
    vi.stubEnv('APPRAISE_NATIVE_JOURNEY_PROJECT', scope.projectId)
    vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', target)
    expect(nativePilotTarget(scope)).toBe(target)
    const frozen = compileReviewedJourney({ ...reviewed, target })
    expect(frozen.compiler).toEqual({ id: 'appraise.native', version: '2' })
    expect(frozen.approvedStepIds).toEqual(['approved-0', 'approved-1', 'approved-2'])
    vi.stubEnv('APPRAISE_NATIVE_JOURNEY_TARGET', 'legacy')
    expect(nativePilotTarget(scope)).toBeUndefined()
    expect(compileReviewedJourney({ ...reviewed, target })).toEqual(frozen)
    const changed = structuredClone(reviewed)
    changed.selection[0]!.testCase.steps[2]!.invocation.inputs.expected = '/modified'
    expect(() => compileReviewedJourney({ ...changed, target })).toThrow(/approved invocation/)
  },
)
