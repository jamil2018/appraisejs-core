'use server'

import { requireActiveProjectForMutation } from '@/lib/active-project'
import { qualityJourneyIdentifierSchema } from '@/lib/quality-journey/contracts'
import { openJourneyConversation } from '@/services/conversation/journey-conversation-service'
import { ServiceError } from '@/services/shared/errors'

export async function openJourneyConversationAction(projectId: string, journeyId: string) {
  const id = qualityJourneyIdentifierSchema.safeParse(journeyId)
  if (!qualityJourneyIdentifierSchema.safeParse(projectId).success)
    return { success: false as const, error: 'The project link is invalid.' }
  if (!id.success) return { success: false as const, error: 'The Journey link is invalid.' }
  try {
    const project = await requireActiveProjectForMutation(projectId)
    const conversationId = await openJourneyConversation({ journeyId: id.data, targetProjectId: project.id })
    return { success: true as const, conversationId }
  } catch (error) {
    return {
      success: false as const,
      error: error instanceof ServiceError ? error.message : 'The Journey conversation could not be opened. Try again.',
    }
  }
}
