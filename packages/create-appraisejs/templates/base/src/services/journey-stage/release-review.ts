import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'
import prisma from '@/config/db-config'
import {
  hashQualityJourneyExecutionValue as hash,
  journeyClosureSchema,
  qualityJourneyIdentifierSchema as id,
  qualityJourneyTriageReportSchema,
} from '@/lib/quality-journey'
import {
  readHistoricalPassingReleaseApproval,
  readHistoricalRunApproval,
  readReportJourneyAssertion,
} from '@/services/report/journey-assertion-lineage'

const scopeSchema = z
  .object({ targetProjectId: id, journeyId: id, testRunId: id, scenarioRevisionId: id.optional() })
  .strict()
type Scope = z.infer<typeof scopeSchema>
type Approval = NonNullable<Awaited<ReturnType<typeof readHistoricalRunApproval>>>
const frozenRunScope = z.object({
  targetProjectId: id,
  journeyId: id,
  cycleId: id,
  executionCycleId: id,
  runs: z.array(z.object({ testRunId: id, evidenceReceiptId: id, receiptHash: z.string(), scenarioRevisionId: id })),
})

/** The terminal risk decision applies only to the report that reviewed this exact receipt. */
async function readReleaseRisk(scope: Scope, approval: Approval, client: PrismaClient) {
  const row = await client.qualityJourneyClosure.findFirst({
    where: {
      journeyId: scope.journeyId,
      cycleId: approval.cycleId,
      journey: { targetProjectId: scope.targetProjectId },
      report: {
        journeyId: scope.journeyId,
        assignment: { journeyId: scope.journeyId, executionCycleId: approval.sourceCycleId },
      },
    },
    include: { report: { include: { assignment: true, review: true } } },
  })
  if (!row) return { status: 'none' as const }
  const unavailable = { status: 'unavailable' as const }
  try {
    const closure = journeyClosureSchema.parse(JSON.parse(row.closureJson))
    const report = qualityJourneyTriageReportSchema.parse(JSON.parse(row.report.reportJson))
    const raw: unknown = JSON.parse(row.report.assignment.inputJson)
    const frozen = frozenRunScope.parse(raw)
    const matches = frozen.runs.filter(
      r => r.testRunId === scope.testRunId && r.scenarioRevisionId === approval.scenarioRevisionId,
    )
    const run = matches[0]
    if (
      matches.length !== 1 ||
      !run ||
      run.evidenceReceiptId !== approval.receiptId ||
      run.receiptHash !== approval.receiptHash ||
      frozen.targetProjectId !== scope.targetProjectId ||
      frozen.journeyId !== scope.journeyId ||
      frozen.executionCycleId !== approval.sourceCycleId ||
      frozen.cycleId !== approval.cycleId ||
      hash(raw) !== row.report.assignment.inputHash ||
      report.inputHash !== row.report.assignment.inputHash ||
      report.executionCycleId !== approval.sourceCycleId ||
      report.cycleId !== approval.cycleId ||
      report.reportRevisionId !== row.reportRevisionId ||
      hash({ report, source: raw }) !== row.reportHash ||
      row.reportHash !== row.report.contentHash ||
      hash(closure) !== row.contentHash ||
      closure.actorId !== 'USER' ||
      closure.cycleId !== approval.cycleId ||
      closure.journeyId !== scope.journeyId ||
      closure.closureId !== row.id ||
      closure.reportRevision.contentHash !== row.reportHash ||
      closure.reportRevision.artifactId !== row.reportRevisionId ||
      closure.reportRevision.revisionId !== row.reportRevisionId ||
      row.report.review?.journeyId !== scope.journeyId ||
      row.report.review.kind !== closure.decision ||
      row.report.review.requestHash !== row.requestHash
    )
      return unavailable
    if (!closure.riskAcceptance) return { status: 'none' as const }
    return {
      status: 'accepted' as const,
      rationale: closure.riskAcceptance.rationale,
      items: closure.unresolvedItems.map(item => ({ id: item.itemId, summary: item.summary })),
      closureId: row.id,
      reportRevisionId: row.reportRevisionId,
    }
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError) return unavailable
    throw error
  }
}

export async function readReleaseReview(input: Scope, client: PrismaClient = prisma) {
  const scope = scopeSchema.safeParse(input)
  if (!scope.success) return null
  const { targetProjectId, journeyId, testRunId, scenarioRevisionId } = scope.data
  const binding = await client.qualityJourneyExecutionTestRun.findFirst({
    where: {
      testRunId,
      executionCycle: { journeyId, targetProjectId, journey: { targetProjectId } },
      testRun: { targetProjectId },
    },
    select: {
      executionCycleId: true,
      testRun: {
        select: { result: true, status: true, reports: { where: { targetProjectId }, select: { id: true }, take: 2 } },
      },
    },
  })
  if (!binding) return null
  const unavailable = { status: 'unavailable' as const }
  if (
    binding.testRun.status !== 'COMPLETED' ||
    binding.testRun.reports.length !== 1 ||
    (binding.testRun.result !== 'PASSED' && binding.testRun.result !== 'FAILED')
  )
    return unavailable
  const original = await readHistoricalRunApproval(
    {
      targetProjectId,
      testRunId,
      scenarioRevisionId,
      requiredResult: scenarioRevisionId ? undefined : binding.testRun.result,
    },
    client,
  )
  const approval =
    original ??
    (binding.testRun.result === 'PASSED' || scenarioRevisionId
      ? await readHistoricalPassingReleaseApproval({ targetProjectId, testRunId, scenarioRevisionId }, client)
      : null)
  if (!approval || approval.journeyId !== journeyId || approval.sourceCycleId !== binding.executionCycleId)
    return unavailable
  const reportId = binding.testRun.reports[0]!.id
  let failedStep: { id: string; expected: string } | undefined
  const result = approval.result
  if (result === 'FAILED') {
    const steps = await client.reportStep.findMany({
      where: {
        status: 'FAILED',
        reportScenario: {
          reportFeature: { reportId },
          reportTestCases: { some: { reportId, testCaseId: approval.testCaseId } },
        },
      },
      select: { id: true },
      take: 2,
    })
    if (steps.length !== 1) return unavailable
    const reportStepId = steps[0]!.id
    const assertion = await readReportJourneyAssertion({ targetProjectId, reportId, reportStepId }, client)
    if (
      !assertion ||
      assertion.journeyId !== journeyId ||
      assertion.testRunId !== testRunId ||
      assertion.scenarioRevisionId !== approval.scenarioRevisionId ||
      assertion.approvalId !== approval.approvalId ||
      assertion.receiptHash !== approval.receiptHash
    )
      return unavailable
    failedStep = { id: reportStepId, expected: assertion.step.expected }
  }
  return {
    status: 'verified' as const,
    result,
    reportId,
    failedStep,
    approval,
    risk: await readReleaseRisk(scope.data, approval, client),
  }
}
