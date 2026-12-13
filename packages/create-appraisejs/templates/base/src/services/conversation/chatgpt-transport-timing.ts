import { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe } from 'node:diagnostics_channel'
import { performance } from 'node:perf_hooks'

import { captureChatTiming } from './chat-reply-progress'

type Mark = NonNullable<ReturnType<typeof captureChatTiming>>
type Traced = { mark: Mark; started: number }
type Diagnostic = { request?: object; socket?: object }

const expectedOrigin = 'https://api.openai.com'
const expectedPath = '/v1/responses'
const runtime = globalThis as typeof globalThis & {
  appraiseChatGptTransportTiming?: {
    active: AsyncLocalStorage<Traced>
    requests: WeakMap<object, Traced>
    connected: WeakMap<object, number>
  }
}

function timingState() {
  if (runtime.appraiseChatGptTransportTiming) return runtime.appraiseChatGptTransportTiming
  const active = new AsyncLocalStorage<Traced>()
  const requests = new WeakMap<object, Traced>()
  const connected = new WeakMap<object, number>()
  const state = { active, requests, connected }
  runtime.appraiseChatGptTransportTiming = state

  subscribe('undici:request:create', (diagnostic: unknown) => {
    const event = diagnostic as Diagnostic
    const trace = active.getStore()
    if (!trace || !event?.request || typeof event.request !== 'object') return
    const request = event.request as { origin?: unknown; path?: unknown }
    if (String(request.origin) !== expectedOrigin || request.path !== expectedPath) return
    requests.set(event.request, trace)
  })
  subscribe('undici:client:connected', (diagnostic: unknown) => {
    const socket = (diagnostic as Diagnostic)?.socket
    if (socket && typeof socket === 'object') connected.set(socket, performance.now())
  })
  subscribe('undici:client:sendHeaders', (diagnostic: unknown) => {
    const event = diagnostic as Diagnostic
    if (!event?.request || typeof event.request !== 'object') return
    const trace = requests.get(event.request)
    if (!trace) return
    requests.delete(event.request)
    trace.mark('transportHeadersSent')
    const socket = event.socket
    const connectedAt = socket && typeof socket === 'object' ? connected.get(socket) : undefined
    if (connectedAt !== undefined) {
      if (connectedAt >= trace.started) trace.mark('transportSocketConnected', connectedAt)
      else trace.mark('transportSocketReused')
    }
    // A socket that existed before this observer was installed stays unknown.
  })
  return state
}

/** Diagnostic events are optional. Fetch still supplies the headers fallback. */
export function withChatGptTransportTiming<T>(send: () => Promise<T>): Promise<T> {
  const mark = captureChatTiming()
  if (!mark) return send()
  return timingState().active.run({ mark, started: performance.now() }, send)
}
