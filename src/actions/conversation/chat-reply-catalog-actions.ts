'use server'

import { requireActiveProjectForMutation } from '@/lib/active-project'
import { chatReplySelectionSchema, type ChatReplyCatalog } from '@/lib/conversation/reply-selection'
import { readCurrentManagedJourneyProviderChoices } from '@/services/coordinator/app-managed-journey-provider-cache'
import { isChatGptReviewMode } from '@/services/provider-connection/chatgpt-connection-service'

export async function readChatReplyCatalog(
  projectId: string,
): Promise<(ChatReplyCatalog & { refreshing: boolean }) | undefined> {
  if ((await requireActiveProjectForMutation()).id !== projectId || isChatGptReviewMode()) return undefined
  const { availableModels, readiness, refreshing } = await readCurrentManagedJourneyProviderChoices({
    targetProjectId: projectId,
  })
  function entry(provider: keyof ChatReplyCatalog): ChatReplyCatalog[keyof ChatReplyCatalog] {
    const status = readiness[provider]?.state
    if (status === 'install' || status === 'sign_in') return { models: [], state: status }
    if (status === 'unavailable') return { models: [], state: 'unsupported' }
    // An observed empty catalog rules out a saved ID. No observation leaves it unknown.
    const models = availableModels[provider]
    return models === undefined ? { models: [], state: 'unavailable' } : { models, state: 'available' }
  }
  return { CHATGPT: entry('CHATGPT'), CLAUDE_CODE: entry('CLAUDE_CODE'), CURSOR: entry('CURSOR'), refreshing }
}

export async function prepareChatReplySelection(projectId: string, input: unknown) {
  if (isChatGptReviewMode()) return
  const selection = chatReplySelectionSchema.safeParse(input)
  if (!selection.success || selection.data.provider !== 'CURSOR') return
  if ((await requireActiveProjectForMutation()).id !== projectId) return
  const { chatReadiness } = await import('@/services/conversation/chat-readiness')
  chatReadiness.select(projectId, selection.data)
}
