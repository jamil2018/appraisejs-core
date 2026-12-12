import { submitConversationMessage } from '@/actions/conversation/conversation-actions'
import { readCoordinatorJson } from '@/lib/coordinator-api/request-guard'
import { evaluateLocalRequestBoundary } from '@/lib/local-request-boundary'
import { chatReplyCancellation, chatReplyProgress } from '@/services/conversation/chat-reply-progress'

export async function POST(request: Request) {
  const url = new URL(request.url)
  const origin = request.headers.get('origin')
  const boundary = evaluateLocalRequestBoundary({
    method: 'POST',
    host: request.headers.get('host') ?? url.host,
    origin,
    forwardedFor: request.headers.get('x-forwarded-for'),
  })
  if (!origin || !boundary.allowed) return new Response(null, { status: 403 })
  if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
    return new Response(null, { status: 415 })
  }

  let input: unknown
  try {
    input = await readCoordinatorJson(request, 64 * 1024)
  } catch {
    return new Response(null, { status: 400 })
  }

  const encoder = new TextEncoder()
  const disconnected = new AbortController()
  const replySignal = AbortSignal.any([request.signal, disconnected.signal])
  let closed = false
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: unknown) => {
        if (!closed) controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'))
      }
      try {
        const result = await chatReplyCancellation.run(replySignal, () =>
          chatReplyProgress.run(emit, () => submitConversationMessage(input)),
        )
        emit({ kind: 'result', result })
      } catch {
        emit({ kind: 'unconfirmed' })
      } finally {
        if (!closed) controller.close()
      }
    },
    cancel() {
      closed = true
      disconnected.abort()
    },
  })

  return new Response(body, {
    headers: { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' },
  })
}
