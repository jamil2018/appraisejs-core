import { setTimeout as delay } from 'node:timers/promises'

import { requireActiveProject } from '@/lib/active-project'
import {
  getQualityJourneyStatusSnapshot,
  type QualityJourneyStatusSnapshot,
} from '@/services/coordinator/quality-journey-query-service'
import { ServiceError } from '@/services/shared/errors'

const scopedId = /^[A-Za-z0-9._:-]{1,200}$/
const interval = 2_000
const lifetime = 30_000

function progressStream(
  first: QualityJourneyStatusSnapshot,
  read: () => Promise<QualityJourneyStatusSnapshot>,
  requestSignal: AbortSignal,
) {
  const encoder = new TextEncoder()
  const cancellation = new AbortController()
  const signal = AbortSignal.any([requestSignal, cancellation.signal])
  const deadline = Date.now() + lifetime
  let current = first

  function send(controller: ReadableStreamDefaultController<Uint8Array>) {
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(current)}\n\n`))
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (signal.aborted) controller.close()
      else send(controller)
    },
    async pull(controller) {
      if (!signal.aborted && !current.closed && current.lifecycle.status === 'ACTIVE' && Date.now() < deadline) {
        try {
          await delay(interval, undefined, { signal })
          current = await read()
          if (!signal.aborted) {
            send(controller)
            return
          }
        } catch {
          // The client will reconnect and can fall back to its existing status checks.
        }
      }
      if (!cancellation.signal.aborted) controller.close()
    },
    cancel() {
      cancellation.abort()
    },
  })
}

export async function GET(request: Request, { params }: { params: Promise<{ journeyId: string }> }) {
  const { journeyId } = await params
  const projectId = new URL(request.url).searchParams.get('project')
  if (!projectId || !scopedId.test(projectId) || !scopedId.test(journeyId)) return new Response(null, { status: 400 })

  try {
    const project = await requireActiveProject(projectId)
    if (project.id !== projectId) return new Response(null, { status: 404 })

    const read = () => getQualityJourneyStatusSnapshot({ journeyId, targetProjectId: project.id })
    const stream = progressStream(await read(), read, request.signal)
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'private, no-store, no-transform',
        'X-Accel-Buffering': 'no',
      },
    })
  } catch (error) {
    if (error instanceof ServiceError) return new Response(null, { status: error.statusCode ?? 400 })
    throw error
  }
}
