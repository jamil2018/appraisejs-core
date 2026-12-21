import { beforeEach, expect, it, vi } from 'vitest'
import {
  builtInStepDefinitions,
  computeStepReferenceHash,
} from '../../../packages/cucumber-runtime/src/step-definitions'

const mocks = vi.hoisted(() => ({
  environment: vi.fn(),
  suites: vi.fn(),
  cases: vi.fn(),
  project: vi.fn(),
  definitions: vi.fn(),
  transaction: vi.fn(),
  name: vi.fn(),
  ensureTags: vi.fn(),
}))
vi.mock('@/config/db-config', () => ({
  default: {
    environment: { findFirst: mocks.environment },
    testSuite: { findMany: mocks.suites },
    testCase: { findMany: mocks.cases },
    targetProject: { findUnique: mocks.project },
    stepDefinition: { findMany: mocks.definitions },
    testRun: { findFirst: mocks.name },
    $transaction: mocks.transaction,
  },
}))
vi.mock('@/lib/test-suite-identifier-service', () => ({ ensureTestSuiteIdentifierTags: mocks.ensureTags }))

import { createIndependentAuthoredCapsuleTestRun, createTestRunFromValidatedValue } from './test-run-service'

const definition = builtInStepDefinitions.find(item => item.identity.id === 'browser.assertions.text')!
const navigation = builtInStepDefinitions.find(
  item => item.identity.id === 'browser.navigation.navigate.to.environment.base.url',
)!
const navigationJson = JSON.stringify({
  step: {
    id: navigation.identity.id,
    version: navigation.identity.version,
    definitionHash: computeStepReferenceHash(navigation),
  },
  inputs: {},
})
const invocationJson = JSON.stringify({
  step: {
    id: definition.identity.id,
    version: definition.identity.version,
    definitionHash: computeStepReferenceHash(definition),
  },
  inputs: { target: 'locator', text: 'Expected' },
})
const form = (testCaseIds: string[]) => ({
  name: 'Synthetic run',
  environmentId: 'environment',
  browserEngine: 'CHROMIUM' as const,
  tags: [],
  testSuites: [{ testSuiteId: 'suite', runAll: false, testCaseIds }],
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.environment.mockResolvedValue({ id: 'environment' })
  mocks.suites.mockResolvedValue([
    {
      id: 'suite',
      name: 'Suite',
      tags: [],
      testCases: [
        { id: 'case-a', title: 'A', tags: [] },
        { id: 'case-b', title: 'B', tags: [] },
      ],
    },
  ])
  mocks.project.mockResolvedValue({ kind: 'LOCAL_WORKSPACE', automationFramework: null })
  mocks.definitions.mockResolvedValue(
    [definition, navigation].map(item => ({
      id: item.identity.id,
      version: item.identity.version,
      definitionJson: JSON.stringify(item),
    })),
  )
  mocks.transaction.mockImplementation(() => {
    throw new Error('TestRun transaction must not begin')
  })
})

it('refuses repeated partial IDs before identifier preparation or TestRun creation', async () => {
  await expect(createTestRunFromValidatedValue(form(['case-a', 'case-a']), 'project')).rejects.toMatchObject({
    statusCode: 400,
  })
  expect(mocks.ensureTags).not.toHaveBeenCalled()
  expect(mocks.transaction).not.toHaveBeenCalled()
})

it('refuses a removed case from a fresh page selection rather than narrowing scope', async () => {
  await expect(createTestRunFromValidatedValue(form(['case-a', 'removed']), 'project')).rejects.toMatchObject({
    statusCode: 400,
  })
  expect(mocks.transaction).not.toHaveBeenCalled()
})

it('refuses an assertion requiring a page before a fresh page is opened', async () => {
  mocks.cases.mockResolvedValue([
    {
      id: 'case-a',
      steps: [{ invocationJson }],
      TestSuite: [{ id: 'suite', targetProjectId: 'project' }],
    },
  ])
  await expect(
    createIndependentAuthoredCapsuleTestRun({
      targetProjectId: 'project',
      environmentId: 'environment',
      name: 'No page',
      selections: [{ testSuiteId: 'suite', testCaseId: 'case-a' }],
    }),
  ).rejects.toMatchObject({ statusCode: 400, message: expect.stringMatching(/Open the environment/) })
  expect(mocks.transaction).not.toHaveBeenCalled()
})

it('refuses an oversized explicit runAll selection before the TestRun transaction', async () => {
  const selections = Array.from({ length: 49 }, (_, index) => ({ testSuiteId: 'suite', testCaseId: `case-${index}` }))
  mocks.cases.mockResolvedValue(
    selections.map(item => ({
      id: item.testCaseId,
      steps: [{ invocationJson: navigationJson }, { invocationJson }],
      TestSuite: [{ id: 'suite', targetProjectId: 'project' }],
    })),
  )
  await expect(
    createIndependentAuthoredCapsuleTestRun({
      targetProjectId: 'project',
      environmentId: 'environment',
      name: 'Too many cases',
      selections,
    }),
  ).rejects.toMatchObject({ statusCode: 400, message: expect.stringMatching(/too large/) })
  expect(mocks.transaction).not.toHaveBeenCalled()
})
