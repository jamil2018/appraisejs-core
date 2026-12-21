import { createHash } from 'node:crypto'
import { WebSocket } from 'undici'

export type ResponseTurn = { key: string; turn: string; previousTurn?: string }
type Idle = {
  socket: WebSocket
  turn: string
  responseId: string
  timer: NodeJS.Timeout
  born: number
}
type Pool = { idle: Map<string, Idle>; active: Set<WebSocket>; generation: number; lifetime: AbortController }
const host = globalThis as typeof globalThis & { appraiseResponsesPool?: Pool }
const pool: Pool = (host.appraiseResponsesPool ??= {
  idle: new Map(),
  active: new Set(),
  generation: 0,
  lifetime: new AbortController(),
})
const limit = 8
const ttl = 30 * 60_000

function remove(key: string) {
  const entry = pool.idle.get(key)
  if (entry) {
    clearTimeout(entry.timer)
    pool.idle.delete(key)
  }
  return entry
}

// Pin HTTP, queued sends and WebSocket fallbacks to the same sign-in as the original request.
export function chatGptSessionSignal() {
  return pool.lifetime.signal
}

export function retireChatGptSessions() {
  pool.generation++
  const previous = pool.lifetime
  pool.lifetime = new AbortController()
  previous.abort()
  for (const key of pool.idle.keys()) remove(key)?.socket.close()
  for (const socket of pool.active) socket.close()
}

function handshake(socket: WebSocket, signal: AbortSignal) {
  return new Promise<boolean>(resolve => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(3500)])
    function end(event?: Event) {
      socket.removeEventListener('open', end)
      socket.removeEventListener('close', end)
      socket.removeEventListener('error', end)
      deadline.removeEventListener('abort', end)
      resolve(event?.type === 'open')
    }
    socket.addEventListener('open', end)
    socket.addEventListener('close', end)
    socket.addEventListener('error', end)
    deadline.addEventListener('abort', end)
    if (deadline.aborted) end()
  })
}

// Only a failed handshake can fall back to HTTP. After response.create, even
// a silent close is an uncertain dispatch and must reach normal recovery.
export async function openResponseTurn(
  scope: ResponseTurn,
  kind: 'chat' | 'journey',
  token: string,
  model: string,
  signal: AbortSignal,
  verify: () => Promise<boolean>,
) {
  signal.throwIfAborted()
  const generation = pool.generation
  const key = createHash('sha256')
    .update(JSON.stringify([kind, scope.key, model, token]))
    .digest('hex')
  const prior = remove(key)
  const reuse =
    prior && prior.turn === scope.previousTurn && prior.socket.readyState === 1 && Date.now() - prior.born < ttl
  if (!reuse) prior?.socket.close()
  const born = reuse ? prior.born : Date.now()
  let socket: WebSocket
  try {
    socket = reuse
      ? prior.socket
      : new WebSocket('wss://api.openai.com/v1/responses', {
          headers: { Authorization: 'Bearer ' + token },
        })
  } catch {
    return
  }
  pool.active.add(socket)
  function discard() {
    pool.active.delete(socket)
    socket.close()
  }
  try {
    const connected = reuse || (await handshake(socket, signal))
    signal.throwIfAborted()
    if (!(await verify()) || generation !== pool.generation) throw Error('ChatGPT account changed.')
    signal.throwIfAborted()
    if (!connected || socket.readyState !== 1) {
      discard()
      return
    }
  } catch (error) {
    discard()
    throw error
  }

  let sent = false
  let completed: string | undefined
  return {
    send(body: { input: unknown[] }) {
      if (sent || generation !== pool.generation || signal.aborted) {
        discard()
        throw Error('ChatGPT session is unavailable.')
      }
      sent = true
      // Adapt JSON events to the same bounded terminal parser as HTTP.
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder()
          let bytes = 0
          function detach() {
            socket.removeEventListener('message', receive)
            socket.removeEventListener('close', fail)
            socket.removeEventListener('error', fail)
            signal.removeEventListener('abort', fail)
          }
          function fail() {
            detach()
            discard()
            controller.error(Error('ChatGPT did not confirm the response.'))
          }
          function receive(event: { data: unknown }) {
            try {
              if (typeof event.data !== 'string') return fail()
              bytes += Buffer.byteLength(event.data)
              if (bytes > (kind === 'chat' ? 256 * 1024 : 8_000_000)) return fail()
              const frame = JSON.parse(event.data)
              if (frame.type === 'error' || (frame.stream_id && frame.stream_id !== 'main')) return fail()
              controller.enqueue(encoder.encode('data: ' + JSON.stringify(frame) + '\n\n'))
              if (['response.completed', 'response.failed', 'response.incomplete'].includes(frame.type)) {
                detach()
                if (frame.type === 'response.completed' && frame.response?.status === 'completed')
                  completed = frame.response.id
                controller.close()
              }
            } catch {
              fail()
            }
          }
          socket.addEventListener('message', receive)
          socket.addEventListener('error', fail)
          socket.addEventListener('close', fail)
          signal.addEventListener('abort', fail)
          try {
            socket.send(
              JSON.stringify({
                ...body,
                type: 'response.create',
                stream_id: 'main',
                model,
                store: false,
                ...(reuse && {
                  previous_response_id: prior.responseId,
                  input: kind === 'chat' ? body.input.slice(-1) : body.input,
                }),
              }),
            )
          } catch {
            fail()
          }
        },
        cancel() {
          if (!completed) discard()
        },
      })
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
    },
    finish(eligible: boolean) {
      if (!pool.active.delete(socket)) return
      if (!eligible || !completed || signal.aborted || generation !== pool.generation || socket.readyState !== 1) {
        socket.close()
        return
      }
      remove(key)?.socket.close()
      while (pool.idle.size >= limit) remove(pool.idle.keys().next().value!)?.socket.close()
      const timer = setTimeout(() => remove(key)?.socket.close(), Math.max(1, born + ttl - Date.now()))
      timer.unref()
      pool.idle.set(key, { socket, turn: scope.turn, responseId: completed, timer, born })
    },
  }
}
