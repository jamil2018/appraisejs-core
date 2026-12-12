import type { PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { getProjectConversation } from './conversation-service'
import {
  journeyConversationWhere,
  readJourneyAgentMessagesForPage,
  type JourneyConversationScope,
} from './journey-conversation-thread-storage'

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
  if (!thread) return null
  const page = await getProjectConversation({ ...scope, conversationId: thread.id, beforeOrdinal }, client)
  const stageMessages = await readJourneyAgentMessagesForPage(
    scope,
    thread.id,
    page.messages.map(message => message.id),
    client,
  )
  return { ...page, stageMessages }
}
