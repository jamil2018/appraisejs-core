'use server'

import { unstable_rethrow } from 'next/navigation'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { chatReplySelectionSchema, type ChatReplyCatalog } from '@/lib/conversation/reply-selection'
import { readCurrentManagedJourneyProviderChoices } from '@/services/coordinator/app-managed-journey-provider-cache'
import { isChatGptReviewMode } from '@/services/provider-connection/chatgpt-connection-service'

export async function readChatReplyCatalog(
  projectId: string,
): Promise<(ChatReplyCatalog & { refreshing: boolean }) | undefined> {
  try {
    if ((await requireActiveProjectForMutation()).id !== projectId || isChatGptReviewMode()) return undefined
    const { availableModels, readiness, refreshing } = await readCurrentManagedJourneyProviderChoices({
      targetProjectId: projectId,
    })
    function entry(provider: keyof ChatReplyCatalog): ChatReplyCatalog[keyof ChatReplyCatalog] {
      const status = readiness[provider]?.state
      if (status === 'install' || status === 'sign_in') return { models: [], state: status }
      const models = availableModels[provider] ?? []
      return {
        models,
        state: models.length ? 'available' : status === 'unavailable' ? 'unsupported' : 'unavailable',
      }
    }
    return { CHATGPT: entry('CHATGPT'), CLAUDE_CODE: entry('CLAUDE_CODE'), CURSOR: entry('CURSOR'), refreshing }
  } catch (error) {
    unstable_rethrow(error)
    return undefined
  }
}

export async function prepareChatReplySelection(projectId: string, input: unknown) {
  try {
    if (isChatGptReviewMode()) return
    const selection = chatReplySelectionSchema.safeParse(input)
    if (!selection.success || selection.data.provider !== 'CURSOR') return
    if ((await requireActiveProjectForMutation()).id !== projectId) return
    const { chatReadiness } = await import('@/services/conversation/chat-readiness')
    chatReadiness.select(projectId, selection.data)
  } catch (error) {
    unstable_rethrow(error)
  }
}
