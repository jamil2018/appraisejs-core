import { AsyncLocalStorage } from 'node:async_hooks'

// Only display-safe milestones cross the stream. Never forward model reasoning,
// command arguments, raw progress messages or tool payloads.
export type ChatActivity =
  | 'query'
  | 'interface'
  | 'starting'
  | 'working'
  | 'discovering'
  | 'delegating'
  | 'synthesizing'
  | 'counting'
  | 'reports'
  | 'outcomes'
  | 'studio'
  | 'searching'
  | 'scenario'
  | 'run'
  | 'journey'
  | 'review'

export type CompletedChatActivity = Exclude<ChatActivity, 'starting' | 'working' | 'synthesizing'>

export type ChatReplyProgress =
  | { kind: 'completed'; stage: CompletedChatActivity }
  | { kind: 'activity'; stage: ChatActivity }
  | { kind: 'preparing'; stage: 'account' | 'models' }
  | { kind: 'waiting'; conversationId?: string; messageId?: string }
  | { kind: 'delta'; text: string }
  | { kind: 'tool_result'; text: string }
  | { kind: 'settled'; text: string; source?: 'appraise'; failed?: never }
  | { kind: 'settled'; failed: true; text?: never }

// Next can load the process-wide provider and the route in different bundles.
// Share the stores, while each request keeps its own observer and abort signal.
const runtime = globalThis as typeof globalThis & {
  appraiseProgress?: AsyncLocalStorage<(event: ChatReplyProgress) => void>
  appraiseCancellation?: AsyncLocalStorage<AbortSignal>
}
export const chatReplyProgress = (runtime.appraiseProgress ??= new AsyncLocalStorage<
  (event: ChatReplyProgress) => void
>())
export const chatReplyCancellation = (runtime.appraiseCancellation ??= new AsyncLocalStorage<AbortSignal>())

export function reportChatActivity(stage: ChatActivity) {
  if (!chatReplyCancellation.getStore()?.aborted) chatReplyProgress.getStore()?.({ kind: 'activity', stage })
}

export function completeChatActivity(stage: CompletedChatActivity) {
  if (!chatReplyCancellation.getStore()?.aborted) chatReplyProgress.getStore()?.({ kind: 'completed', stage })
}

// Closed vocabulary only. Never include prompts, account data, model names or CLI diagnostics.
type Phase =
  | 'begin'
  | 'account'
  | 'models'
  | 'reserved'
  | 'discovery'
  | 'observation'
  | 'dispatch'
  | 'invalidDelegation'
  | 'delegateStart'
  | 'delegateEnd'
  | 'secondary'
  | 'firstProviderText'
  | 'verified'
  | 'prepared'
  | 'discoveryNoticeIgnored'
  | 'acpInvalidParams'
  | 'acpSessionError'
  | 'acpProtocolError'
  | 'acpClosed'
  | 'acpToolRejected'
  | 'acpSessionMismatch'
  | 'acpUnexpectedStop'
  | 'acpEmptyResponse'
  | 'queueStart'
  | 'queueEnd'
  | 'preparationStart'
  | 'preparationEnd'
  | 'firstTransportUse'
  | 'transportWaitStart'
  | 'transportWaitEnd'
  | 'standbyClaimed'
  | 'standbyMiss'
  | 'accountCheckStart'
  | 'accountSpawned'
  | 'accountOutput'
  | 'accountExit'
  | 'accountCheckEnd'
  | 'verifyStart'
  | 'runtimeReady'
  | 'profileStart'
  | 'profileReady'
  | 'cold'
  | 'warm'
  | 'launch'
  | 'initialize'
  | 'session'
  | 'mode'
  | 'model'
  | 'promptWritten'
  | 'requestStart'
  | 'responseHeaders'
  | 'firstBodyChunk'
  | 'firstStreamFrame'
  | 'transportHeadersSent'
  | 'transportSocketConnected'
  | 'transportSocketReused'
  | 'firstUpdate'
  | 'firstText'
  | 'completed'
  | 'interrupted'
  | 'failed'
  | 'persisted'
  | 'aborted'
const timingState = globalThis as typeof globalThis & {
  appraiseChatTimings?: AsyncLocalStorage<(stage: Phase, observedAt?: number) => void>
  appraiseChatUsage?: AsyncLocalStorage<
    (source: 'chatgpt' | 'claude', inputTokens: number, outputTokens: number) => void
  >
}
const timings = (timingState.appraiseChatTimings ??= new AsyncLocalStorage<
  (stage: Phase, observedAt?: number) => void
>())
const usage = (timingState.appraiseChatUsage ??= new AsyncLocalStorage<
  (source: 'chatgpt' | 'claude', inputTokens: number, outputTokens: number) => void
>())
export function markChat(stage: Phase) {
  timings.getStore()?.(stage)
  if (stage === 'cold') reportChatActivity('starting')
  if (stage === 'promptWritten') reportChatActivity('working')
}

/** Capture only the numeric timing sink for an asynchronous transport event. */
export function captureChatTiming() {
  return timings.getStore()
}

/** Never log raw provider usage records, which can contain account or billing data. */
export function recordChatUsage(source: 'chatgpt' | 'claude', counts: unknown) {
  const sink = usage.getStore()
  if (!sink || !counts || typeof counts !== 'object') return
  const data = counts as Record<string, unknown>
  const inputTokens = data.input_tokens
  const outputTokens = data.output_tokens
  if (
    typeof inputTokens !== 'number' ||
    typeof outputTokens !== 'number' ||
    !Number.isSafeInteger(inputTokens) ||
    !Number.isSafeInteger(outputTokens) ||
    inputTokens < 0 ||
    outputTokens < 0
  )
    return
  sink(source, inputTokens, outputTokens)
}

export async function timeChat<T>(provider: 'CHATGPT' | 'CLAUDE_CODE' | 'CURSOR', run: () => Promise<T>) {
  if (process.env.APPRAISE_CHAT_TIMINGS !== '1') return run()
  const trace = crypto.randomUUID()
  const started = performance.now()
  let firstText = false
  let firstProviderText = false
  return usage.run(
    (source, inputTokens, outputTokens) => {
      console.info('[chat usage]', { trace, provider, source, inputTokens, outputTokens })
    },
    () =>
      timings.run(
        (stage, observedAt) => {
          if (stage === 'firstText') {
            if (firstText) return
            firstText = true
          }
          if (stage === 'firstProviderText') {
            if (firstProviderText) return
            firstProviderText = true
          }
          console.info('[chat timing]', {
            trace,
            provider,
            stage,
            elapsedMs: Math.max(0, Math.round((observedAt ?? performance.now()) - started)),
          })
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
      ),
  )
}
