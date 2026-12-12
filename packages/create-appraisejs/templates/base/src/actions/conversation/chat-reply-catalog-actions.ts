'use server'

import { requireActiveProjectForMutation } from '@/lib/active-project'
import type { ChatReplyCatalog } from '@/lib/conversation/reply-selection'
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
    const models = availableModels[provider] ?? []
    return {
      models,
      state: models.length
        ? 'available'
        : readiness[provider]?.state === 'sign_in'
          ? 'sign_in'
          : readiness[provider]?.state === 'unavailable'
            ? 'unsupported'
            : 'unavailable',
    }
  }
  return { CHATGPT: entry('CHATGPT'), CLAUDE_CODE: entry('CLAUDE_CODE'), CURSOR: entry('CURSOR'), refreshing }
}
