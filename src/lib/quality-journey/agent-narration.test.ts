import { expect, it } from 'vitest'
import {
  analysisOutcome,
  designOutcome,
  discoveryOutcome,
  readableJourneyUpdate,
  resultsOutcome,
} from './agent-narration'

it('admits plain sentences and drops internal details', () => {
  expect(readableJourneyUpdate(' The brief doesn’t say what **Find a post** shows for a blank search. ')).toBe(
    'The brief doesn’t say what Find a post shows for a blank search.',
  )
  expect(readableJourneyUpdate('Order #1042 costs $5.00, so I’m checking “Total: $5.00” on /cart/full.')).toBeDefined()
  for (const text of [
    'I used 7e4b1c9a-1111-4222-8333-444455556666.',
    'The status is NOT_EVALUATED.',
    'I set requirementIds for each scenario.',
    'Mapped scenario-1 to the page.',
    'Drafting {"toolName":"x"}.',
    'x'.repeat(481),
    '  ',
  ])
    expect(readableJourneyUpdate(text), text).toBeUndefined()
})

it('states each outcome from the saved result', () => {
  expect(
    analysisOutcome({
      requirements: [{ statement: 'a' }, { statement: 'b' }],
      scope: { included: ['/explore', 'Search'], excluded: ['Sign-in'] },
      questions: [{ required: true }, { required: false }],
    }),
  ).toBe(
    'Your brief is now 2 criteria, covering 1 page.\n\nI’m leaving these out:\n• Sign-in\n\n' +
      'I need your answer to 1 question before you can approve them.',
  )
  expect(designOutcome(['A', 'B', 'C', 'D', 'E', 'F'])).toMatch(/^I designed 6 test scenarios:\n• A\n[^]*• and 1 more$/)
  expect(
    discoveryOutcome({
      reusable: [
        { resourceId: 'step', resourceKind: 'STEP_DEFINITION' },
        { resourceId: 'step', resourceKind: 'STEP_DEFINITION' },
        { resourceId: 'operation', resourceKind: 'OPERATION' },
      ],
      missing: [{ requirementId: 'one' }],
    }),
  ).toBe('I can use 1 saved step or element. 1 criterion needs something new.')
  expect(
    resultsOutcome(
      [
        { requirementId: 'one', outcome: 'PASSED' },
        { requirementId: 'two', outcome: 'FAILED' },
        { requirementId: 'three', outcome: 'UNRESOLVED' },
      ],
      new Map([
        ['two', 'The total is right.'],
        ['three', 'The cart opens.'],
      ]),
    ),
  ).toBe(
    'I checked the results against 3 criteria: 1 passed, 1 failed, 1 could not be confirmed.\n\n' +
      'Failed:\n• The total is right.\n\nNot confirmed:\n• The cart opens.',
  )
})
