'use server'

import { requireActiveProjectForMutation } from '@/lib/active-project'
import type { ChatReplyCatalog } from '@/lib/conversation/reply-selection'
import { readNativeChatReplyModels } from '@/services/conversation/native-chat-reply-provider'
import { isChatGptReviewMode } from '@/services/provider-connection/chatgpt-connection-service'

export async function readChatReplyCatalog(projectId: string): Promise<ChatReplyCatalog | undefined> {
  if ((await requireActiveProjectForMutation()).id !== projectId || isChatGptReviewMode()) return undefined
  const [claude, cursor] = await Promise.all([
    readNativeChatReplyModels('CLAUDE_CODE'),
    readNativeChatReplyModels('CURSOR'),
  ])
  return { CLAUDE_CODE: claude, CURSOR: cursor }
}
