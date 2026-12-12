import { AsyncLocalStorage } from 'node:async_hooks'

export type ChatReplyProgress =
  | { kind: 'preparing'; stage: 'account' | 'models' }
  | { kind: 'waiting'; conversationId?: string; messageId?: string }
  | { kind: 'delta'; text: string }
  | { kind: 'tool_result'; text: string }
  | { kind: 'settled'; text: string; source?: 'appraise'; failed?: never }
  | { kind: 'settled'; failed: true; text?: never }

export const chatReplyProgress = new AsyncLocalStorage<(event: ChatReplyProgress) => void>()

export const chatReplyCancellation = new AsyncLocalStorage<AbortSignal>()

// Closed vocabulary only. Never include prompts, account data, model names or CLI diagnostics.
type Phase =
  | 'begin'
  | 'account'
  | 'models'
  | 'reserved'
  | 'dispatch'
  | 'verified'
  | 'profileStart'
  | 'profileReady'
  | 'launch'
  | 'initialize'
  | 'session'
  | 'mode'
  | 'model'
  | 'promptWritten'
  | 'firstUpdate'
  | 'firstText'
  | 'completed'
  | 'interrupted'
  | 'failed'
  | 'persisted'
  | 'aborted'
const timings = new AsyncLocalStorage<(stage: Phase) => void>()
export function markChat(stage: Phase) {
  timings.getStore()?.(stage)
}

export async function timeChat<T>(provider: 'CHATGPT' | 'CLAUDE_CODE' | 'CURSOR', run: () => Promise<T>) {
  if (process.env.APPRAISE_CHAT_TIMINGS !== '1') return run()
  const trace = crypto.randomUUID()
  const started = performance.now()
  let firstText = false
  return timings.run(
    stage => {
      if (stage === 'firstText') {
        if (firstText) return
        firstText = true
      }
      console.info('[chat timing]', { trace, provider, stage, elapsedMs: Math.round(performance.now() - started) })
    },
    async () => {
      markChat('begin')
      try {
        return await run()
      } catch (error) {
        markChat('aborted')
        throw error
      }
    },
  )
}
