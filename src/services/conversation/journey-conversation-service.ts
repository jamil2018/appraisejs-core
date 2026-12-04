import type { PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { getProjectConversation } from './conversation-service'
import { journeyConversationWhere, type JourneyConversationScope } from './journey-conversation-thread-storage'

export { openJourneyConversation } from './journey-conversation-thread-storage'

export async function readJourneyConversation(
  scope: JourneyConversationScope,
  beforeOrdinal?: number,
  client: PrismaClient = prisma,
) {
  const thread = await client.projectConversation.findFirst({
    where: journeyConversationWhere(scope),
    select: { id: true },
  })
  return thread ? getProjectConversation({ ...scope, conversationId: thread.id, beforeOrdinal }, client) : null
}
