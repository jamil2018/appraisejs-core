import { expect, it, vi } from 'vitest'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions'
import { hasTemplateLocatorDependency } from './template-locator-dependency'

vi.mock('@/config/db-config', () => ({ default: {} }))

const definition = builtInStepDefinitions.find(item => item.identity.id === 'browser.assertions.text')!
const reference = {
  id: definition.identity.id,
  version: definition.identity.version,
  definitionHash: computeStepReferenceHash(definition),
}

function fixture(
  invocationJson: string,
  parameters: Array<{
    id: string
    name?: string
    type?: string
    defaultValue?: string
    defaultLocatorId?: string | null
    locatorId?: string | null
    templateTestCaseStep?: { invocationJson: string }
  }> = [],
) {
  const tx = {
    templateTestCaseStepParameter: { findMany: vi.fn(async () => parameters) },
    templateTestCaseStep: { findMany: vi.fn(async () => [{ id: 'step-1', invocationJson }]) },
    stepDefinition: {
      findMany: vi.fn(async () => [
        {
          id: definition.identity.id,
          version: definition.identity.version,
          definitionJson: JSON.stringify(definition),
        },
      ]),
    },
  }
  const rows = <T extends { id: string }>(found: T[]) => found
  const refuse = (reason: string): never => {
    throw new Error(reason)
  }
  return { tx, budget: { take: () => 65_537, rows, refuse } }
}

it('recognizes exact locator inputs in a ready invocation without a parameter row', async () => {
  const { tx, budget } = fixture(JSON.stringify({ step: reference, inputs: { target: 'loc-1', text: 'Welcome' } }))
  expect(await hasTemplateLocatorDependency(tx as never, ['loc-1'], budget)).toBe(true)
  expect(tx.stepDefinition.findMany).toHaveBeenCalledOnce()
})

it('searches JSON using the serialized form of a locator ID with quotes and backslashes', async () => {
  const locatorId = 'loc-"\\-1'
  const invocationJson = JSON.stringify({ step: reference, inputs: { target: locatorId, text: 'Welcome' } })
  const { tx, budget } = fixture(invocationJson)
  expect(await hasTemplateLocatorDependency(tx as never, [locatorId], budget)).toBe(true)
  expect(tx.templateTestCaseStep.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { OR: [{ invocationJson: { contains: JSON.stringify(locatorId).slice(1, -1) } }] },
    }),
  )

  const withDefault = {
    ...definition,
    inputs: definition.inputs.map(field => (field.name === 'target' ? { ...field, defaultValue: locatorId } : field)),
  }
  const defaultInvocation = JSON.stringify({
    step: { ...reference, definitionHash: computeStepReferenceHash(withDefault) },
    inputs: { text: 'Welcome' },
  })
  const defaultFixture = fixture(defaultInvocation)
  defaultFixture.tx.stepDefinition.findMany.mockResolvedValue([
    { id: withDefault.identity.id, version: withDefault.identity.version, definitionJson: JSON.stringify(withDefault) },
  ])
  expect(await hasTemplateLocatorDependency(defaultFixture.tx as never, [locatorId], defaultFixture.budget)).toBe(true)
  expect(defaultFixture.tx.stepDefinition.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        OR: [{ definitionJson: { contains: JSON.stringify(locatorId).slice(1, -1) } }],
      }),
    }),
  )
})

it('ignores a locator-looking value in unrelated text and presentation fields', async () => {
  for (const invocation of [
    { step: reference, inputs: { target: 'other', text: 'loc-1' } },
    {
      step: reference,
      inputs: { target: 'other', text: 'Welcome' },
      presentation: { keyword: 'Then', description: 'loc-1' },
    },
  ]) {
    const { tx, budget } = fixture(JSON.stringify(invocation))
    expect(await hasTemplateLocatorDependency(tx as never, ['loc-1'], budget)).toBe(false)
  }
})

it('refuses malformed candidate JSON and unverified exact definitions', async () => {
  const malformed = fixture('{"loc-1"')
  await expect(hasTemplateLocatorDependency(malformed.tx as never, ['loc-1'], malformed.budget)).rejects.toThrow(
    'TEMPLATE_INVOCATION_UNVERIFIABLE',
  )
  const missing = fixture(JSON.stringify({ step: reference, inputs: { target: 'loc-1', text: 'Welcome' } }))
  missing.tx.stepDefinition.findMany.mockResolvedValueOnce([])
  await expect(hasTemplateLocatorDependency(missing.tx as never, ['loc-1'], missing.budget)).rejects.toThrow(
    'TEMPLATE_INVOCATION_UNVERIFIABLE',
  )
})

