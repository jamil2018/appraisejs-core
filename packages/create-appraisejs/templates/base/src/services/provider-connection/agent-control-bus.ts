import { ServiceError } from '@/services/shared/errors'

type AgentTurn = Readonly<{
  kind: 'chat' | 'journey' | 'lookup' | 'stage-review' | 'stage-proposal'
  project: string
  conversation: string
  generation: string
}>

// Routes share the same process-local fence. The owning workflow keeps its
// durable journal. Never put prompts, credentials or replies in this registry.
const runtime = globalThis as typeof globalThis & { appraiseAgentTurns?: Map<string, AgentTurn> }
const active = (runtime.appraiseAgentTurns ??= new Map<string, AgentTurn>())

export function reserveAgentTurn({ kind, project, conversation, generation }: AgentTurn) {
  if (!project || !conversation || !generation) throw new ServiceError('Missing agent turn scope.', 'CONFLICT')
  const key = JSON.stringify([project, conversation])
  if (active.has(key)) throw new ServiceError('An agent turn is already active for this request.', 'CONFLICT')
  const owner = { kind, project, conversation, generation }
  active.set(key, owner)
  let state: 'reserved' | 'running' | 'closed' = 'reserved'
  function release() {
    if (state === 'running') return
    state = 'closed'
    if (active.get(key) === owner) active.delete(key)
  }
  return {
    release,
    async dispatch<T>(signal: AbortSignal, send: (signal: AbortSignal) => Promise<T>): Promise<T> {
      if (state !== 'reserved' || active.get(key) !== owner)
        throw new ServiceError('Agent turn already consumed.', 'CONFLICT')
      state = 'running'
      try {
        signal.throwIfAborted()
        const result = await send(signal)
        signal.throwIfAborted()
        return result
      } finally {
        state = 'closed'
        release()
      }
    },
  }
}

export async function dispatchAgentTurn<T>(
  turn: AgentTurn & { signal: AbortSignal },
  send: (signal: AbortSignal) => Promise<T>,
) {
  return reserveAgentTurn(turn).dispatch(turn.signal, send)
}
