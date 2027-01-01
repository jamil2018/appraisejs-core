'use server'

import { confirmDraftedTests } from '@/services/conversation/drafted-tests'
import { applyChatTestReview } from './chat-test-review'

export async function confirmDraftedTestsAction(input: unknown) {
  return applyChatTestReview(
    input,
    confirmDraftedTests,
    ['/authoring', '/modules', '/test-suites', '/test-cases', '/locator-groups', '/locators'],
    'Unable to confirm the save. Reload this chat to check.',
  )
}
