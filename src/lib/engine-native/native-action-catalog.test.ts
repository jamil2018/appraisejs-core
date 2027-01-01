import { expect, it } from 'vitest'
import {
  computeStepReferenceHash,
  stepDefinitionSchema,
  builtInStepDefinitions,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import {
  nativeAdvancedActionDefinitions,
  nativeAdvancedActionIds,
  projectNativeActionSource,
  adaptNativeCapabilityDescriptor,
  trustedNativeActionConformance,
  type NativeActionSourceDescriptor,
} from './native-action-catalog'
const descriptor: NativeActionSourceDescriptor = {
  id: 'api.synthetic.example',
  version: '1',
  title: 'Synthetic request',
  description: 'Read a synthetic typed response',
  runtime: 'api',
  category: 'api.request',
  mutates: false,
  inputs: [{ name: 'relativePath', type: 'string', required: true, description: 'Owned test path' }],
  example: { relativePath: '/fixture' },
  implementations: {
    playwright: 'async function syntheticRequest(){ return 200 }',
    selenium: 'async function syntheticRequest(){ return 200 }',
  },
}
it('projects a first-class native-only binding with distinct reviewed engine source identities and no fake Cucumber handler', () => {
  const action = projectNativeActionSource(descriptor)
  expect(action.execution.kind).toBe('native-operation')
  if (action.execution.kind !== 'native-operation') throw Error('Wrong execution kind')
  expect(action.execution.implementations.playwright).not.toBe(action.execution.implementations.selenium)
  expect(action.identity).toEqual({ id: descriptor.id, version: '1', status: 'ready' })
  const changed = projectNativeActionSource({
    ...descriptor,
    implementations: { ...descriptor.implementations, selenium: 'async function syntheticRequest(){return 201}' },
  })
  expect(computeStepReferenceHash(changed)).not.toBe(computeStepReferenceHash(action))
  expect(() => trustedNativeActionConformance(action)).toThrow(/not an exact source-owned/)
  expect(() =>
    projectNativeActionSource({ ...descriptor, implementations: { ...descriptor.implementations, selenium: '' } }),
  ).toThrow(/two implementation/)
})
it('does not change legacy built-in Action identities or hashes when extending the binding union', () => {
  expect(builtInStepDefinitions).toHaveLength(127)
  for (const def of builtInStepDefinitions) {
    expect(def.execution.kind).toBe('operation')
    expect(computeStepReferenceHash(stepDefinitionSchema.parse(def))).toBe(computeStepReferenceHash(def))
  }
})

it('classifies opaque native outputs as explicit named references and preserves admission boundaries', () => {
  const wire = {
    id: 'api.synthetic.example',
    version: '1',
    title: 'Synthetic request',
    summary: 'Read a synthetic response',
    runtime: 'api' as const,
    mutates: false,
    engines: ['playwright', 'selenium'],
    inputs: descriptor.inputs,
    exampleInputs: descriptor.example,
    outputs: [{ name: 'responseName', description: 'Opaque response', type: 'apiResponse' }],
  }
  const action = projectNativeActionSource(
    adaptNativeCapabilityDescriptor(wire, { playwright: { body: 'request.get()' }, selenium: { body: 'fetch()' } }),
  )
  expect(action.outputs).toEqual([
    { name: 'responseName', description: 'Opaque response', type: 'stored-value-ref', storable: false },
  ])
  expect(action.execution).toMatchObject({ kind: 'native-operation', admission: 'independent' })
  expect(() =>
    adaptNativeCapabilityDescriptor({ ...wire, engines: ['playwright'] }, { playwright: 'one', selenium: 'two' }),
  ).toThrow(/both engines/)
  expect(() =>
    adaptNativeCapabilityDescriptor(
      { ...wire, outputs: [{ name: 'bad', description: 'unknown', type: 'arbitrary' }] },
      { playwright: 'one', selenium: 'two' },
    ),
  ).toThrow(/Unknown native Action output type/)
})

it('publishes exactly the reviewed advanced operation union without colliding with the 127 historical IDs', () => {
  expect(nativeAdvancedActionIds).toHaveLength(23)
  expect(nativeAdvancedActionDefinitions).toHaveLength(23)
  expect(nativeAdvancedActionIds.filter(id => builtInStepDefinitions.some(d => d.identity.id === id))).toEqual([])
  for (const definition of nativeAdvancedActionDefinitions) {
    expect(trustedNativeActionConformance(definition)).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(definition.execution).toMatchObject({ kind: 'native-operation', admission: 'independent' })
  }
})