it('preserves explicit parameter dependency before scanning invocations', async () => {
  const { tx, budget } = fixture('{}', [{ id: 'parameter-1', defaultLocatorId: 'loc-1' }])
  expect(await hasTemplateLocatorDependency(tx as never, ['loc-1'], budget)).toBe(true)
  expect(tx.templateTestCaseStep.findMany).not.toHaveBeenCalled()
})

it('does not block an ordinary STRING default equal to a locator ID', async () => {
  const invocationJson = JSON.stringify({ step: reference, inputs: { target: 'other', text: 'loc-1' } })
  const { tx, budget } = fixture(invocationJson, [
    {
      id: 'text-parameter',
      name: 'text',
      defaultValue: 'loc-1',
      defaultLocatorId: null,
      locatorId: null,
      templateTestCaseStep: { invocationJson },
    },
  ])
  expect(await hasTemplateLocatorDependency(tx as never, ['loc-1'], budget)).toBe(false)
})

it('protects an explicit LOCATOR parameter default even with an unrelated input name', async () => {
  const { tx, budget } = fixture('{}', [
    {
      id: 'explicit-locator',
      name: 'legacyAlias',
      type: 'LOCATOR',
      defaultValue: 'loc-1',
      defaultLocatorId: null,
      locatorId: null,
    },
  ])
  expect(await hasTemplateLocatorDependency(tx as never, ['loc-1'], budget)).toBe(true)
})

it('recognizes an omitted locator input supplied by the exact ready definition default', async () => {
  const withDefault = {
    ...definition,
    inputs: definition.inputs.map(field => (field.name === 'target' ? { ...field, defaultValue: 'loc-1' } : field)),
  }
  const invocation = {
    step: { ...reference, definitionHash: computeStepReferenceHash(withDefault) },
    inputs: { text: 'Welcome' },
  }
  const { tx, budget } = fixture(JSON.stringify(invocation))
  tx.stepDefinition.findMany.mockResolvedValue([
    { id: withDefault.identity.id, version: withDefault.identity.version, definitionJson: JSON.stringify(withDefault) },
  ])
  expect(await hasTemplateLocatorDependency(tx as never, ['loc-1'], budget)).toBe(true)
  expect(tx.stepDefinition.findMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({ status: { in: ['ready', 'deprecated'] } }),
    }),
  )
  const overridden = fixture(JSON.stringify({ ...invocation, inputs: { target: 'other', text: 'Welcome' } }))
  overridden.tx.stepDefinition.findMany.mockResolvedValue([
    { id: withDefault.identity.id, version: withDefault.identity.version, definitionJson: JSON.stringify(withDefault) },
  ])
  expect(await hasTemplateLocatorDependency(overridden.tx as never, ['loc-1'], overridden.budget)).toBe(false)
})

it('protects an omitted locator default from an exact deprecated definition', async () => {
  const deprecated = {
    ...definition,
    identity: { ...definition.identity, status: 'deprecated' as const },
    lifecycle: { ...definition.lifecycle, deprecatedReason: 'Replaced by a newer definition.' },
    inputs: definition.inputs.map(field => (field.name === 'target' ? { ...field, defaultValue: 'loc-1' } : field)),
  }
  const invocation = {
    step: { ...reference, definitionHash: computeStepReferenceHash(deprecated) },
    inputs: { text: 'Welcome' },
  }
  const { tx, budget } = fixture(JSON.stringify(invocation))
  tx.stepDefinition.findMany.mockResolvedValue([
    { id: deprecated.identity.id, version: deprecated.identity.version, definitionJson: JSON.stringify(deprecated) },
  ])
  expect(await hasTemplateLocatorDependency(tx as never, ['loc-1'], budget)).toBe(true)
})

it('counts distinct versions of one definition as distinct bounded rows', async () => {
  const versions = ['1', '2'].map(version => ({
    ...definition,
    identity: { ...definition.identity, version },
    inputs: definition.inputs.map(field => (field.name === 'target' ? { ...field, defaultValue: 'loc-1' } : field)),
  }))
  const { tx, budget } = fixture(JSON.stringify({ step: reference, inputs: { target: 'other', text: 'Welcome' } }))
  tx.stepDefinition.findMany.mockResolvedValue(
    versions.map(item => ({
      id: item.identity.id,
      version: item.identity.version,
      definitionJson: JSON.stringify(item),
    })),
  )
  budget.rows = rows => {
    expect(new Set(rows.map(row => row.id)).size).toBe(rows.length)
    return rows
  }
  expect(await hasTemplateLocatorDependency(tx as never, ['loc-1'], budget)).toBe(false)
})
