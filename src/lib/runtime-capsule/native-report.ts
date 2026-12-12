import { z } from 'zod'
import type { CapsuleCommandReceiptV1 } from './command-receipt-contract'
import type { NativeExecutionReceipt } from './native-execution-receipt'

const outcome = z.enum(['PASSED', 'FAILED', 'ERROR', 'SKIPPED'])
const resultSchema = z
  .object({
    version: z.literal(1),
    target: z.enum(['playwright', 'selenium']),
    planHash: z.string(),
    status: z.enum(['PASSED', 'FAILED', 'ERROR']),
    steps: z
      .array(
        z
          .object({
            stepId: z.string(),
            status: outcome,
            expected: z.string().max(2000).optional(),
            observed: z.string().max(2000).optional(),
          })
          .strict(),
      )
      .max(128),
  })
  .strict()

/** The native stdout receipt remains attached to the canonical report bytes. Parsing never upgrades an infrastructure error to an assertion. */
export function projectNativeReport(input: {
  stdout: string
  exitCode: number | null
  receipt: NativeExecutionReceipt
  selection: CapsuleCommandReceiptV1['selection']
  attemptId: string
  receiptHash: string
  runId: string
  testRunId: string
}) {
  const { receipt, selection } = input
  if (input.stdout.length > 1024 * 1024) throw new Error('Native result exceeds the report limit.')
  const result = resultSchema.parse(JSON.parse(input.stdout))
  if (
    result.target !== receipt.target ||
    result.planHash !== receipt.planHash ||
    result.steps.length !== receipt.steps.length ||
    result.steps.some((r, i) => r.stepId !== receipt.steps[i]?.id) ||
    input.exitCode !== { PASSED: 0, FAILED: 1, ERROR: 2 }[result.status]
  )
    throw new Error('Native report identity or exit status differs from the sealed command.')
  const stop = result.steps.findIndex(s => s.status !== 'PASSED')
  if (
    result.status === 'ERROR' ||
    (result.status === 'PASSED' && stop !== -1) ||
    (result.status === 'FAILED' &&
      (stop < 0 ||
        result.steps[stop].status !== 'FAILED' ||
        typeof result.steps[stop].observed !== 'string' ||
        typeof result.steps[stop].expected !== 'string' ||
        result.steps[stop].expected !== receipt.steps[stop]?.expected ||
        result.steps.slice(stop + 1).some(s => s.status !== 'SKIPPED')))
  )
    throw new Error('Native execution has incomplete or inconsistent assertion evidence.')
  if (selection.expectedCases.length !== 1) throw new Error('Native pilot requires exactly one frozen case.')
  const selected = selection.expectedCases[0]!
  const tags = selection.expectedIdentifierTags.map(name => ({ name, line: 3 }))
  const steps = result.steps.map((s, i) => {
    const match = /^(Given|When|Then|And|But) (.+)$/.exec(receipt.steps[i]!.gherkinStep)
    if (!match) throw new Error('Native step has no matching frozen Gherkin label.')
    return {
      keyword: match[1] + ' ',
      name: match[2],
      line: i + 5,
      result: {
        status: s.status.toLowerCase(),
        ...(s.status === 'FAILED' ? { error_message: `Expected: ${s.expected}\nObserved: ${s.observed}` } : {}),
      },
    }
  })
  return [
    {
      id: selected.validationId,
      name: receipt.caseTitle,
      keyword: 'Feature',
      line: 1,
      description: '',
      uri: `features/${selected.validationId}.feature`,
      tags: [],
      appraiseNative: {
        version: 1,
        target: receipt.target,
        compiler: receipt.compiler,
        sourceHash: receipt.sourceHash,
        planHash: receipt.planHash,
        scenarioRevisionId: receipt.scenarioRevisionId,
        scenarioContentHash: receipt.scenarioContentHash,
        runId: input.runId,
        testRunId: input.testRunId,
        attemptId: input.attemptId,
        receiptHash: input.receiptHash,
        stepMapping: receipt.steps.map(({ id, approvedStepId }) => ({ stepId: id, approvedStepId })),
        report: result,
      },
      elements: [
        {
          id: selected.scenarioId,
          name: receipt.caseTitle,
          keyword: 'Scenario',
          line: 4,
          type: 'scenario',
          description: '',
          tags,
          steps,
        },
      ],
    },
  ]
}

