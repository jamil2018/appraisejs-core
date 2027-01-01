'use server'

import { startReviewedTestRun } from '@/services/conversation/saved-test-run'
import { applyChatTestReview } from './chat-test-review'

export async function startSavedTestRunAction(input: unknown) {
  return applyChatTestReview(
    input,
    startReviewedTestRun,
    ['/test-runs'],
    'The tests could not start. Reload this chat to check.',
  )
}
