import type { Prisma, PrismaClient, TestRun, TestRunEvidenceHealth } from '@prisma/client'
import prisma from '@/config/db-config'
import { formatDateTime } from '@/lib/utils'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { runName, runTitle, runTitleSelect } from './run-title'
import { reportByteVerificationMessage } from '@/services/test-run/journey-report-seal'
import { summarizeRunEvidence } from '@/services/test-run/run-evidence-summary-service'
import { journeyRunBindingSelection, runAttemptSelection, withRunSummary } from '@/services/test-run/test-run-summary'

type Context = { kind: string; id: string }
type Answer = { content: string; records: ConversationRecord[] }

function attachedScope(targetProjectId: string, context?: Context | null): Prisma.TestRunWhereInput | null {
  if (!context) return {}
  switch (context.kind) {
    case 'TEST_RUN':
      return { id: context.id }
    case 'REPORT':
      return { reports: { some: { id: context.id, targetProjectId } } }
    case 'TEST_CASE':
      return { testCases: { some: { testCase: { id: context.id, targetProjectId } } } }
    case 'QUALITY_JOURNEY':
      return { qualityJourneyExecutionBinding: { executionCycle: { journeyId: context.id, targetProjectId } } }
    default:
      return null
  }
}

function runLink(id: string, title: string): ConversationRecord {
  return { kind: 'TEST_RUN', id, title: title.slice(0, 512) }
}

const terminalEvidence: Record<TestRunEvidenceHealth, string> = {
  valid: 'The current report is readable and matches the saved run selection.',
  invalid_missing_report: 'Report evidence is unavailable.',
  invalid_empty_run: 'The report contains no execution evidence.',
  invalid_missing_test_cases: 'The report is missing expected test scenarios.',
  invalid_unmatched_scenarios: 'The report does not match the expected scenarios.',
  invalid_placeholder_binary: 'Evidence is invalid because the runner used a placeholder binary.',
  invalid_stale_runtime: 'Evidence is invalid because the runtime is stale.',
  infrastructure_failure: 'An infrastructure failure prevented evidence verification.',
}

async function describeTerminalEvidence(run: TestRun, client: PrismaClient) {
  const scope = { id: run.id, targetProjectId: run.targetProjectId }
  try {
    const evidence = await summarizeRunEvidence(run.runId, client, undefined, scope)
    if (evidence.status === run.status && evidence.result === run.result) {
      if (
        evidence.reportByteVerification === 'mismatch' ||
        (evidence.evidenceHealth === 'valid' && evidence.reportByteVerification)
      )
        return reportByteVerificationMessage[evidence.reportByteVerification]
      return terminalEvidence[evidence.evidenceHealth]
    }
  } catch {
    return 'Current report evidence could not be verified.'
  }
  return 'The run changed while evidence was being checked. Open it for its current status.'
}

async function readExactStatus(
  selected: { id: string; runId: string },
  targetProjectId: string,
  where: Prisma.TestRunWhereInput,
  client: PrismaClient,
) {
  const row = await client.testRun.findFirst({
    where: { id: selected.id, runId: selected.runId, AND: [where] },
    include: {
      environment: true,
      testCases: runTitleSelect.testCases,
      _count: runTitleSelect._count,
      runtimeCapsuleExecutionAttempt: runAttemptSelection,
      qualityJourneyExecutionBinding: journeyRunBindingSelection,
      reports: {
        where: { targetProjectId },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: 7,
        select: { id: true, name: true },
      },
    },
  })
  if (!row) return null
  const run = withRunSummary(row)
  const startedAt = row.runtimeCapsuleExecutionAttempt?.startedAt
  const terminal = run.status === 'COMPLETED' || run.status === 'CANCELLED'
  const attempt = run.runSummary.attempt
  const evidence = !terminal
    ? 'Evidence is pending.'
    : run.runSummary.neverStarted
      ? 'Execution evidence is not expected.'
      : await describeTerminalEvidence(row, client)
  const ownership = attempt
    ? `The execution attempt was recorded as ${attempt.state.toLowerCase()}.`
    : 'No execution attempt is recorded.'
  let start = 'Runner start is unconfirmed.'
  if (run.runSummary.neverStarted) start = 'The checks did not start.'
  else if (startedAt) start = `Runner start was recorded at ${formatDateTime(startedAt)}.`
  else if (attempt?.state === 'STARTING')
    start = 'The runner has been claimed. Runner start is unconfirmed. Browser start has not been observed.'
  const liveStatus = run.runSummary.ownershipUnconfirmed
    ? ' Appraise cannot confirm whether the original run is still active.'
    : ''
  const state = `Run status: ${run.status.toLowerCase()}. Recorded result: ${run.result.toLowerCase()}. ${evidence} ${ownership} ${start}${liveStatus}`
  const name = runName(row)
  const records: ConversationRecord[] = [runLink(run.id, `Open run · ${name}`)]
  for (const report of row.reports)
    records.push({
      kind: 'REPORT',
      id: report.id,
      title: row.reports.length === 1 ? 'Open report' : `Open report · ${report.name}`.slice(0, 512),
    })
  return { content: `${name}. ${state} Checked ${formatDateTime(new Date())}.`, records }
}

/** Observation only. Both the candidate lookup and the evidence read retain the active project. */
export async function answerRunStatus(
  targetProjectId: string,
  query: string,
  context?: Context | null,
  client: PrismaClient = prisma,
): Promise<Answer> {
  const name = query.trim()
  const attachment = attachedScope(targetProjectId, context)
  if (!attachment || (!name && context?.kind !== 'TEST_RUN'))
    return { content: 'Which run do you mean? Attach a run or give its exact name.', records: [] }
  const where = { targetProjectId, ...attachment, ...(name && { OR: [{ id: name }, { runId: name }, { name }] }) }
  const candidates = await client.testRun.findMany({
    where,
    orderBy: { id: 'asc' },
    take: 9,
    select: { id: true, runId: true, ...runTitleSelect },
  })
  const missing = {
    content: 'I couldn’t find that run in this project and context. Check its exact saved name.',
    records: [],
  }
  if (!candidates.length) return missing
  if (candidates.length > 1)
    return {
      content: 'Several runs match. Open the run you want to inspect, or choose Attach next to it and ask again.',
      records: candidates.slice(0, 8).map(run => runLink(run.id, runTitle(run))),
    }
  return (await readExactStatus(candidates[0]!, targetProjectId, where, client)) ?? missing
}
