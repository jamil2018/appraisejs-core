import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { journeyOperation } from '@/lib/native-compiler/journey-steps'
import { defaultOperationDefinitions } from '@/lib/operation-catalog/default-operation-registry'
import { operationContentHash } from '../../../packages/cucumber-runtime/src/operations/contracts'
import { hashRuntimeCapsuleValue } from './contracts'
import type { PreparedStep } from './journey-native-plan'

// The runtime at 2dd91e762 hashed the entire Cucumber package into each handler.
// Reconstruct its exact catalog for resource verification (including unused
// dependencies), but only compile the six qualified Playwright operations.
const qualified = new Set<string>([
  journeyOperation.goto,
  journeyOperation.visible,
  journeyOperation.orderedTexts,
  journeyOperation.fill,
  journeyOperation.click,
  journeyOperation.wait,
])
const historical = defaultOperationDefinitions.map(definition => ({
  ...definition,
  handler: {
    ...definition.handler,
    contentHash: operationContentHash({
      ref: definition.handler.id + '@' + definition.handler.version,
      implementationSourceHash: 'sha256:f313b4a0958be1eafe294127045c6b521aaf2a705246e3d3cd2195e350115f77',
    }),
  },
}))
const verified =
  hashRuntimeCapsuleValue(historical) === 'sha256:2f2f2545e91d0bd08b8261c057d6b1f9a236063f7f6d68fa6674be5a34ea0ee7'

export function portableOperation({ id, version, handler }: PreparedStep['operation']) {
  if (version !== '1') return
  const matches = (row: (typeof defaultOperationDefinitions)[number]) =>
    row.id === id && row.version === version && canonicalContractJson(row.handler) === canonicalContractJson(handler)
  return (
    defaultOperationDefinitions.find(matches) ?? (verified && qualified.has(id) ? historical.find(matches) : undefined)
  )
}

export function portableCatalog(steps: PreparedStep[], resources: { id: string; contentHash: string }[]) {
  const first = steps[0] && portableOperation(steps[0].operation)
  const catalog = first && historical.includes(first) ? historical : defaultOperationDefinitions
  const frozen = new Map(resources.map(item => [item.id, item.contentHash]))
  if (frozen.size !== resources.length) throw new Error('Duplicate prepared resource.')
  for (const { operation } of steps) {
    const definition = portableOperation(operation)
    if (
      !definition ||
      !catalog.includes(definition) ||
      frozen.get('operation:' + operation.id + ':' + operation.version) !== hashRuntimeCapsuleValue(definition)
    )
      throw new Error('The prepared operation does not match its frozen catalog.')
  }
  return catalog
}
