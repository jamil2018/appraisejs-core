import { expect, it } from 'vitest'
import { isRerunApprovalRequest, latestRerunReview } from './rerun-review'

it('takes only the words on the button as permission', () => {
  for (const text of ['Allow and rerun', 'allow and rerun.', 'Allow and rerun this check'])
    expect(isRerunApprovalRequest(text), text).toBe(true)
  for (const text of [
    'Looks good',
    'Yes',
    'OK',
    'Rerun',
    'Allow',
    'Allow once',
    'Allow and rerun everything',
    'Don’t allow and rerun',
  ])
    expect(isRerunApprovalRequest(text), text).toBe(false)
})

it('binds a typed permission to the review at the end of the chat, and to nothing older', () => {
  const reviewHash = `sha256:${'a'.repeat(64)}`
  const offer = {
    id: 'ce6e10c6-0a25-4b98-ba5a-6000300c992e',
    role: 'APPRAISE',
    records: [{ kind: 'TEST_RUN' as const, id: 'run-1', title: 'Checkout', historicalRerun: { reviewHash } }],
  }
  expect(latestRerunReview([offer])).toEqual({ messageId: offer.id, testRunId: 'run-1', reviewHash })
  expect(latestRerunReview([offer, { id: 'later', role: 'USER', records: [] }])).toBeUndefined()
})
