import type { PrismaClient, TestRunEvidenceHealth, TestRunResult, TestRunStatus } from '@prisma/client'

import prisma from '@/config/db-config'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import type { ReportFailureExplanation } from '@/lib/report-failure-explanation'
import { readVerifiedReportFailure } from '@/services/report/failure-explanation'

type Selection = { reportId: string; reportStepId?: string }
type Answer = { content: string; records: ConversationRecord[] }
type Outcome = { status: TestRunStatus; result: TestRunResult; evidenceHealth: TestRunEvidenceHealth }

function nonAssertionOutcome(run: Outcome) {
  if (run.status === 'CANCELLED')
    return 'This run was cancelled. Its final outcome does not establish an assertion failure.'
  if (run.status !== 'COMPLETED')
    return `This run is ${run.status.toLowerCase()}. Its final outcome and failure evidence are pending.`
  if (run.evidenceHealth === 'infrastructure_failure')
    return 'The run records an infrastructure failure. Inspect the runner diagnostics for the setup or execution error.'
  if (run.result !== 'FAILED')
    return `The completed run has a recorded outcome of ${run.result.toLowerCase()}. No failed assertion is established by that outcome.`
  return null
}

const excerpt = (text: string, limit: number) =>
  text.length <= limit ? text : `${text.slice(0, limit)}… (full text in the report)`

function describe(explanation: ReportFailureExplanation) {
  const { sources } = explanation
  return [
    `Approved expectation: ${excerpt(explanation.expected, 3000)}`,
    `Observed: ${excerpt(explanation.observed, 600)}`,
    ...(explanation.hypothesis ? [`Triage hypothesis: ${excerpt(explanation.hypothesis, 400)}`] : []),
    `Unknowns: ${explanation.uncertainty}`,
    `Next step: ${excerpt(explanation.nextStep, 500)}`,
    `Scenario revision ${sources.scenarioRevisionId} · approved step ${sources.approvedStepId} · approval ${sources.approvalId}`,
    `Attempt ${sources.attemptId} · evidence receipt ${sources.evidenceReceiptId} · report hash ${sources.reportHash}`,
    ...(sources.findingId ? [`Triage revision ${sources.triageReportRevisionId} · finding ${sources.findingId}`] : []),
  ].join('\n')
}

export async function listRunFailedSteps(
  targetProjectId: string,
  runId: string,
  selected: Selection | undefined,
  client: PrismaClient,
) {
  const report = {
    targetProjectId,
    testRun: { id: runId, targetProjectId },
    ...(selected && { id: selected.reportId }),
  }
  return client.reportStep.findMany({
    where: {
      status: 'FAILED',
      hidden: false,
      ...(selected?.reportStepId && { id: selected.reportStepId }),
      reportScenario: { reportFeature: { report } },
    },
    select: {
      id: true,
      order: true,
      name: true,
      reportScenario: { select: { name: true, reportFeature: { select: { reportId: true } } } },
    },
    orderBy: [{ reportScenarioId: 'asc' }, { order: 'asc' }, { id: 'asc' }],
    take: 8,
  })
}

/** Follow a resolved project/run to its own failed steps. Reading never saves a Reports annotation. */
export async function answerRunFailure(
  targetProjectId: string,
  runId: string,
  selected?: Selection,
  client: PrismaClient = prisma,
): Promise<Answer> {
  const where = { id: runId, targetProjectId }
  const run = await client.testRun.findFirst({
    where,
    select: { id: true, status: true, result: true, evidenceHealth: true },
  })
  if (!run) return { content: 'That run is unavailable in this project.', records: [] }
  const records: ConversationRecord[] = [{ kind: 'TEST_RUN', id: run.id, title: 'Open run diagnostics' }]
  const outcome = nonAssertionOutcome(run)
  if (outcome) return { content: outcome, records: selected ? [] : records }

  const report = { targetProjectId, testRun: where, ...(selected && { id: selected.reportId }) }
  const failed = await listRunFailedSteps(targetProjectId, runId, selected, client)
  if (!failed.length) {
    if (selected)
      return {
        content: 'The selected failed step is unavailable for this run. Check the report or step ID.',
        records: [],
      }
    const reports = await client.report.findMany({
      where: report,
      orderBy: { id: 'asc' },
      select: { id: true, name: true },
      take: 7,
    })
    for (const row of reports)
      records.push({ kind: 'REPORT', id: row.id, title: `Open report · ${row.name}`.slice(0, 512) })
    const content = reports.length
      ? 'The run recorded a failure, but its reports have no visible failed assertion step. Inspect the report and runner diagnostics for setup, hook or execution evidence.'
      : 'The run recorded a failure, but its report evidence is missing. Inspect the run diagnostics.'
    return { content, records }
  }
  for (const step of failed.slice(0, 7)) {
    const title =
      failed.length === 1
        ? 'Open failed step'
        : `${step.id} · ${step.reportScenario.name} · step ${step.order + 1}: ${step.name}`.slice(0, 512)
    records.push({ kind: 'REPORT', id: step.reportScenario.reportFeature.reportId, reportStepId: step.id, title })
  }
  if (failed.length > 1)
    return {
      content:
        'Several steps recorded a failure. Send “Explain step” followed by the failed step ID to choose one.' +
        (failed.length > 7 ? ' The first seven are shown. Open the run to inspect the other steps.' : ''),
      records,
    }

  const step = failed[0]
  const scope = { targetProjectId, reportId: step.reportScenario.reportFeature.reportId, reportStepId: step.id }
  const verified = await readVerifiedReportFailure(scope, client)
  if (!verified || verified.explanation.sources.testRunId !== run.id)
    return {
      content:
        'The report marks this step as failed. Its original approval, attempt or sealed evidence could not be verified. The expected and observed behavior are unknown. Open the failed step and run diagnostics to inspect the retained records.',
      records,
    }
  return { content: describe(verified.explanation), records }
}
