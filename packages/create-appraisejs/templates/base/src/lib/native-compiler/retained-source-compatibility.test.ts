import { expect, it } from 'vitest'
import { compileNativePlan, type NativeTarget } from './compiler'

// Exact plan and file digests from sealed, executed M03 v1 artifacts, before adding further operations.
// The ephemeral fixture ports are historical inputs. Compiling the plan never contacts them.
const historical = [
  [
    'playwright',
    '33235',
    '66927918d8824944e5cb4aa1e2f591ae3ee0e0805781ccb097f94bd75817dc53',
    'b61e887de72060eeba2a80fec7d2d5e9232b1b1f7dd7d01f3a7b7e8e01d67da7',
  ],
  [
    'selenium',
    '43213',
    '3e184a6ebbb10966a5e833642efe154b63f57153d31d6778d3b2542e142423bc',
    '747ac75e70261256026a02e0fdd0093f03c040a8d553377d39d26416bfda0131',
  ],
] as const satisfies ReadonlyArray<readonly [NativeTarget, string, string, string]>

it.each(historical)(
  'preserves previously reviewed %s v1 plan and source bytes',
  (target, port, planHash, sourceHash) => {
    const result = compileNativePlan(
      {
        version: 1,
        baseUrl: `http://127.0.0.1:${port}/checkout`,
        steps: [
          {
            stepId: 'qjstep_0',
            operationId: 'browser.navigation.navigate.to.environment.base.url',
            version: '1',
            inputs: {},
          },
          { stepId: 'qjstep_1', operationId: 'browser.navigation.reload', version: '1', inputs: {} },
          {
            stepId: 'qjstep_2',
            operationId: 'browser.browser.assertion.assert.page.title',
            version: '1',
            inputs: { expected: 'Order number: LOCAL-123' },
          },
        ],
      },
      target,
    )
    expect(result.compiler).toEqual({ id: 'appraise.native', version: '1' })
    expect(result.planHash).toBe('sha256:' + planHash)
    expect(result.sourceHash).toBe('sha256:' + sourceHash)
  },
)

// Original compiler 5 scripts sealed and executed in review/m03-saved-locators/evidence/forms.
it.each([
  ['playwright', 38007, '3f0c21105eae36b5c3e3d8a92ea54bfa0a906561052fc54ca8ace59baaaf8d3e'],
  ['selenium', 39461, '01adba160e8f65919690ef9b19d0672bdedd797888d4301fcc75b96388d88f0f'],
] as const)('preserves the retained compiler 5 %s script byte for byte', (target, port, digest) => {
  const compiled = compileNativePlan(
    {
      version: 1,
      baseUrl: `http://127.0.0.1:${port}/checkout`,
      steps: [
        {
          stepId: 'qjstep_0',
          operationId: 'browser.navigation.navigate.to.environment.base.url',
          version: '1',
          inputs: {},
        },
        { stepId: 'qjstep_1', operationId: 'browser.navigation.reload', version: '1', inputs: {} },
        {
          stepId: 'qjstep_2',
          operationId: 'browser.assertions.value',
          version: '1',
          locatorMode: 'strict',
          inputs: { value: '', target: '#receipt' },
        },
        {
          stepId: 'qjstep_3',
          operationId: 'browser.element.state.assertion.assert.element.empty',
          version: '1',
          locatorMode: 'strict',
          inputs: { expected: true, elementName: '#receipt' },
        },
      ],
    },
    target,
  )
  expect(compiled.compiler.version).toBe('5')
  expect(compiled.sourceHash).toBe('sha256:' + digest)
})

// Original compiler 6 scripts sealed and executed in review/m03-saved-locators/evidence/focus.
it.each([
  ['playwright', 37739, '6e997b9ce00807115eaf603098a0f74c49edcfaf66d0601cb0bfff66ca66390d'],
  ['selenium', 42633, 'f9dc1e93e17251fda81e0ba1cdd939a5819f4a25563eb9b6dace1d1525d93556'],
] as const)('preserves the retained compiler 6 %s script byte for byte', (target, port, digest) => {
  const compiled = compileNativePlan(
    {
      version: 1,
      baseUrl: `http://127.0.0.1:${port}/checkout`,
      steps: [
        {
          stepId: 'qjstep_0',
          operationId: 'browser.navigation.navigate.to.environment.base.url',
          version: '1',
          inputs: {},
        },
        { stepId: 'qjstep_1', operationId: 'browser.navigation.reload', version: '1', inputs: {} },
        {
          stepId: 'qjstep_2',
          operationId: 'browser.element.state.assertion.assert.element.focused',
          version: '1',
          locatorMode: 'strict',
          inputs: { expected: true, elementName: '#receipt' },
        },
        {
          stepId: 'qjstep_3',
          operationId: 'browser.element.state.assertion.assert.element.empty',
          version: '1',
          locatorMode: 'strict',
          inputs: { expected: true, elementName: '#receipt' },
        },
      ],
    },
    target,
  )
  expect(compiled.compiler.version).toBe('6')
  expect(compiled.sourceHash).toBe('sha256:' + digest)
})

