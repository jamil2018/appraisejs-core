import { expect, it } from 'vitest'

import { replaceStepReferences } from './step-references'

it('swaps locator ids everywhere a step repeats them and leaves other text alone', () => {
  const step = {
    gherkinStep: 'Then "local-id" should contain "Free shipping"',
    parameters: [{ name: 'target', value: 'local-id' }],
    invocation: {
      inputs: { target: { locatorId: 'local-id' }, text: 'mentions local-id' },
      presentation: { sentence: 'Check local-id' },
    },
  } as unknown as Parameters<typeof replaceStepReferences>[0]
  const shared = replaceStepReferences(step, new Map([['local-id', 'locator_shared']]))
  expect(shared).toMatchObject({
    gherkinStep: 'Then "locator_shared" should contain "Free shipping"',
    parameters: [{ value: 'locator_shared' }],
    invocation: { inputs: { target: { locatorId: 'locator_shared' }, text: 'mentions local-id' } },
  })
  expect(replaceStepReferences(shared, new Map([['locator_shared', 'other-id']]))).toMatchObject({
    parameters: [{ value: 'other-id' }],
    invocation: { presentation: { sentence: 'Check other-id' } },
  })
})
