import type { PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { answerHistoricalRerun } from './historical-rerun-request'
import { answerRunStatus } from './run-status-request'

export async function answerSuiteRunRequest(
  targetProjectId: string,
  conversationId: string | undefined,
  environmentName: string,
  status: boolean,
  client: PrismaClient = prisma,
): Promise<{ content: string; records: ConversationRecord[] }> {
  const missing = { content: 'Save the suite in this conversation before referring to it here.', records: [] }
  if (!conversationId) return missing
  const receipt = await client.projectConversationMessage.findFirst({
    where: {
      conversationId,
      conversation: { targetProjectId },
      role: 'APPRAISE',
      id: { startsWith: 'suite-created:' },
    },
    orderBy: { ordinal: 'desc' },
    select: { recordsJson: true },
  })
  const records: ConversationRecord[] = JSON.parse(receipt?.recordsJson ?? '[]')
  const suiteRef = records.find(record => record.kind === 'TEST_SUITE' && !record.destination)
  if (!suiteRef) return missing
  const suite = await client.testSuite.findFirst({
    where: { id: suiteRef.id, targetProjectId, archivedAt: null },
    select: { id: true, name: true, testCases: { where: { targetProjectId, archivedAt: null }, select: { id: true } } },
  })
  if (!suite) return { content: 'The saved suite is no longer available in this project.', records: [] }
  const environments = (
    await client.environment.findMany({
      where: { targetProjectId, archivedAt: null },
      select: { id: true, name: true },
    })
  ).filter(environment => environment.name.toLowerCase() === environmentName.toLowerCase())
  if (environments.length !== 1)
    return { content: 'Give the exact name of one available environment in this project.', records: [] }
  const environment = environments[0]
  const run = await client.testRun.findFirst({
    where: { targetProjectId, environmentId: environment.id, testCases: { some: { testSuiteId: suite.id } } },
    orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
    select: { id: true, testCases: { select: { testCaseId: true, testSuiteId: true } } },
  })
  if (status)
    return run
      ? answerRunStatus(targetProjectId, '', { kind: 'TEST_RUN', id: run.id }, client)
      : { content: 'There is no saved run for this suite on that environment.', records: [] }

  const selection = `“${suite.name}” on “${environment.name}”`
  const editSuite: ConversationRecord = { kind: 'TEST_SUITE', id: suite.id, title: 'Open suite to add scenarios' }
  if (suite.testCases.length === 0)
    return {
      content: `${selection} has no saved scenarios to run. Add scenarios to the suite, then return here to review the same suite and environment.`,
      records: [editSuite],
    }

  const caseIds = new Set(suite.testCases.map(testCase => testCase.id))
  if (
    run &&
    run.testCases.length === caseIds.size &&
    run.testCases.every(testCase => testCase.testSuiteId === suite.id && caseIds.delete(testCase.testCaseId))
  ) {
    const review = await answerHistoricalRerun(targetProjectId, '', { kind: 'TEST_RUN', id: run.id }, client)
    if (review.records.some(record => record.historicalRerun))
      return {
        content: `${selection}. ${review.content}`,
        records: review.records,
      }
  }
  return {
    content: `${selection} has saved scenarios but no matching approved run available for review here. Open Journeys to prepare and approve the checks for this environment before execution.`,
    records: [
      { ...editSuite, title: 'Open suite' },
      { kind: 'QUALITY_JOURNEY', id: targetProjectId, destination: 'list', title: 'Open Journeys' },
    ],
  }
}
