import { expect, it } from 'vitest'

import { approvedStepAt } from './approved-step-mapping'

const approved = [{ stepId: 'open' }, { stepId: 'order' }]

it('credits each browser operation to the approved step it came from', () => {
  const operations = ['open', 'open', 'order', 'order', 'order']
  expect(operations.map((_, index) => approvedStepAt(approved, operations, index)?.stepId)).toEqual(operations)
})

it.each([
  ['a skipped step', ['open', 'open']],
  ['steps out of order', ['order', 'open']],
  ['a step resumed after another', ['open', 'order', 'open']],
  ['a step nobody approved', ['open', 'order', 'pay']],
])('refuses %s', (_, operations) => {
  expect(approvedStepAt(approved, operations, 0)).toBeNull()
})
