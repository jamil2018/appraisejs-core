import { reserveAgentTurn } from './agent-control-bus'
import type { chatJournal } from '../conversation/chat-journal'
import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import type { ChatLeases, ChatScope, TextAgent } from './chat-leases'

type Turn = {
  scope: ChatScope
  generation: string
  journal: ReturnType<typeof chatJournal>
  prompt: string
  prefix: string
  signal: AbortSignal
  verify: () => Promise<boolean>
  open: () => Promise<TextAgent>
  delta: (chunk: string) => void
  failure?: () => string | undefined
  records?: () => readonly ConversationRecord[]
}

async function cancel(agent: TextAgent) {
  let deadline: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      agent.cancel(),
      new Promise<'unknown'>(resolve => {
        deadline = setTimeout(() => resolve('unknown'), 1000)
      }),
    ])
  } catch {
    return 'unknown' as const
  } finally {
    clearTimeout(deadline)
  }
}

async function send(turn: Turn, agent: TextAgent, signal: AbortSignal, admission: ReturnType<typeof reserveAgentTurn>) {
  const { journal } = turn
  if (!(await journal.dispatch())) return
  let live = true
  const aborted = Promise.withResolvers<undefined>()
  let stopping: Promise<void | { error: unknown }> | undefined
  const requestStop = async () => {
    if (await journal.requestStop()) await journal.stopped(await cancel(agent), turn.failure?.())
  }
  const stop = () => {
    live = false
    stopping = requestStop().catch((error: unknown) => ({ error }))
    aborted.resolve(undefined)
  }
  signal.addEventListener('abort', stop, { once: true })
  if (signal.aborted) stop()
  try {
    const answer = await Promise.race([
      aborted.promise,
      live
        ? admission
            .dispatch(signal, () =>
              agent.send(turn.prompt, chunk => {
                if (live) turn.delta(chunk)
              }),
            )
            .catch(() => undefined)
        : undefined,
    ])
    live = false
    if (signal.aborted) return
    if (!answer?.trim()) {
      await journal.lost(turn.failure?.())
      return
    }
    const text = answer.trim().slice(0, 7900)
    if (await journal.complete(turn.prefix + text, turn.records?.())) return text
  } finally {
    live = false
    signal.removeEventListener('abort', stop)
    const failed = await stopping
    if (failed) throw failed.error
  }
}

/** A dispatch is a conservative acceptance boundary. Only an explicit adapter receipt proves cancellation. */
export async function runChatTurn(pool: ChatLeases, turn: Turn) {
  let admission: ReturnType<typeof reserveAgentTurn>
  try {
    admission = reserveAgentTurn({
      kind: 'chat',
      project: turn.scope.project,
      conversation: turn.scope.conversation,
      generation: turn.generation,
    })
  } catch {
    await turn.journal.unsent(turn.signal.aborted)
    return
  }
  try {
    return await runReservedChat(pool, turn, admission)
  } finally {
    admission.release()
  }
}

async function runReservedChat(pool: ChatLeases, turn: Turn, admission: ReturnType<typeof reserveAgentTurn>) {
  const lease = await pool
    .acquire(turn.scope, turn.open)
    .then(h => h.claim(turn.generation))
    .catch(() => undefined)
  if (!lease) {
    await turn.journal.unsent(false)
    return
  }
  const signal = AbortSignal.any([turn.signal, lease.signal])
  try {
    if (signal.aborted || !(await turn.verify().catch(() => false)) || signal.aborted) {
      await turn.journal.unsent(signal.aborted)
      return
    }
    return await send(turn, lease.agent, signal, admission)
  } finally {
    await lease.release()
  }
}
