import { expect, it } from 'vitest'
import { isCaseDeletionRequest, parseCaseDeletionRequest } from './case-deletion-review'
import { chatNextStep } from './chat-next-step'
import { parseEntityCommand } from './entity-command'
import { parseSavedTestRun } from './saved-test-request'
import {
  isNamedCasesSuiteAddRequest,
  isTestDraftRequest,
  parseAttachedCaseRename,
  parseAttachedCaseSuiteAdd,
  parseExactCaseFromTemplate,
  parseJourneyTestRequest,
  parseNamedCasesSuiteAdd,
  parseWorkspaceRequest,
} from './workspace-request'

// The app says “test scenario”. People who learned “test case” keep getting the same answers.
it.each([
  [parseWorkspaceRequest, 'Find test cases named checkout', { kind: 'TEST_CASE', query: 'checkout' }],
  [parseWorkspaceRequest, 'Find case templates named checkout', { kind: 'CASE_TEMPLATE', query: 'checkout' }],
  [parseEntityCommand, 'Open test cases', { id: 'OPEN_COLLECTION', parameters: { kind: 'TEST_CASE' } }],
  [parseEntityCommand, 'Create a case template', { id: 'OPEN_CREATE_EDITOR', parameters: { kind: 'CASE_TEMPLATE' } }],
  [
    parseEntityCommand,
    'Edit the test case named "Pay by card"',
    { id: 'LOOK_UP_ENTITY', parameters: { kind: 'TEST_CASE', query: 'Pay by card', match: 'name' } },
  ],
  [parseCaseDeletionRequest, 'Delete test cases "Pay by card", "Pay later"', ['Pay by card', 'Pay later']],
  [isCaseDeletionRequest, 'Delete all test cases', true],
  [parseAttachedCaseRename, 'Rename this test case to "Pay later"', 'Pay later'],
  [
    parseAttachedCaseSuiteAdd,
    'Add this test case to suite "Smoke" in module "Store"',
    { suiteName: 'Smoke', moduleName: 'Store' },
  ],
  [
    parseExactCaseFromTemplate,
    'Create a test case "Pay later" from template "Payment"',
    { title: 'Pay later', templateName: 'Payment' },
  ],
  [parseSavedTestRun, 'Run all test cases', { scope: 'all', name: '' }],
  [parseSavedTestRun, 'Run the checkout test case', { scope: 'test', name: 'checkout' }],
  [parseJourneyTestRequest, 'Rerun the checkout test case', { kind: 'TEST_CASE', query: 'checkout' }],
  [isTestDraftRequest, 'Create a test case for checkout', true],
  [(text: string) => chatNextStep(text)?.kind, 'Create a case template', 'CASE_TEMPLATE'],
] as const)('answers the old and new names alike (%#)', (parse, text, expected) => {
  expect(parse(text)).toEqual(expected)
  expect(parse(text.replace(/test case/, 'test scenario').replace(/case template/, 'scenario template'))).toEqual(
    expected,
  )
})

it('opens Actions by its new and old name', () => {
  const actions = { id: 'OPEN_COLLECTION', parameters: { kind: 'STEP_DEFINITION' } }
  expect(parseEntityCommand('Open actions')).toEqual(actions)
  expect(parseEntityCommand('Open the step definitions')).toEqual(actions)
})

it('adds saved test scenarios to a suite only when their titles are quoted', () => {
  expect(
    parseNamedCasesSuiteAdd('Add test scenarios "Pay now", "Pay later" to suite "Smoke" in module "Store"'),
  ).toEqual(parseNamedCasesSuiteAdd('Add cases "Pay now", "Pay later" to suite "Smoke" in module "Store"'))
  expect(isNamedCasesSuiteAddRequest('Add test scenarios for checkout')).toBe(false)
})
