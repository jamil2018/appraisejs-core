import { describe, expect, it } from 'vitest'
import type { CapsuleCommandReceiptV1 } from './command-receipt-contract'
import type { NativeExecutionReceipt } from './native-execution-receipt'
import { projectNativeReport, readNativeFailureObservation } from './native-report'
import { parseCucumberReportText } from '@/lib/test-run/report-parser'

const digest = (c: string) => 'sha256:' + c.repeat(64)
const file = { path: '/qa/chrome', hash: digest('c') }
const receipt: NativeExecutionReceipt = {
  version: 1,
  compiler: { id: 'appraise.native', version: '1' },
  target: 'playwright',
  script: 'appraise.playwright.cjs',
  sourceHash: digest('1'),
  planHash: digest('2'),
  projectPackage: file,
  frameworkPackage: file,
  frameworkEntry: file,
  browser: file,
  qaNoSandbox: false,
  scenarioRevisionId: 'revision-1',
  scenarioContentHash: digest('3'),
  caseTitle: 'Checkout',
  steps: [
    { id: 'qjstep_0', approvedStepId: 'open', gherkinStep: 'Given open checkout' },
    { id: 'qjstep_1', approvedStepId: 'title', expected: 'Thanks', gherkinStep: 'Then check title' },
  ],
}
const expectedCase = { validationId: 'valid1', caseId: 'case1', suiteId: 'suite1', scenarioId: 'scenario1' }
const selection: CapsuleCommandReceiptV1['selection'] = {
  correlationTagKind: 'case-id',
  expectedCases: [expectedCase],
  expectedCaseCount: 1,
  expectedScenarioCount: 1,
  expectedIdentifierTags: ['@tc_case1', '@ts_suite1', '@appraise_validation_valid1'],
  tagExpression: '@tc_case1',
  browser: 'chromium',
  environmentId: 'env-1',
}
const result = {
  version: 1,
  target: 'playwright',
  planHash: receipt.planHash,
  status: 'FAILED',
  steps: [
    { stepId: 'qjstep_0', status: 'PASSED' },
    { stepId: 'qjstep_1', status: 'FAILED', expected: 'Thanks', observed: 'Checkout' },
  ],
}
const input = {
  runId: 'run1',
  testRunId: 'db1',
  attemptId: 'attempt1',
  receiptHash: digest('4'),
  exitCode: 1,
  receipt,
  selection,
  stdout: JSON.stringify(result),
}
const lineage = {
  ...input,
  sourceHash: receipt.sourceHash,
  target: receipt.target,
  scenarioRevisionId: receipt.scenarioRevisionId,
  scenarioContentHash: receipt.scenarioContentHash,
  stepIndex: 1,
  approvedStepId: 'title',
  selectedStepId: 'qjstep_1',
}
describe('Native result projection and retained provenance', () => {
  it('supports the canonical Reports parser while retaining original observations and both step identities', () => {
    const projected = projectNativeReport(input)
    const parsed = parseCucumberReportText(JSON.stringify(projected))
    expect(parsed.features[0]?.scenarios[0]?.steps.map(s => s.status)).toEqual(['passed', 'failed'])
    const metadata = projected[0]!.appraiseNative
    expect(metadata.report).toEqual(result)
    expect(readNativeFailureObservation(metadata, lineage)).toEqual({ expected: 'Thanks', observed: 'Checkout' })
    for (const key of [
      'testRunId',
      'attemptId',
      'runId',
      'receiptHash',
      'sourceHash',
      'scenarioRevisionId',
      'scenarioContentHash',
      'approvedStepId',
      'selectedStepId',
      'target',
    ]) {
      expect(readNativeFailureObservation(metadata, { ...lineage, [key]: 'substituted' })).toBeUndefined()
    }
  })
  it('projects only an entirely passed run as a pass', () => {
    const pass = { ...result, status: 'PASSED', steps: result.steps.map(s => ({ ...s, status: 'PASSED' })) }
    expect(
      projectNativeReport({ ...input, stdout: JSON.stringify(pass), exitCode: 0 })[0]?.appraiseNative.report.status,
    ).toBe('PASSED')
    expect(() =>
      projectNativeReport({ ...input, stdout: JSON.stringify({ ...result, status: 'PASSED' }), exitCode: 0 }),
    ).toThrow()
  })
  it.each([
    ['foreign plan', { ...result, planHash: digest('6') }, 1],
    ['foreign backend', { ...result, target: 'selenium' }, 1],
    ['wrong step', { ...result, steps: result.steps.toReversed() }, 1],
    ['unobserved failure', { ...result, steps: [result.steps[0], { stepId: 'qjstep_1', status: 'FAILED' }] }, 1],
    ['early process exit', result, 2],
    ['startup error', { ...result, status: 'ERROR', steps: result.steps.map(s => ({ ...s, status: 'SKIPPED' })) }, 2],
  ] as const)('declines %s', (label, value, code) => {
    expect(() => projectNativeReport({ ...input, stdout: JSON.stringify(value), exitCode: code })).toThrow()
  })
})
