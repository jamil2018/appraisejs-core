import { expect, it } from 'vitest'
import { journeyOperation as op } from '@/lib/native-compiler/journey-steps'
import { defaultOperationDefinitions } from '@/lib/operation-catalog/default-operation-registry'
import { operationContentHash } from '../../../packages/cucumber-runtime/src/operations/contracts'
import { hashRuntimeCapsuleValue } from './contracts'
import { assessJourneyExport } from './journey-export-plan'
import { assessNativeJourneyCompatibility, type PreparedStep } from './journey-native-plan'
import { portableCatalog, portableOperation } from './portable-operation'

function historical(id: string) {
  const current = defaultOperationDefinitions.find(row => row.id === id)!
  return {
    ...current,
    handler: {
      ...current.handler,
      contentHash: operationContentHash({
        ref: id + '@1',
        implementationSourceHash: 'sha256:f313b4a0958be1eafe294127045c6b521aaf2a705246e3d3cd2195e350115f77',
      }),
    },
  }
}
function prepared(id: string): PreparedStep {
  const { handler } = historical(id)
  return {
    stepId: 'one',
    definition: { id, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
    operation: { id, version: '1', handler },
    parameters: [{ name: 'url', type: 'string', value: 'https://example.org/explore' }],
    testData: [],
    locatorRequirements: [],
  }
}
it('qualifies only the exact six historical operations for standalone Playwright', () => {
  const ids = [op.goto, op.visible, op.orderedTexts, op.fill, op.click, op.wait]
  const steps = ids.map(prepared)
  const resources = ids.map(id => ({
    id: 'operation:' + id + ':1',
    contentHash: hashRuntimeCapsuleValue(historical(id)),
  }))
  expect(portableCatalog(steps, resources)).toContainEqual(historical(op.goto))
  expect(() => portableCatalog(steps, resources.slice(1))).toThrow()
  expect(() =>
    portableCatalog(steps, [...resources.slice(1), { ...resources[0], contentHash: resources[1].contentHash }]),
  ).toThrow()
  expect(portableOperation(prepared(op.press).operation)).toBeUndefined()
  const altered = prepared(op.goto)
  altered.operation.handler.contentHash = steps[1].operation.handler.contentHash
  expect(portableOperation(altered.operation)).toBeUndefined()
  expect(portableOperation({ ...steps[0].operation, version: '2' })).toBeUndefined()
})
it('keeps managed execution and other export targets strictly current', () => {
  const json = JSON.stringify({
    kind: 'PREPARED_RUNTIME_CAPSULE',
    sourceScenarioRevisionId: 'rev',
    sourceScenarioContentHash: 'sha256:' + 'a'.repeat(64),
    steps: [prepared(op.goto)],
  })
  expect(assessJourneyExport(json, true).eligible).toBe(true)
  expect(assessJourneyExport(json).eligible).toBe(false)
  expect(assessNativeJourneyCompatibility(json).eligible).toBe(false)
})
