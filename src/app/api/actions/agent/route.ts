import prisma from '@/config/db-config'
import { requireActiveProject } from '@/lib/active-project'
import { streamLocalEvents } from '@/lib/local-event-stream'
import { actionChatRequestSchema, type ActionChatEvent } from '@/lib/step-definition/action-chat'
import { ServiceError } from '@/services/shared/errors'
import { replyInActionChat } from '@/services/step-definition/action-agent'
import { bindActionAgent } from '@/services/step-definition/action-agent-provider'

export const dynamic = 'force-dynamic'

const MAX_REQUEST_BYTES = 1024 * 1024
const running = new Map<string, AbortController>()

/** One reply in the chat that makes an action. Leaving the page ends it. */
export async function POST(request: Request) {
  return streamLocalEvents(request, MAX_REQUEST_BYTES, async (input, emit: (event: ActionChatEvent) => void, left) => {
    const stop = new AbortController()
    let replyId: string | undefined
    try {
      const chat = actionChatRequestSchema.parse(input)
      await requireActiveProject(chat.projectId)
      replyId = chat.replyId
      running.set(replyId, stop)
      const signal = AbortSignal.any([left, stop.signal])
      await replyInActionChat(prisma, { request: chat, ask: bindActionAgent(chat.selection), signal, emit })
    } catch (error) {
      const text = error instanceof ServiceError ? error.message : 'Your message couldn’t be sent. Try again.'
      emit({ kind: 'entry', entry: { who: 'agent', text } })
      emit({ kind: 'done' })
    } finally {
      if (replyId) running.delete(replyId)
    }
  })
}

/** Stops a reply. Its own request then tells the page what was kept, so nothing the agent saved is missed. */
export async function DELETE(request: Request) {
  running.get(new URL(request.url).searchParams.get('reply') ?? '')?.abort()
  return new Response(null, { status: 204 })
}
