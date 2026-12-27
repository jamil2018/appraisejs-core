import type { PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import { rerunApprovalText, type RerunReview } from '@/lib/conversation/rerun-review'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { readReportJourneyAssertion } from '@/services/report/journey-assertion-lineage'
import { ServiceError } from '@/services/shared/errors'
import {
  readHistoricalRerun,
  readHistoricalRerunSuccessor,
  readJourneyAwaitingRetry,
  startReviewedRerun,
} from '@/services/test-run/historical-rerun-service'
import { listRunFailedSteps } from './run-failure-explanation'
import { answerRunStatus } from './run-status-request'

type Answer = { content: string; records: ConversationRecord[] }
type Selection = { reportId: string; reportStepId?: string }
type Binding = NonNullable<ConversationRecord['historicalRerun']>
type Review = Extract<Awaited<ReturnType<typeof readHistoricalRerun>>, { status: 'ready' }>

function verifiesSelectedFailure(
  testRunId: string,
  lineage: Awaited<ReturnType<typeof readReportJourneyAssertion>>,
  review: Review,
) {
  return Boolean(
    lineage &&
    lineage.testRunId === testRunId &&
    lineage.attemptId === review.attemptId &&
    lineage.scenarioRevisionId === review.scenarioRevisionId &&
    lineage.approvalId === review.approvalId &&
    lineage.evidenceReceiptId === review.receiptId &&
    lineage.receiptHash === review.receiptHash,
  )
}

export const howToAllow = `Check the details, then choose or type “${rerunApprovalText}”.`

const changed =
  'This saved review can no longer verify the selected check and target. Ask for a fresh review from the original failure.'

export async function answerChatRerun(
  targetProjectId: string,
  testRunId: string,
  selected?: Selection,
  client: PrismaClient = prisma,
): Promise<Answer> {
  const steps = await listRunFailedSteps(targetProjectId, testRunId, selected, client)
  if (!steps.length)
    return { content: 'There is no matching failed step in this project and run to review.', records: [] }
  if (steps.length > 1)
    return {
      content: 'Several steps recorded a failure. Attach the exact failed step to review its approved check.',
      records: steps.slice(0, 8).map(step => ({
        kind: 'REPORT',
        id: step.reportScenario.reportFeature.reportId,
        reportStepId: step.id,
        title: `${step.id} · ${step.reportScenario.name} · step ${step.order + 1}: ${step.name}`.slice(0, 512),
      })),
    }
  const selection = { reportId: steps[0].reportScenario.reportFeature.reportId, reportStepId: steps[0].id }
  const lineage = await readReportJourneyAssertion({ targetProjectId, ...selection }, client)
  if (!lineage || lineage.testRunId !== testRunId) return { content: changed, records: [] }
  const scope = lineage.grouped ? { scenarioRevisionId: lineage.scenarioRevisionId } : {}
  const review = await readHistoricalRerun({ targetProjectId, testRunId, ...scope }, client)
  if (!review) return { content: changed, records: [] }
  if (review.status === 'started')
    return answerRerunOutcome(targetProjectId, testRunId, client, scope.scenarioRevisionId)
  if (!verifiesSelectedFailure(testRunId, lineage, review)) return { content: changed, records: [] }
  return {
    content: `This runs one approved check again: ${review.scenarioTitle}. ${howToAllow}`,
    records: [
      {
        kind: 'TEST_RUN',
        id: testRunId,
        title: `Review approved check · ${review.scenarioTitle}`.slice(0, 512),
        historicalRerun: { reviewHash: review.reviewHash, ...selection, ...scope },
      },
    ],
  }
}

export async function answerRerunOutcome(
  targetProjectId: string,
  sourceRunId: string,
  client: PrismaClient = prisma,
  scenarioRevisionId?: string,
): Promise<Answer> {
  const source = await client.testRun.findFirst({
    where: { id: sourceRunId, targetProjectId },
    select: { id: true, name: true, result: true },
  })
  if (!source) return { content: 'The original run is unavailable in this project.', records: [] }
  const original: ConversationRecord = {
    kind: 'TEST_RUN',
    id: source.id,
    rerunRole: 'source',
    title: `Open original run · ${source.name}`.slice(0, 512),
  }
  const started = await readHistoricalRerunSuccessor(
    { targetProjectId, testRunId: sourceRunId, ...(scenarioRevisionId && { scenarioRevisionId }) },
    client,
  )
  if (!started?.successorRunId)
    return {
      content: started
        ? 'The rerun was recorded. Its exact successor run is unavailable.'
        : 'There is no recorded successor rerun for this source in the active project.',
      records: [original],
    }
  const waitingJourneyId = await readJourneyAwaitingRetry(
    { targetProjectId, testRunId: started.successorRunId },
    client,
  )
  if (waitingJourneyId)
    return {
      content: `Original run ${source.id} recorded ${source.result.toLowerCase()}. The rerun is waiting for you. Open its Journey and choose “Allow discovery and run retry”.`,
      records: [{ kind: 'QUALITY_JOURNEY', id: waitingJourneyId, title: 'Open Journey to start the rerun' }, original],
    }
  const status = await answerRunStatus(targetProjectId, '', { kind: 'TEST_RUN', id: started.successorRunId }, client)
  const successorRecords: ConversationRecord[] = status.records
    .slice(0, 7)
    .map(record =>
      record.kind === 'TEST_RUN'
        ? { ...record, rerunRole: 'successor', title: `Open successor run · ${record.id}` }
        : record,
    )
  return {
    content: `Original run ${source.id} recorded ${source.result.toLowerCase()}. Successor rerun ${started.successorRunId}. ${status.content}`,
    records: [original, ...successorRecords],
  }
}

export async function readChatRerunReview(
  targetProjectId: string,
  testRunId: string,
  binding: Binding,
  client: PrismaClient = prisma,
) {
  const review = await readHistoricalRerun(
    {
      targetProjectId,
      testRunId,
      ...(binding.scenarioRevisionId && { scenarioRevisionId: binding.scenarioRevisionId }),
    },
    client,
  )
  if (review?.status === 'started') return review
  if (
    !review ||
    review.reviewHash !== binding.reviewHash ||
    (binding.scenarioRevisionId && review.scenarioRevisionId !== binding.scenarioRevisionId)
  )
    return null
  if (
    binding.reportId &&
    (!binding.reportStepId ||
      !verifiesSelectedFailure(
        testRunId,
        await readReportJourneyAssertion(
          { targetProjectId, reportId: binding.reportId, reportStepId: binding.reportStepId },
          client,
        ),
        review,
      ))
  )
    return null
  return review
}

export async function verifySavedChatRerun(
  scope: {
    targetProjectId: string
    testRunId: string
    scenarioRevisionId?: string
    reviewHash: string
    conversationId: string
    messageId: string
  },
  client: PrismaClient = prisma,
) {
  const message = await client.projectConversationMessage.findFirst({
    where: {
      id: scope.messageId,
      conversationId: scope.conversationId,
      role: 'APPRAISE',
      conversation: { targetProjectId: scope.targetProjectId },
    },
    select: { recordsJson: true },
  })
  const records: ConversationRecord[] = JSON.parse(message?.recordsJson ?? '[]')
  const record = records.find(
    row =>
      row.kind === 'TEST_RUN' &&
      row.id === scope.testRunId &&
      row.historicalRerun?.reviewHash === scope.reviewHash &&
      row.historicalRerun.scenarioRevisionId === scope.scenarioRevisionId,
  )
  if (
    !record?.historicalRerun ||
    !(await readChatRerunReview(scope.targetProjectId, scope.testRunId, record.historicalRerun, client))
  )
    throw new ServiceError(changed, 'CONFLICT', 409)
}

/** Start the exact rerun shown in this chat. Asking again returns the rerun that already started. */
export async function startChatRerun(
  scope: RerunReview & { targetProjectId: string; conversationId: string },
  client: PrismaClient = prisma,
) {
  await verifySavedChatRerun(scope, client)
  const { targetProjectId, testRunId, scenarioRevisionId, reviewHash } = scope
  return startReviewedRerun(
    { targetProjectId, testRunId, reviewHash, ...(scenarioRevisionId && { scenarioRevisionId }) },
    client,
  )
}

/** The reply to a typed permission. The review above it shows the live run. */
export function rerunStartedReply(testRunId: string, successorRunId?: string): Answer {
  return {
    content: 'The rerun has started. Follow it in the review above.',
    records: [
      { kind: 'TEST_RUN', id: testRunId, rerunRole: 'source', title: 'Open original run' },
      ...(successorRunId
        ? [{ kind: 'TEST_RUN' as const, id: successorRunId, rerunRole: 'successor' as const, title: 'Open rerun' }]
        : []),
    ],
  }
}
