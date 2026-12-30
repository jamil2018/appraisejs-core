import { readCoordinatorJson } from '@/lib/coordinator-api/request-guard'
import { refusePageRequest } from '@/lib/local-page-request'

/** Answers a request from AppraiseJS's own pages with one JSON event a line, until `run` ends or the page leaves. */
export async function streamLocalEvents<Event>(
  request: Request,
  maxBytes: number,
  run: (input: unknown, emit: (event: Event) => void, signal: AbortSignal) => Promise<void>,
) {
  const refused = refusePageRequest(request)
  if (refused) return new Response(null, { status: refused })

  let input: unknown
  try {
    input = await readCoordinatorJson(request, maxBytes)
  } catch {
    return new Response(null, { status: 400 })
  }

  const encoder = new TextEncoder()
  const disconnected = new AbortController()
  const signal = AbortSignal.any([request.signal, disconnected.signal])
  let closed = false
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: Event) => {
        if (!closed) controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'))
      }
      try {
        await run(input, emit, signal)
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
