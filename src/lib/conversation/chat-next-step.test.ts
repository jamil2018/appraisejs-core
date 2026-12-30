import { expect, it } from 'vitest'
import { chatActionGuidance, chatNextStep } from './chat-next-step'

it.each([
  ['We need test the search feature of blogen.', 'QUALITY_JOURNEY'],
  ['Can we test search with no results?', 'QUALITY_JOURNEY'],
  ['Create a test case', 'TEST_CASE'],
  ['Create a test suite for sign in', 'TEST_SUITE'],
  ['Set up a locator group', 'LOCATOR_GROUP'],
  ['Create a case template', 'CASE_TEMPLATE'],
  ['Add an environment', 'ENVIRONMENT'],
  ['Draft a step definition', 'STEP_DEFINITION'],
  ['Create an action', 'STEP_DEFINITION'],
  ['Create a new action to check a price', 'STEP_DEFINITION'],
  ['Make a tag', 'TAG'],
  ['Create a module', 'MODULE'],
  ['Save a locator', 'LOCATOR'],
])('offers a scoped review for %s', (content, kind) => {
  expect(chatNextStep(content)?.kind).toBe(kind)
  expect(chatNextStep(content)?.question).toMatch(/^Would you like.*\?$/)
  expect(chatActionGuidance(content)).toContain('Do not repeat')
})
it.each([
  'Do not test checkout',
  'Can we test login or signup?',
  'Test the latest run',
  'Rerun last test',
  'Test this feature',
  'How many tests are there?',
  '/runs summarize',
  'Add cases to the suite',
  'Test checkout in another project',
  'Thanks',
  'Create an action plan',
  'Set up a GitHub Action',
])('does not guess an action for %s', text => expect(chatNextStep(text)).toBeUndefined())
