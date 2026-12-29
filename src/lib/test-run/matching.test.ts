import { describe, expect, it } from 'vitest'
import { TagType, TestRunTestCaseStatus } from '@prisma/client'
import { capsuleCommandHash as hash, runtimeCapsuleManifestClosureFixture } from '@/test/runtime-capsule-test-fixtures'
import {
  hashRuntimeCapsuleValue,
  canonicalRuntimeCapsuleJson,
  runtimeCapsuleManifestSchema,
} from '@/lib/runtime-capsule/contracts'
import { independentScenarioMatcher, findMatchingTestRunTestCase } from '@/lib/test-run/matching'

const identifierTag = (tagExpression: string) => ({
  name: tagExpression.slice(1),
  tagExpression,
  type: TagType.IDENTIFIER,
})

const runTestCase = (
  overrides: Partial<Parameters<typeof findMatchingTestRunTestCase>[0][number]> & {
    id: string
    title: string
    suiteTag?: string
    testCaseTag?: string
  },
) => ({
  id: overrides.id,
  status: overrides.status ?? TestRunTestCaseStatus.PENDING,
  testSuiteId: overrides.testSuiteId ?? 'suite-1',
  testCase: {
    id: `case-${overrides.id}`,
    title: overrides.title,
    tags: overrides.testCaseTag ? [identifierTag(overrides.testCaseTag)] : [],
  },
  testSuite: overrides.suiteTag
    ? {
        id: overrides.testSuiteId ?? 'suite-1',
        name: 'Smoke Suite',
        tags: [identifierTag(overrides.suiteTag)],
      }
    : null,
})

describe('findMatchingTestRunTestCase', () => {
  it('prefers suite and test case identifier tags over scenario titles', () => {
    const suiteOnlyMatch = runTestCase({
      id: 'suite-only',
      title: 'Checkout',
      suiteTag: '@ts_checkout',
      testCaseTag: '@tc_wrong',
    })
    const exactIdentifierMatch = runTestCase({
      id: 'exact',
      title: 'Different title',
      suiteTag: '@ts_checkout',
      testCaseTag: '@tc_pay',
    })

    const match = findMatchingTestRunTestCase([suiteOnlyMatch, exactIdentifierMatch], {
      scenarioName: '[Checkout] Pay with card',
      scenarioTags: ['ts_checkout', '@tc_pay'],
    })

    expect(match).toBe(exactIdentifierMatch)
  })

  it('falls back to bracketed scenario titles and chooses an unfinished candidate first', () => {
    const completedCandidate = runTestCase({
      id: 'completed',
      status: TestRunTestCaseStatus.COMPLETED,
      title: 'Checkout',
    })
    const pendingCandidate = runTestCase({
      id: 'pending',
      status: TestRunTestCaseStatus.PENDING,
      title: 'Checkout',
    })

    const match = findMatchingTestRunTestCase([completedCandidate, pendingCandidate], {
      scenarioName: '[Checkout] Pay with card',
    })

    expect(match).toBe(pendingCandidate)
  })

  it('matches legacy stored identifiers with leading-at names and expressions without it', () => {
    const candidate = runTestCase({
      id: 'legacy',
      title: 'Legacy checkout',
      suiteTag: '@ts_checkout',
      testCaseTag: '@tc_pay',
    })
    candidate.testSuite!.tags[0] = {
      ...candidate.testSuite!.tags[0],
      name: '@ts_checkout',
      tagExpression: 'ts_checkout',
    }
    candidate.testCase.tags[0] = {
      ...candidate.testCase.tags[0],
      name: '@tc_pay',
      tagExpression: 'tc_pay',
    }

    expect(
      findMatchingTestRunTestCase([candidate], {
        scenarioName: 'Renamed scenario',
        scenarioTags: ['@ts_checkout', '@tc_pay'],
      }),
    ).toBe(candidate)
  })
})

describe('independent authored capsule results', () => {
  const original = runTestCase({
    id: 'original',
    title: 'Revised title',
    suiteTag: '@ts_saved',
    testCaseTag: '@tc_saved',
  })
  const other = runTestCase({ id: 'other', title: 'Original title', suiteTag: '@ts_saved', testCaseTag: '@tc_other' })
  const validationId = 'authored_' + 'a'.repeat(64)
  const manifest = runtimeCapsuleManifestSchema.parse({
    schemaVersion: '2',
    projectId: 'project',
    runId: 'run',
    validationHash: hash,
    operationHash: hash,
    projectionHash: hash,
    receiptHash: hash,
    runtimeInputHash: hash,
    source: { kind: 'AUTHORED_TEST_SNAPSHOT', sourceHash: hashRuntimeCapsuleValue({}), snapshot: {} },
    commandReceipt: { path: 'command-receipt.json', hash },
    generator: { id: 'appraise.validation-ast-capsule', version: '2' },
    expectedCases: [{ validationId, suiteId: 'suite-1', caseId: 'case-original', scenarioId: 'scenario-1' }],
    files: [{ path: 'command-receipt.json', role: 'command-receipt', hash, size: 2 }],
    ...runtimeCapsuleManifestClosureFixture(),
  })
  const run = {
    id: 'db',
    runId: 'run',
    targetProjectId: 'project',
    testCases: [other, original],
    runtimeCapsule: {
      id: 'capsule',
      testRunId: 'db',
      targetProjectId: 'project',
      validationHash: hash,
      manifestJson: canonicalRuntimeCapsuleJson(manifest),
      manifestHash: hashRuntimeCapsuleValue(manifest),
    },
  }
  const scenario = {
    scenarioName: 'Original title',
    scenarioTags: ['@appraise_validation_' + validationId, '@ts_suite-1', '@tc_case-original'],
  }

  it('uses the saved IDs when another case has the old title and counts a report link once', () => {
    const match = independentScenarioMatcher(run)
    expect(match(scenario)).toBe(original)
    expect(match(scenario)).toBeUndefined()
  })

  it('distinguishes an unreadable capsule from a legacy report without a capsule', () => {
    const titleOnly = { scenarioName: scenario.scenarioName }
    const unreadable = { ...run.runtimeCapsule, manifestJson: '' }
    expect(independentScenarioMatcher({ ...run, runtimeCapsule: unreadable })(titleOnly)).toBeUndefined()
    expect(independentScenarioMatcher({ ...run, runtimeCapsule: null })(titleOnly)).toBe(other)
  })

  it('does not use a title to fill in a missing, ambiguous or different selection', () => {
    const match = independentScenarioMatcher(run)
    const [tag, suite, tc] = scenario.scenarioTags
    for (const scenarioTags of [
      [suite!, tc!],
      [],
      [tag!, suite!],
      [tag!, '@ts_suite-2', tc!],
      [tag!, suite!, tc!, '@tc_case-other'],
      ['@appraise_validation_authored_' + 'b'.repeat(64), suite!, tc!],
    ]) {
      expect(match({ ...scenario, scenarioTags })).toBeUndefined()
    }
  })
})
