import { submitConversationMessage } from '@/actions/conversation/conversation-actions'
import { streamLocalEvents } from '@/lib/local-event-stream'
import { chatReplyCancellation, chatReplyProgress } from '@/services/conversation/chat-reply-progress'

export async function POST(request: Request) {
  return streamLocalEvents(request, 64 * 1024, async (input, emit: (event: unknown) => void, signal) => {
    try {
      const result = await chatReplyCancellation.run(signal, () =>
        chatReplyProgress.run(emit, () => submitConversationMessage(input)),
      )
      emit({ kind: 'result', result })
    } catch {
      emit({ kind: 'unconfirmed' })
    }
  })
}
