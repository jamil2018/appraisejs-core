import { createHash, randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { qualityJourneyRequirementSummary } from '@/lib/quality-journey/presentation'
import { journeyConversationPrefix } from '@/lib/conversation/journey-thread'
import { ServiceError } from '@/services/shared/errors'

export type JourneyConversationScope = { journeyId: string; targetProjectId: string }
const agentMessagePrefix = 'journey-agent:'

export function journeyConversationKey({ journeyId, targetProjectId }: JourneyConversationScope) {
  return { targetProjectId, initialIdempotencyKey: `${journeyConversationPrefix}${journeyId}` }
}

export async function readRecentJourneyAgentMessages(
  scope: JourneyConversationScope,
  client: Prisma.TransactionClient,
) {
  const thread = await client.projectConversation.findUnique({
    where: { targetProjectId_initialIdempotencyKey: journeyConversationKey(scope) },
    select: {
      messages: {
        where: { role: 'APPRAISE', id: { startsWith: agentMessagePrefix } },
        orderBy: { ordinal: 'desc' },
        take: 24,
        select: { id: true, ordinal: true, content: true },
      },
    },
  })
  return thread?.messages.reverse() ?? []
}

/** Saves only the commentary already admitted by the managed provider stream. */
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
  const id = agentMessagePrefix + hash
  const existing = await client.projectConversationMessage.findUnique({ where: { id }, select: { id: true } })
  if (existing) return
  await client.$transaction(async tx => {
    const { nextOrdinal } = await tx.projectConversation.update({
      where: { id: conversationId, targetProjectId: scope.targetProjectId },
      data: { nextOrdinal: { increment: 1 } },
      select: { nextOrdinal: true },
    })
    await tx.projectConversationMessage.create({
      data: { id, conversationId, ordinal: nextOrdinal - 1, role: 'APPRAISE', content, turnId: attempt.id },
    })
  })
}

/** Import the saved brief once without interpreting it as a workspace command. */
export async function openJourneyConversation(scope: JourneyConversationScope, client: PrismaClient = prisma) {
  const identity = journeyConversationKey(scope)
  const where = { targetProjectId_initialIdempotencyKey: identity }
  const existing = await client.projectConversation.findUnique({ where, select: { id: true } })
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
  const title = content.replace(/\s+/g, ' ').trim().slice(0, 100)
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
