import { ServiceError } from '@/services/shared/errors'
import { testRunSchema } from '@/constants/form-opts/test-run-form-opts'
import { RECENT_PERIOD_DAYS } from '@/services/shared/constants'
import { Prisma, TestRunResult, TestRunStatus } from '@prisma/client'
import { z } from 'zod'

/** How a run is recorded when it was refused before any test ran. It isn't a failure and doesn't keep its name. */
export const refusedAtStart = {
  status: TestRunStatus.COMPLETED,
  result: TestRunResult.CANCELLED,
  evidenceHealth: 'infrastructure_failure',
} as const

export function wasRefusedAtStart(run: { status: string; result: string; evidenceHealth: string }): boolean {
  return (
    run.status === refusedAtStart.status &&
    run.result === refusedAtStart.result &&
    run.evidenceHealth === refusedAtStart.evidenceHealth
  )
}

export function buildOrExpression(expressions: string[]): string | null {
  if (expressions.length === 0) {
    return null
  }
  if (expressions.length === 1) {
    return expressions[0]
  }
  return expressions.join(' or ')
}

export function normalizeSuiteSelection(
  selection: z.infer<typeof testRunSchema>['testSuites'][number],
  availableTestCaseIds: string[],
) {
  if (selection.runAll) {
    return {
      testSuiteId: selection.testSuiteId,
      runAll: true,
      testCaseIds: [] as string[],
    }
  }

  const selectedTestCaseIds = selection.testCaseIds.filter(testCaseId => availableTestCaseIds.includes(testCaseId))

  if (selectedTestCaseIds.length === availableTestCaseIds.length) {
    return {
      testSuiteId: selection.testSuiteId,
      runAll: true,
      testCaseIds: [] as string[],
    }
  }

  return {
    testSuiteId: selection.testSuiteId,
    runAll: false,
    testCaseIds: selectedTestCaseIds,
  }
}

export function isCancelledOrCancellingStatus(status: TestRunStatus): boolean {
  return status === TestRunStatus.CANCELLED || status === TestRunStatus.CANCELLING
}

export function buildTestRunsWhereClause(filter?: string): Prisma.TestRunWhereInput {
  const whereClause: Prisma.TestRunWhereInput = {}
  if (filter === 'recentFailed') {
    const threshold = new Date()
    threshold.setDate(threshold.getDate() - RECENT_PERIOD_DAYS)
    whereClause.result = TestRunResult.FAILED
    whereClause.completedAt = {
      not: null,
      gte: threshold,
    }
  }
  return whereClause
}

// A capsule must bind each case once. A matching suite tag identifies its context
// even if the case also belongs to other, untagged suites.
export function taggedCaseSelection(testCase: {
  id: string
  title: string
  TestSuite: Array<{ id: string; tags: { id: string }[] }>
}) {
  const tagged = testCase.TestSuite.filter(suite => suite.tags.length > 0)
  const candidates = tagged.length ? tagged : testCase.TestSuite
  if (!candidates.length)
    throw new ServiceError(`Add "${testCase.title}" to a suite before running it by tag.`, 'VALIDATION', 400)
  if (candidates.length > 1)
    throw new ServiceError(
      `"${testCase.title}" matches multiple suites. Choose By Test Suites and select one suite.`,
      'VALIDATION',
      400,
    )
  return { testCaseId: testCase.id, testSuiteId: candidates[0].id }
}
