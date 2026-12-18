'use server'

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

export async function beginChatGptConnection(selection?: string) {
  if (isChatGptReviewMode()) return { state: 'review-mode' as const }
  if (!isChatGptConnectionSupported()) return { state: 'unavailable' as const }
  if (selection !== undefined && selection !== 'new' && !/^[0-9a-f]{64}$/.test(selection)) {
    return { state: 'failed' as const }
  }
  return chatGptConnection.start(selection)
}

export async function cancelChatGptConnection(attemptId: string) {
  if (isChatGptReviewMode()) return { state: 'review-mode' as const }
  if (typeof attemptId !== 'string') return { state: 'failed' as const }
  return chatGptConnection.cancel(attemptId)
}

export async function disconnectChatGptConnection() {
  if (isChatGptReviewMode()) return { state: 'review-mode' as const }
  if (!isChatGptConnectionSupported()) return { state: 'unavailable' as const }
  return chatGptConnection.disconnect()
}
