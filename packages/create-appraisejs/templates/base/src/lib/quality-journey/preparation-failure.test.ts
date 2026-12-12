import { expect, it } from 'vitest'
import { readPreparationFailure } from './preparation-failure'

it('reports the recorded mapping rejection without exposing the underlying preparation proposal', () => {
  const marker = {
    stage: 'SEMANTIC_VALIDATION',
    reason: 'SEMANTIC_VALIDATION_DID_NOT_COMPLETE',
    candidate: { content: 'private proposal text' },
    rejection: {
      kind: 'CANONICAL',
      message: 'Automation changed the approved scenario steps.',
      approvedStepMismatch: { scenario: 1, reason: 'OMITTED', steps: [2], private: 'private diagnostic' },
    },
  }
  expect(readPreparationFailure(JSON.stringify(marker))).toEqual({
    summary: 'Appraise rejected the proposed mapping before submitting it for preparation.',
    detail: 'Automation changed the approved scenario steps.',
    stepIssue: true,
    stepMismatch: { scenario: 1, reason: 'OMITTED', steps: [2] },
  })
  expect(
    readPreparationFailure(
      JSON.stringify({
        ...marker,
        rejection: { kind: 'CANONICAL', message: 'Private provider or target details' },
      }),
    )?.detail,
  ).toBeNull()
})

it('does not describe a reserved canonical submission as failed', () => {
  expect(readPreparationFailure(JSON.stringify({ stage: 'CANONICAL_SUBMISSION' }))).toBeNull()
  expect(readPreparationFailure('unreadable')).toBeNull()
})

it.each([
  ['Automation changed an approved browser assertion.', undefined],
  ['Scenario review needs an explicit browser assertion and expected value.', true],
])('surfaces a safe recovery path for the fixed assertion diagnosis', (message, requiresReview) => {
  const view = readPreparationFailure(
    JSON.stringify({
      stage: 'SEMANTIC_VALIDATION',
      reason: 'SEMANTIC_VALIDATION_DID_NOT_COMPLETE',
      rejection: { kind: 'CANONICAL', message },
      candidate: { value: 'provider-only operand' },
    }),
  )
  expect(view).toMatchObject({ detail: message, stepIssue: true })
  expect(view?.requiresScenarioReview).toBe(requiresReview)
  expect(JSON.stringify(view)).not.toContain('provider-only operand')
})
