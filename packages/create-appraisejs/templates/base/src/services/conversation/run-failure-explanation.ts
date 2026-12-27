import type { PrismaClient, TestRunEvidenceHealth, TestRunIntent, TestRunResult, TestRunStatus } from '@prisma/client'

import prisma from '@/config/db-config'
import type { ReportFailureExplanation } from '@/lib/report-failure-explanation'
import type { SortedFailure } from '@/lib/test-failure/sort-failure'
import { failureLabels } from '@/lib/test-failure/labels'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { readVerifiedReportFailure } from '@/services/report/failure-explanation'
import { readSortedFailures } from '@/services/report/sorted-failures'
import { stepName } from './run-title'

/** Longer answers are hard to read in a chat. The run lists every failure. */
const maxExplained = 5

type Selection = { reportId: string; reportStepId?: string }
type Answer = { content: string; records: ConversationRecord[] }
type Outcome = { status: TestRunStatus; result: TestRunResult; evidenceHealth: TestRunEvidenceHealth }

function nonAssertionOutcome(run: Outcome) {
  if (run.status === 'CANCELLED') return 'This run was cancelled, so it does not show whether a test failed.'
  if (run.status !== 'COMPLETED')
    return `This run is ${run.status.toLowerCase()}. Its final outcome and failure evidence are pending.`
  if (run.evidenceHealth === 'infrastructure_failure')
    return 'The run records an infrastructure failure. Inspect the runner diagnostics for the setup or execution error.'
  if (run.result === 'PASSED') return 'This run passed, so there is no failure to explain.'
  if (run.result !== 'FAILED')
    return `The completed run has a recorded outcome of ${run.result.toLowerCase()}. No failed assertion is established by that outcome.`
  return null
}

const excerpt = (text: string, limit: number) =>
  text.length <= limit ? text : `${text.slice(0, limit)}… (full text in the report)`

type FailedStep = Awaited<ReturnType<typeof listRunFailedSteps>>[number]

/** A Journey often quotes a control in the test's name. Quoting that again is hard to read. */
function testName(step: FailedStep) {
  const name = excerpt(step.reportScenario.name, 200)
  return /[“”"]/.test(name) ? name : `“${name}”`
}

const heading = (step: FailedStep, failure?: SortedFailure) =>
  `${testName(step)} failed.${failure ? ` ${failureLabels[failure.kind]}.` : ''}`

/** No approval stands behind a test that no Journey made, so its own record is the whole story. */
function describeAuthoredTest(step: FailedStep, failure?: SortedFailure) {
  return [
    heading(step, failure),
    `Failed step: ${excerpt(stepName(step.name), 300)}`,
    ...(failure
      ? [`What happened: ${failure.happened}`, `Why: ${failure.why}`, `Next: ${failure.next}`]
      : ['Open the failed step to see what was recorded.']),
  ].join('\n')
}

function describeJourneyTest(step: FailedStep, explanation: ReportFailureExplanation, failure?: SortedFailure) {
  const recorded = failure ?? {
    happened: explanation.observed,
    why: explanation.uncertainty,
    next: explanation.nextStep,
  }
  // The sealed evidence can quote text that the plain-word label only calls different.
  const happened = explanation.observed.includes('“') ? explanation.observed : recorded.happened
  const next = explanation.sources.findingId ? explanation.nextStep : recorded.next
  return [
    heading(step, failure),
    `Expected: ${excerpt(explanation.expected, 1500)}`,
    `What happened: ${excerpt(happened, 600)}`,
    ...(explanation.hypothesis ? [`Possible cause: ${excerpt(explanation.hypothesis, 400)}`] : []),
    `Why: ${recorded.why}`,
    `Next: ${excerpt(next, 500)}`,
  ].join('\n')
}

async function describe(
  scope: { targetProjectId: string; runId: string; intent: TestRunIntent },
  step: FailedStep,
  sorted: Awaited<ReturnType<typeof readSortedFailures>>,
  client: PrismaClient,
) {
  const failure = sorted.find(item => item.reportStepId === step.id)?.failure
  if (scope.intent !== 'QUALITY_JOURNEY') return describeAuthoredTest(step, failure)
  const { reportId } = step.reportScenario.reportFeature
  const verified = await readVerifiedReportFailure(
    { targetProjectId: scope.targetProjectId, reportId, reportStepId: step.id },
    client,
  )
  if (verified?.explanation.sources.testRunId === scope.runId)
    return describeJourneyTest(step, verified.explanation, failure)
  return `${heading(step)} Its original approval, attempt or sealed evidence could not be verified, so what it expected and what it saw are unknown. Open the failed step and run diagnostics to inspect what was kept.`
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
    orderBy: [{ reportScenario: { line: 'asc' } }, { reportScenarioId: 'asc' }, { order: 'asc' }, { id: 'asc' }],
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
    select: { id: true, status: true, result: true, evidenceHealth: true, intent: true },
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
  const shown = failed.slice(0, maxExplained)
  for (const [index, step] of shown.entries())
    records.push({
      kind: 'REPORT',
      id: step.reportScenario.reportFeature.reportId,
      reportStepId: step.id,
      title: failed.length === 1 ? 'Open failed step' : `${index + 1}. ${step.reportScenario.name}`.slice(0, 512),
    })
  const scope = { targetProjectId, runId, intent: run.intent }
  const reportIds = [...new Set(shown.map(step => step.reportScenario.reportFeature.reportId))]
  const sorted = (
    await Promise.all(reportIds.map(reportId => readSortedFailures({ targetProjectId, reportId }, client)))
  ).flat()
  const answers = await Promise.all(shown.map(step => describe(scope, step, sorted, client)))
  return { content: listAnswers(answers, failed.length > maxExplained), records }
}

function listAnswers(answers: string[], more: boolean) {
  if (answers.length === 1 && !more) return answers[0]!
  return [
    more
      ? `More than ${answers.length} tests failed. Here are the first ${answers.length}. Open the run to see the others.`
      : `${answers.length} tests failed.`,
    ...answers.map((answer, index) => `${index + 1}. ${answer}`),
  ].join('\n\n')
}

/** Explain each failed run of one Journey execution, instead of asking which one the person means. */
export async function answerRunFailures(
  targetProjectId: string,
  runIds: string[],
  client: PrismaClient = prisma,
): Promise<Answer> {
  const answers = await Promise.all(
    runIds.slice(0, maxExplained).map(runId => answerRunFailure(targetProjectId, runId, undefined, client)),
  )
  const records = answers.flatMap(({ records }, index) => {
    const step = records.find(record => record.kind === 'REPORT') ?? records[0]
    return step ? [{ ...step, title: `Open failed test ${index + 1}` }] : []
  })
  return {
    content: listAnswers(
      answers.map(answer => answer.content),
      runIds.length > maxExplained,
    ),
    records,
  }
}
