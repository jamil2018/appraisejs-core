import { AsyncLocalStorage } from 'node:async_hooks'

export type ChatReplyProgress =
  | { kind: 'preparing'; stage: 'account' | 'models' }
  | { kind: 'waiting' }
  | { kind: 'delta'; text: string }
  | { kind: 'tool_result'; text: string }
  | { kind: 'settled'; text: string; source?: 'appraise'; failed?: never }
  | { kind: 'settled'; failed: true; text?: never }

export const chatReplyProgress = new AsyncLocalStorage<(event: ChatReplyProgress) => void>()

export const chatReplyCancellation = new AsyncLocalStorage<AbortSignal>()

// Opt-in, monotonic timing only. Never log chat content, CLI output or account identifiers.
export function startChatTiming(provider: 'CHATGPT' | 'CLAUDE_CODE' | 'CURSOR') {
  const started = performance.now()
  let firstText = false
  return (stage: 'account' | 'models' | 'dispatch' | 'firstText' | 'completed' | 'interrupted' | 'failed') => {
    if (stage === 'firstText') {
      if (firstText) return
      firstText = true
    }
    if (process.env.APPRAISE_CHAT_TIMINGS === '1') {
      console.info('[chat timing]', { provider, stage, elapsedMs: Math.round(performance.now() - started) })
    }
  }
}
