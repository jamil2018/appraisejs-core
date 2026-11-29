import { randomUUID } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { qualityJourneyRequirementSummary } from '@/lib/quality-journey/presentation'
import { getProjectConversation, journeyConversationPrefix } from './conversation-service'
import { ServiceError } from '@/services/shared/errors'

type JourneyConversationScope = { journeyId: string; targetProjectId: string }

function journeyConversationKey({ journeyId, targetProjectId }: JourneyConversationScope) {
  return { targetProjectId, initialIdempotencyKey: `${journeyConversationPrefix}${journeyId}` }
}

export async function readJourneyConversation(
  scope: JourneyConversationScope,
  beforeOrdinal?: number,
  client: PrismaClient = prisma,
) {
  const thread = await client.projectConversation.findUnique({
    where: { targetProjectId_initialIdempotencyKey: journeyConversationKey(scope) },
    select: { id: true },
  })
  return thread ? getProjectConversation({ ...scope, conversationId: thread.id, beforeOrdinal }, client) : null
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
