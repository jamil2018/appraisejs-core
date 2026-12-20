import { createHash } from 'node:crypto'
import { WebSocket } from 'undici'

// Deliberately exclude socket URLs, headers, prompts, model output and IDs.
function trace(stage: string, kind: 'chat' | 'journey') {
  if (process.env.APPRAISE_CHAT_TIMINGS === '1') console.info('[chatgpt socket]', { kind, stage })
}

const rejectionCodes = {
  invalid_request_error: 'rejected',
  model_not_found: 'rejected',
  unsupported_parameter: 'rejected',
  invalid_parameter: 'rejected',
  insufficient_quota: 'restricted',
  rate_limit_exceeded: 'rate_limit',
} as const
export class ChatGptConfirmedRejection extends Error {
  constructor(readonly status: (typeof rejectionCodes)[keyof typeof rejectionCodes]) {
    super('ChatGPT explicitly rejected the request.')
  }
}
function confirmedRejection(frame: Record<string, unknown>, kind: 'chat' | 'journey', firstFrame: boolean) {
  if (frame.type !== 'error' || !frame.error || typeof frame.error !== 'object') return
  const error = frame.error as Record<string, unknown>
  const code = error.code ?? error.type
  const param = error.param
  const safeParam =
    param === 'model' ||
    param === 'tools' ||
    param === 'input' ||
    param === 'stream' ||
    param === 'stream_id' ||
    param === 'parallel_tool_calls'
      ? param
      : undefined
  const status = error.status ?? frame.status
  if (process.env.APPRAISE_CHAT_TIMINGS === '1') {
    console.info('[chatgpt socket]', {
      kind,
      stage: 'provider_error_metadata',
      ...(typeof code === 'string' && Object.hasOwn(rejectionCodes, code) ? { code } : {}),
      ...(typeof status === 'number' && Number.isInteger(status) && status >= 400 && status < 500 ? { status } : {}),
      ...(safeParam ? { param: safeParam } : {}),
    })
  }
  if (kind !== 'chat' || !firstFrame || typeof code !== 'string' || !Object.hasOwn(rejectionCodes, code)) return
  for (const value of [error.status, frame.status]) {
    if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value) || value < 400 || value >= 500))
      return
  }
  return new ChatGptConfirmedRejection(rejectionCodes[code as keyof typeof rejectionCodes])
}

export type ResponseTurn = { key: string; turn: string; previousTurn?: string }
type Idle = {
  socket: WebSocket
  turn: string
  responseId: string
  timer: NodeJS.Timeout
  born: number
}
type Pool = { idle: Map<string, Idle>; active: Set<WebSocket>; generation: number }
const host = globalThis as typeof globalThis & { appraiseResponsesPool?: Pool }
const pool: Pool = (host.appraiseResponsesPool ??= { idle: new Map(), active: new Set(), generation: 0 })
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

export function retireChatGptSessions() {
  pool.generation++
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
    trace('construction_failed', kind)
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
      trace('handshake_unavailable', kind)
      discard()
      return
    }
    trace(reuse ? 'reused' : 'connected', kind)
  } catch (error) {
    trace('prewrite_failed', kind)
    discard()
    throw error
  }

  let sent = false
  let completed: string | undefined
  let firstFrame = false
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
            socket.removeEventListener('close', onClose)
            socket.removeEventListener('error', onError)
            signal.removeEventListener('abort', onAbort)
          }
          function fail(stage: string, reason?: Error) {
            trace(stage, kind)
            detach()
            discard()
            controller.error(reason ?? Error('ChatGPT did not confirm the response.'))
          }
          const onClose = () => fail('socket_closed')
          const onError = () => fail('socket_error')
          const onAbort = () => fail('aborted')
          function receive(event: { data: unknown }) {
            try {
              if (typeof event.data !== 'string') return fail('nontext_frame')
              bytes += Buffer.byteLength(event.data)
              if (bytes > (kind === 'chat' ? 256 * 1024 : 8_000_000)) return fail('limit_exceeded')
              const frame = JSON.parse(event.data)
              if (frame.stream_id !== undefined && frame.stream_id !== 'main') return fail('unexpected_stream')
              const wasFirstFrame = !firstFrame
              if (!firstFrame) {
                firstFrame = true
                trace('first_frame', kind)
              }
              if (frame.type === 'error')
                return fail('provider_error_frame', confirmedRejection(frame, kind, wasFirstFrame))
              controller.enqueue(encoder.encode('data: ' + JSON.stringify(frame) + '\n\n'))
              if (['response.completed', 'response.failed', 'response.incomplete'].includes(frame.type)) {
                trace(frame.type, kind)
                detach()
                if (frame.type === 'response.completed' && frame.response?.status === 'completed')
                  completed = frame.response.id
                controller.close()
              }
            } catch {
              fail('invalid_frame')
            }
          }
          socket.addEventListener('message', receive)
          socket.addEventListener('error', onError)
          socket.addEventListener('close', onClose)
          signal.addEventListener('abort', onAbort)
          try {
            socket.send(
              JSON.stringify({
                ...body,
                type: 'response.create',
                model,
                store: false,
                ...(reuse && {
                  previous_response_id: prior.responseId,
                  input: kind === 'chat' ? body.input.slice(-1) : body.input,
                }),
              }),
            )
            trace('request_written', kind)
          } catch {
            fail('write_failed')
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
