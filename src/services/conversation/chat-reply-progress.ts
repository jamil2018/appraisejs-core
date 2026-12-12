import { AsyncLocalStorage } from 'node:async_hooks'

export type ChatReplyProgress =
  | { kind: 'waiting' }
  | { kind: 'delta'; text: string }
  | { kind: 'tool_result'; text: string }
  | { kind: 'settled'; text: string; source?: 'appraise'; failed?: never }
  | { kind: 'settled'; failed: true; text?: never }

export const chatReplyProgress = new AsyncLocalStorage<(event: ChatReplyProgress) => void>()

export const chatReplyCancellation = new AsyncLocalStorage<AbortSignal>()
