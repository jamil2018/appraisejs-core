'use server'

import { z } from 'zod'
import { invalidateManagedJourneyProviderChoices } from '@/services/coordinator/app-managed-journey-provider-cache'
import {
  chatGptConnection,
  isChatGptConnectionSupported,
  isChatGptReviewMode,
} from '@/services/provider-connection/chatgpt-connection-service'

export async function readChatGptConnection() {
  if (isChatGptReviewMode()) return { state: 'review-mode' as const }
  if (!isChatGptConnectionSupported()) return { state: 'unavailable' as const }
  return chatGptConnection.status()
}

export async function readChatGptProfiles() {
  if (!isChatGptConnectionSupported()) return []
  return chatGptConnection.profiles()
}

const backgroundChoices = z.object({ titles: z.boolean(), journeys: z.boolean() }).strict()

export async function updateChatGptBackground(input: unknown) {
  if (!isChatGptConnectionSupported()) return readChatGptConnection()
  const result = backgroundChoices
    .extend({ grantId: z.string().regex(/^[a-f0-9]{64}$/), revision: z.uuid() })
    .safeParse(input)
  if (!result.success) return readChatGptConnection()
  const { grantId, revision, ...choices } = result.data
  return chatGptConnection.updateBackground(grantId, revision, choices)
}

export async function beginChatGptConnection(selection?: string, choices?: unknown) {
  if (isChatGptReviewMode()) return { state: 'review-mode' as const }
  if (!isChatGptConnectionSupported()) return { state: 'unavailable' as const }
  if (selection !== undefined && selection !== 'new' && !/^[0-9a-f]{64}$/.test(selection)) {
    return { state: 'failed' as const }
  }
  return chatGptConnection.start(selection, backgroundChoices.safeParse(choices).data)
}

export async function cancelChatGptConnection(attemptId: string) {
  if (isChatGptReviewMode()) return { state: 'review-mode' as const }
  if (typeof attemptId !== 'string') return { state: 'failed' as const }
  return chatGptConnection.cancel(attemptId)
}

export async function disconnectChatGptConnection(grantId: string) {
  if (isChatGptReviewMode()) return { state: 'review-mode' as const }
  if (!isChatGptConnectionSupported()) return { state: 'unavailable' as const }
  if (typeof grantId !== 'string' || !/^[a-f0-9]{64}$/.test(grantId)) return chatGptConnection.status()
  const result = await chatGptConnection.disconnect(grantId)
  invalidateManagedJourneyProviderChoices('CHATGPT')
  return result
}
