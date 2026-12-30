import { workspaceTitle } from '@/lib/conversation/workspace-title'
import { createHash, randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { qualityJourneyRequirementSummary } from '@/lib/quality-journey/presentation'
import { agentStageForRole, type JourneyAgentMessage } from '@/lib/quality-journey/agent-stages'
import { journeyConversationPrefix } from '@/lib/conversation/journey-thread'
import { ServiceError } from '@/services/shared/errors'

export type JourneyConversationScope = { journeyId: string; targetProjectId: string }
const agentMessagePrefix = 'journey-agent:'
const notePrefix = 'journey-note:'
/** Messages Appraise adds on its own while a Journey works. They answer no question. */
export const journeyCommentaryPrefixes = [agentMessagePrefix, notePrefix]

function journeyConversationKey({ journeyId, targetProjectId }: JourneyConversationScope) {
  return { targetProjectId, initialIdempotencyKey: `${journeyConversationPrefix}${journeyId}` }
}

/** Legacy Journeys import a brief into their own thread. Chat-started Journeys keep the original thread. */
export function journeyConversationWhere(scope: JourneyConversationScope) {
  return {
    targetProjectId: scope.targetProjectId,
    OR: [
      { initialIdempotencyKey: journeyConversationKey(scope).initialIdempotencyKey },
      { journeyDraft: { targetProjectId: scope.targetProjectId, confirmedJourneyId: scope.journeyId } },
    ],
  }
}

type StoredAgentMessage = Omit<JourneyAgentMessage, 'stage' | 'attemptId'> & { turnId: string }

async function stageAgentMessages(
  scope: JourneyConversationScope,
  messages: StoredAgentMessage[],
  client: Prisma.TransactionClient,
): Promise<JourneyAgentMessage[]> {
  if (!messages.length) return []
  const attempts = await client.qualityJourneyWorkAttempt.findMany({
    where: {
      id: { in: [...new Set(messages.map(message => message.turnId))] },
      managedWorkerPoolDispatch: true,
      workItem: { journeyId: scope.journeyId, targetProjectId: scope.targetProjectId },
    },
    select: { id: true, workItem: { select: { role: true } } },
  })
  const stages = new Map(attempts.map(attempt => [attempt.id, agentStageForRole(attempt.workItem.role)]))
  return messages.map(({ turnId, ...message }) => {
    const stage = stages.get(turnId)
    return stage ? { ...message, stage, attemptId: turnId } : message
  })
}

export async function readJourneyAgentMessagesForPage(
  scope: JourneyConversationScope,
  conversationId: string,
  messageIds: string[],
  client: Prisma.TransactionClient,
) {
  const agentIds = messageIds.filter(id => id.startsWith(agentMessagePrefix))
  if (!agentIds.length) return []
  const messages = await client.projectConversationMessage.findMany({
    where: {
      id: { in: agentIds },
      role: 'APPRAISE',
      conversationId,
      conversation: journeyConversationWhere(scope),
    },
    orderBy: { ordinal: 'asc' },
    select: { id: true, ordinal: true, content: true, turnId: true },
  })
  return (await stageAgentMessages(scope, messages, client)).filter(message => message.stage)
}

export async function readRecentJourneyAgentMessages(
  scope: JourneyConversationScope,
  client: Prisma.TransactionClient,
) {
  const thread = await client.projectConversation.findFirst({
    where: journeyConversationWhere(scope),
    select: {
      messages: {
        where: { role: 'APPRAISE', id: { startsWith: agentMessagePrefix } },
        orderBy: { ordinal: 'desc' },
        take: 60,
        select: { id: true, ordinal: true, content: true, turnId: true },
      },
    },
  })
  return stageAgentMessages(scope, thread?.messages.reverse() ?? [], client)
}

/** Saves an update admitted from the provider stream, or Appraise's own opening and outcome for the attempt. */
export async function appendJourneyAgentMessage(
  scope: JourneyConversationScope & { attemptId: string },
  content: string,
  client: PrismaClient,
) {
  const attempt = await client.qualityJourneyWorkAttempt.findFirst({
    where: {
      id: scope.attemptId,
      managedWorkerPoolDispatch: true,
      workItem: { journeyId: scope.journeyId, targetProjectId: scope.targetProjectId },
    },
    select: { id: true },
  })
  if (!attempt) return
  const conversationId = await openJourneyConversation(scope, client)
  const hash = createHash('sha256')
    .update(JSON.stringify([attempt.id, content]))
    .digest('hex')
  await appendMessage(scope, conversationId, { id: agentMessagePrefix + hash, content, turnId: attempt.id }, client)
}

/** Tells the person what Appraise did for them under this Journey's autonomy setting. The key records it once. */
export async function appendJourneyNote(
  scope: JourneyConversationScope,
  { key, content }: { key: string; content: string },
  client: PrismaClient = prisma,
) {
  const conversationId = await openJourneyConversation(scope, client)
  await appendMessage(scope, conversationId, { id: notePrefix + key, content, turnId: randomUUID() }, client)
}

async function appendMessage(
  { targetProjectId }: JourneyConversationScope,
  conversationId: string,
  message: { id: string; content: string; turnId: string },
  client: PrismaClient,
) {
  const existing = await client.projectConversationMessage.findUnique({
    where: { id: message.id },
    select: { id: true },
  })
  if (existing) return
  await client.$transaction(async tx => {
    const { nextOrdinal } = await tx.projectConversation.update({
      where: { id: conversationId, targetProjectId },
      data: { nextOrdinal: { increment: 1 } },
      select: { nextOrdinal: true },
    })
    await tx.projectConversationMessage.create({
      data: { ...message, conversationId, ordinal: nextOrdinal - 1, role: 'APPRAISE' },
    })
  })
}

/** Import the saved brief once without interpreting it as a workspace command. */
export async function openJourneyConversation(scope: JourneyConversationScope, client: PrismaClient = prisma) {
  const identity = journeyConversationKey(scope)
  const where = { targetProjectId_initialIdempotencyKey: identity }
  const existing = await client.projectConversation.findFirst({
    where: journeyConversationWhere(scope),
    select: { id: true },
  })
  if (existing) return existing.id
  const journey = await client.qualityJourney.findFirst({
    where: { id: scope.journeyId, targetProjectId: scope.targetProjectId },
    select: {
      revisions: { orderBy: { revision: 'asc' }, take: 1, select: { contentJson: true, createdAt: true } },
    },
  })
  const revision = journey?.revisions[0]
  if (!revision) throw new ServiceError('The original brief could not be found.', 'NOT_FOUND', 404)
  const content = qualityJourneyRequirementSummary(revision.contentJson)
  const title = workspaceTitle(content, 'Quality Journey')
  try {
    const thread = await client.projectConversation.upsert({
      where,
      update: {},
      create: {
        ...identity,
        title,
        nextOrdinal: 2,
        messages: {
          create: {
            role: 'USER',
            ordinal: 1,
            content,
            contextJson: JSON.stringify({ kind: 'QUALITY_JOURNEY', id: scope.journeyId, title }),
            turnId: randomUUID(),
            createdAt: revision.createdAt,
          },
        },
      },
      select: { id: true },
    })
    return thread.id
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'P2002')) throw error
    const concurrent = await client.projectConversation.findUnique({ where, select: { id: true } })
    if (!concurrent) throw error
    return concurrent.id
  }
}
