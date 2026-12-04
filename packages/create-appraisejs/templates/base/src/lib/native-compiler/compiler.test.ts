import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { compileNativePlan, nativeOperation, type NativePlan } from './compiler'

const plan: NativePlan = {
  version: 1,
  baseUrl: 'http://127.0.0.1:3000/cart',
  steps: [
    { stepId: 'open', operationId: nativeOperation.navigate, version: '1', inputs: {} },
    {
      stepId: 'assert',
      operationId: nativeOperation.title,
      version: '1',
      inputs: { expected: 'A "quoted" title\n${process.env.SECRET}' },
    },
  ],
}

it.each([
  [nativeOperation.waitMilliseconds, 'timeout', 300000],
  [nativeOperation.waitSeconds, 'duration', 300],
] as const)('enforces the catalog numeric bounds and shape for %s', (operationId, key, max) => {
  const compile = (inputs: unknown) =>
    compileNativePlan(
      { ...plan, steps: [plan.steps[0], { stepId: 'wait', operationId, version: '1', inputs }] },
      'playwright',
    )
  for (const duration of [0, 0.5, max]) {
    expect(compile({ [key]: duration }).compiler.version).toBe('3')
  }
  for (const duration of [-1, max + 1, NaN, Infinity, '1', null]) {
    expect(() => compile({ [key]: duration })).toThrow()
  }
  expect(() => compile({})).toThrow()
  expect(() => compile({ [key]: 1, condition: 'ready' })).toThrow()
})

it.each(['playwright', 'selenium'] as const)(
  'emits deterministic standalone %s code and retains reviewed IDs',
  target => {
    const generated = compileNativePlan(plan, target)
    const reordered = compileNativePlan({ steps: plan.steps, baseUrl: plan.baseUrl, version: 1 }, target)
    expect(generated).toEqual(reordered)
    expect(generated.sourceHash).toBe('sha256:' + createHash('sha256').update(generated.source).digest('hex'))
    expect(generated.source).toContain(JSON.stringify(plan.steps[1].inputs.expected))
    expect(generated.source).not.toContain('@cucumber')
    const edited = compileNativePlan(
      { ...plan, steps: [plan.steps[0], { ...plan.steps[1], inputs: { expected: 'Updated' } }] },
      target,
    )
    expect(edited.sourceHash).not.toBe(generated.sourceHash)
    expect(edited.planHash).not.toBe(generated.planHash)
  },
)

it('rejects unsupported definitions, input shapes, nonportable locators, duplicate IDs and unsigned extra instructions', () => {
  const step = plan.steps[1]
  for (const unsupported of [
    { ...step, operationId: 'custom.extension' },
    { ...step, version: '2' },
    { ...step, inputs: { ...step.inputs, extra: 'not reviewed' } },
    { ...step, store: { as: 'cached' } },
    { ...step, operationId: nativeOperation.text, inputs: { target: 'text=Pay', text: 'Pay' } },
    { ...step, operationId: nativeOperation.text, inputs: { target: '.first >> .second', text: 'Pay' } },
    { ...step, stepId: 'open' },
  ])
    expect(() => compileNativePlan({ ...plan, steps: [plan.steps[0], unsupported] }, 'playwright')).toThrow()
  expect(() => compileNativePlan({ ...plan, baseUrl: 'http://user:pass@127.0.0.1/cart' }, 'selenium')).toThrow()
})

it.each(['playwright', 'selenium'] as const)('freezes URL assertion literals and versions in %s', target => {
  for (const operationId of [nativeOperation.fullUrl, nativeOperation.urlContains]) {
    const expected = '/checkout?next="order"'
    const step = { stepId: 'url', operationId, version: '1' as const, inputs: { expected } }
    const compile = (row: unknown) => compileNativePlan({ ...plan, steps: [plan.steps[0], row] }, target)
    const output = compile(step)
    expect(output.compiler.version).toBe('2')
    expect(compile(step)).toEqual(output)
    expect(output.source).toContain(JSON.stringify(expected))
    const changed = compile({ ...step, inputs: { expected: '/CHECKOUT' } })
    expect(changed.sourceHash).not.toBe(output.sourceHash)
    expect(changed.planHash).not.toBe(output.planHash)
    expect(() => compile({ ...step, inputs: { expected, normalize: 'yes' } })).toThrow()
    expect(() => compile({ ...step, version: '2' })).toThrow()
  }
})

it.each(['playwright', 'selenium'] as const)('seals strict form inputs without coercion in %s', target => {
  const value = {
    stepId: 'field-value',
    operationId: 'browser.assertions.value',
    version: '1',
    locatorMode: 'strict',
    inputs: { target: '#field', value: '  Café 雪  ' },
  }
  const empty = {
    ...value,
    stepId: 'field-empty',
    operationId: 'browser.element.state.assertion.assert.element.empty',
    inputs: { elementName: '#field', expected: false },
  }
  const compile = (...steps: unknown[]) => compileNativePlan({ ...plan, steps: [plan.steps[0], ...steps] }, target)
  const generated = compile(value, empty)
  expect(generated.compiler.version).toBe('5')
  expect(compile(value, empty)).toEqual(generated)
  expect(generated.source).toContain(JSON.stringify(value.inputs.value))
  expect(compile({ ...value, inputs: { ...value.inputs, value: '' } }, empty).planHash).not.toBe(generated.planHash)
  expect(() => compile({ ...value, locatorMode: undefined })).toThrow(/locator mode/)
  expect(() => compile({ ...value, inputs: { target: '#field', value: false } })).toThrow()
  expect(() => compile({ ...empty, inputs: { elementName: '#field', expected: 'false' } })).toThrow()
  expect(() => compile({ ...empty, inputs: { elementName: '#first, #second', expected: false } })).toThrow()
})