// Original compiler 7 scripts sealed and executed in review/m03-saved-locators/evidence/controls.
it.each([
  ['playwright', 35215, '5004ad4b5e550771f9fbbe10bf4d24a58644915a519f97121f5c7411637cc038'],
  ['selenium', 38453, '5e20a8753bedb0fe171233e47352de0fcbd83448b13304db9dce1edcf2f7d009'],
] as const)('preserves the retained compiler 7 %s script byte for byte', (target, port, digest) => {
  const compiled = compileNativePlan(
    {
      version: 1,
      baseUrl: `http://127.0.0.1:${port}/checkout`,
      steps: [
        {
          stepId: 'qjstep_0',
          operationId: 'browser.navigation.navigate.to.environment.base.url',
          version: '1',
          inputs: {},
        },
        { stepId: 'qjstep_1', operationId: 'browser.navigation.reload', version: '1', inputs: {} },
        {
          stepId: 'qjstep_2',
          operationId: 'browser.assertions.checked',
          version: '1',
          locatorMode: 'strict',
          inputs: { checked: true, target: '#receipt' },
        },
        {
          stepId: 'qjstep_3',
          operationId: 'browser.assertions.visible',
          version: '1',
          locatorMode: 'strict',
          inputs: { target: '#receipt' },
        },
      ],
    },
    target,
  )
  expect(compiled.compiler.version).toBe('7')
  expect(compiled.sourceHash).toBe('sha256:' + digest)
})

// Original compiler 8 scripts sealed and executed in review/m03-saved-locators/evidence/hidden.
it.each([
  ['playwright', 40841, 'a3d2ab556fc4540f9a99831769f6e937c795349dd9686e0bb3230e627528ea35'],
  ['selenium', 37991, '3f1fa715847e9afeb9ea84ce5f60a54a0c5347dd58c26e094210eb2f906a295b'],
] as const)('preserves the retained compiler 8 %s script byte for byte', (target, port, digest) => {
  const compiled = compileNativePlan(
    {
      version: 1,
      baseUrl: `http://127.0.0.1:${port}/checkout`,
      steps: [
        {
          stepId: 'qjstep_0',
          operationId: 'browser.navigation.navigate.to.environment.base.url',
          version: '1',
          inputs: {},
        },
        { stepId: 'qjstep_1', operationId: 'browser.navigation.reload', version: '1', inputs: {} },
        {
          stepId: 'qjstep_2',
          operationId: 'browser.assertions.hidden',
          version: '1',
          locatorMode: 'strict',
          inputs: { target: '#receipt' },
        },
        {
          stepId: 'qjstep_3',
          operationId: 'browser.browser.assertion.assert.page.title',
          version: '1',
          inputs: { expected: 'Checkout' },
        },
      ],
    },
    target,
  )
  expect(compiled.compiler.version).toBe('8')
  expect(compiled.sourceHash).toBe('sha256:' + digest)
})

// Compiler 9 receipts predate the first two-digit compiler version.
it.each([
  ['playwright', 37207, '1681c800d3a972eb66f1ef575ba126de0544996ab7935e397047e51ac9210344'],
  ['selenium', 41895, '4a5fe5e977cb7269ba13bfcb472116521f62d75efd7f76b8fa4c3ca15dce63ff'],
] as const)('preserves the sealed compiler 9 %s source', (target, port, sourceHash) => {
  const compiled = compileNativePlan(
    {
      version: 1,
      baseUrl: `http://127.0.0.1:${port}/checkout`,
      steps: [
        {
          stepId: 'qjstep_0',
          operationId: 'browser.navigation.navigate.to.environment.base.url',
          version: '1',
          inputs: {},
        },
        { stepId: 'qjstep_1', operationId: 'browser.navigation.reload', version: '1', inputs: {} },
        {
          stepId: 'qjstep_2',
          operationId: 'browser.element.state.assertion.assert.element.enabled',
          version: '1',
          locatorMode: 'strict',
          inputs: { expected: true, elementName: '#receipt' },
        },
        {
          stepId: 'qjstep_3',
          operationId: 'browser.browser.assertion.assert.page.title',
          version: '1',
          inputs: { expected: 'Checkout' },
        },
      ],
    },
    target,
  )
  expect(compiled.compiler.version).toBe('9')
  expect(compiled.sourceHash).toBe('sha256:' + sourceHash)
})