const nativeEvidence = z.object({
  version: z.literal(1),
  runId: z.string(),
  testRunId: z.string(),
  attemptId: z.string(),
  receiptHash: z.string(),
  target: z.enum(['playwright', 'selenium']),
  scenarioRevisionId: z.string(),
  scenarioContentHash: z.string(),
  planHash: z.string(),
  sourceHash: z.string(),
  report: resultSchema,
  stepMapping: z.array(z.object({ stepId: z.string(), approvedStepId: z.string() })).max(128),
})

/** Verify the attempt and all native source, plan and step identities in a retained report. */
export function matchesNativeReportIdentity(
  raw: unknown,
  expected: Pick<
    z.infer<typeof nativeEvidence>,
    | 'runId'
    | 'testRunId'
    | 'attemptId'
    | 'receiptHash'
    | 'target'
    | 'scenarioRevisionId'
    | 'scenarioContentHash'
    | 'planHash'
    | 'sourceHash'
  > & {
    result: 'PASSED' | 'FAILED'
    steps: ReadonlyArray<{ id: string; approvedStepId: string; expected?: string }>
    projectedStatuses: readonly string[]
  },
) {
  const parsed = nativeEvidence.safeParse(raw)
  if (!parsed.success) return false
  const { report, stepMapping, ...identity } = parsed.data
  const { result, steps, projectedStatuses, ...binding } = expected
  const stop = report.steps.findIndex(step => step.status !== 'PASSED')
  const failed = report.steps[stop]
  const validOutcome =
    result === 'PASSED'
      ? stop === -1
      : failed?.status === 'FAILED' &&
        typeof failed.expected === 'string' &&
        typeof failed.observed === 'string' &&
        failed.expected === steps[stop]?.expected &&
        report.steps.slice(stop + 1).every(step => step.status === 'SKIPPED')
  return (
    validOutcome &&
    Object.entries(binding).every(([key, value]) => identity[key as keyof typeof binding] === value) &&
    report.target === expected.target &&
    report.planHash === expected.planHash &&
    report.status === result &&
    report.steps.length === steps.length &&
    stepMapping.length === steps.length &&
    projectedStatuses.length === steps.length &&
    steps.every(
      (step, index) =>
        report.steps[index].stepId === step.id &&
        report.steps[index].status.toLowerCase() === projectedStatuses[index] &&
        stepMapping[index].stepId === step.id &&
        stepMapping[index].approvedStepId === step.approvedStepId,
    )
  )
}

/** Called only after the reader has validated the full report bytes against their sealed artifact receipt. */
export function readNativeFailureObservation(
  raw: unknown,
  lineage: {
    runId: string
    testRunId: string
    attemptId: string
    receiptHash: string
    target: string
    sourceHash: string
    scenarioRevisionId: string
    scenarioContentHash: string
    stepIndex: number
    approvedStepId: string
    selectedStepId: string
  },
) {
  const parsed = nativeEvidence.safeParse(raw)
  if (!parsed.success) return
  const value = parsed.data
  const step = value.report.steps[lineage.stepIndex]
  const mapping = value.stepMapping[lineage.stepIndex]
  if (
    value.runId !== lineage.runId ||
    value.testRunId !== lineage.testRunId ||
    value.attemptId !== lineage.attemptId ||
    value.receiptHash !== lineage.receiptHash ||
    value.sourceHash !== lineage.sourceHash ||
    value.scenarioRevisionId !== lineage.scenarioRevisionId ||
    value.scenarioContentHash !== lineage.scenarioContentHash ||
    value.target !== lineage.target ||
    value.report.target !== lineage.target ||
    value.planHash !== value.report.planHash ||
    value.report.status !== 'FAILED' ||
    step?.status !== 'FAILED' ||
    step.stepId !== lineage.selectedStepId ||
    mapping?.stepId !== step.stepId ||
    mapping.approvedStepId !== lineage.approvedStepId ||
    typeof step.expected !== 'string' ||
    typeof step.observed !== 'string'
  )
    return
  return { expected: step.expected, observed: step.observed }
}
