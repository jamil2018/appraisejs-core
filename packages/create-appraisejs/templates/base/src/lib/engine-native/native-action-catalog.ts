import {
  canonicalStepDefinitionJson,
  computeStepReferenceHash,
  stepDefinitionContentHash,
  stepDefinitionSchema,
  type StepDefinition,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts'

import { advancedArtifactDescriptors, advancedArtifactImplementationMaterial } from './advanced-artifact-descriptors'
import { nativeApiNetworkCatalogDescriptors } from './native-api-network-contracts'
import { nativeApiNetworkImplementationMaterial } from './native-api-network-implementation'

type Input = Pick<
  StepDefinition['inputs'][number],
  'name' | 'type' | 'required' | 'description' | 'defaultValue' | 'constraints'
>
type Output = StepDefinition['outputs'][number]
export type NativeActionSourceDescriptor = {
  id: string
  version: string
  title: string
  description: string
  runtime: 'browser' | 'api' | 'node'
  category: string
  mutates: boolean
  admission?: 'independent' | 'independent-and-reviewed-journey'
  inputs: Input[]
  outputs?: Output[]
  example: Record<string, unknown>
  /** Canonical actual reviewed engine implementation closure, including pinned helper/dependency contracts. */
  implementations: { playwright: string; selenium: string }
}

/** Only source modules can construct these ready definitions. New native-only
 * Actions do not alter the historical legacy stock operation IDs or hashes. */
export function projectNativeActionSource(descriptor: NativeActionSourceDescriptor): StepDefinition {
  const { id, version, title, description, runtime, category, mutates, inputs, outputs, example, implementations } =
    descriptor
  if (!implementations.playwright || !implementations.selenium)
    throw Error('A source-owned native Action needs two implementation closures.')
  const admission = descriptor.admission ?? 'independent'
  const data = { id, version, runtime, mutates, admission, inputs, outputs: outputs ?? [] }
  const hashes = {
    playwright: stepDefinitionContentHash({ data, engine: 'playwright', source: implementations.playwright }),
    selenium: stepDefinitionContentHash({ data, engine: 'selenium', source: implementations.selenium }),
  }
  return stepDefinitionSchema.parse({
    schemaVersion: '1',
    identity: { id, version, status: 'ready' },
    provenance: {
      creationMethod: 'built-in-source',
      createdBy: 'appraise:native-source',
      createdAt: '2027-01-01T00:00:00.000Z',
      reviewedBy: 'appraise:source-review',
      sourceReference: `native-action-catalog#${id}@${version}`,
    },
    intent: {
      title,
      description,
      capabilities: [category],
      searchTerms: title.toLowerCase().split(/\s+/).slice(0, 16),
      examples: [description],
    },
    inputs: inputs.map(input => ({
      ...input,
      label: input.name,
      aliases: [],
      examples: Object.hasOwn(example, input.name) ? [example[input.name]] : [],
    })),
    outputs: outputs ?? [],
    human: {
      signature: [title, ...inputs.map(i => `{${i.name}}`)].join(' '),
      keywordCompatibility: [id.includes('.assert.') ? 'Then' : 'When'],
      parameterBindings: inputs.map(i => ({ placeholder: i.name, input: i.name })),
      groupId: category,
    },
    agent: { summary: title, usageGuidance: description, examples: [{ intent: description, inputs: example }] },
    execution: {
      kind: 'native-operation',
      handlerId: id,
      handlerVersion: version,
      runtime,
      admission,
      implementations: hashes,
    },
    lifecycle: {},
  })
}

/** Worker capability modules export a shared descriptor and engine-specific
 * source material. Convert to the exact registry contract without introducing
 * a legacy operation or generic runtime interpreter. Opaque/named outputs
 * remain explicit typed references, not arbitrary invocation.store values. */
export type NativeCapabilityDescriptor = {
  id: string
  version: string
  title: string
  summary: string
  runtime: 'browser' | 'api' | 'node'
  mutates: boolean
  engines: readonly string[]
  inputs: readonly Input[]
  exampleInputs: Readonly<Record<string, unknown>>
  outputs: readonly { name: string; type: string; description: string }[]
}
function outputType(type: string): Output['type'] {
  if (
    [
      'apiResponse',
      'visualComparison',
      'accessibilityScan',
      'session',
      'browserSession',
      'popup',
      'typed-observed-value',
    ].includes(type)
  )
    return 'stored-value-ref'
  if (['screenshot', 'artifact', 'download', 'artifactPath'].includes(type)) return 'artifact-ref'
  if (
    type === 'string' ||
    type === 'number' ||
    type === 'boolean' ||
    type === 'json' ||
    type === 'stored-value-ref' ||
    type === 'artifact-ref'
  )
    return type
  throw Error('Unknown native Action output type: ' + type)
}
export function adaptNativeCapabilityDescriptor(
  descriptor: NativeCapabilityDescriptor,
  implementations: { playwright: unknown; selenium: unknown },
): NativeActionSourceDescriptor {
  if (
    descriptor.engines.length !== 2 ||
    !descriptor.engines.includes('playwright') ||
    !descriptor.engines.includes('selenium') ||
    !implementations.playwright ||
    !implementations.selenium
  )
    throw Error('Advanced native capabilities need exact implementations in both engines.')
  return {
    id: descriptor.id,
    version: descriptor.version,
    title: descriptor.title,
    description:
      descriptor.summary +
      ' Available in reviewed independent native runs; managed Journey admission requires separate qualification.',
    runtime: descriptor.runtime,
    category: descriptor.id.split('.').slice(0, 2).join('.'),
    mutates: descriptor.mutates,
    admission: 'independent',
    inputs: [...descriptor.inputs],
    outputs: descriptor.outputs.map(o => ({
      name: o.name,
      description: o.description,
      type: outputType(o.type),
      storable: false,
    })),
    example: { ...descriptor.exampleInputs },
    implementations: {
      playwright: canonicalStepDefinitionJson(implementations.playwright),
      selenium: canonicalStepDefinitionJson(implementations.selenium),
    },
  }
}

// Filled by the integrated, physically qualified native source capability modules.
// Never advertise a placeholder engine mapping as a ready Action.
export const nativeAdvancedActionSourceDescriptors: readonly NativeActionSourceDescriptor[] = [
  ...nativeApiNetworkCatalogDescriptors.map(descriptor => {
    const material = nativeApiNetworkImplementationMaterial(descriptor.id)
    return adaptNativeCapabilityDescriptor(descriptor, {
      playwright: { scope: material.scope, commonSource: material.commonSource, ...material.playwright },
      selenium: { scope: material.scope, commonSource: material.commonSource, ...material.selenium },
    })
  }),
  ...advancedArtifactDescriptors.map(descriptor =>
    adaptNativeCapabilityDescriptor(descriptor, {
      playwright: advancedArtifactImplementationMaterial(descriptor.id, 'playwright'),
      selenium: advancedArtifactImplementationMaterial(descriptor.id, 'selenium'),
    }),
  ),
]
export const nativeAdvancedActionDefinitions = nativeAdvancedActionSourceDescriptors.map(projectNativeActionSource)
const definitions = new Map(
  nativeAdvancedActionDefinitions.map(def => [`${def.identity.id}@${def.identity.version}`, def]),
)
export const nativeAdvancedActionIds = Object.freeze(
  [...new Set(nativeAdvancedActionDefinitions.map(def => def.identity.id))].sort(),
)

/** Publication must bind the exact canonical source definition, not user- or agent-supplied native claims. */
export function trustedNativeActionConformance(definition: StepDefinition) {
  if (definition.execution.kind !== 'native-operation') return null
  const canonical = definitions.get(`${definition.identity.id}@${definition.identity.version}`)
  if (
    !canonical ||
    canonical.provenance.creationMethod !== 'built-in-source' ||
    computeStepReferenceHash(canonical) !== computeStepReferenceHash(definition) ||
    canonicalStepDefinitionJson(canonical.execution) !== canonicalStepDefinitionJson(definition.execution)
  )
    throw Error('Native Action is not an exact source-owned two-engine implementation.')
  return stepDefinitionContentHash({
    kind: 'trusted-native-action',
    step: definition.identity,
    binding: definition.execution,
  })
}
