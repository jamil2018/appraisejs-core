import type { ReportManagedProviderProgress } from '@/lib/quality-journey/managed-progress'
import { z } from 'zod'

import { ClaudeCodeJourneyFailure, type ClaudeCodeJourneyFailureReason } from './claude-code-cli'
import { bindClaudeCodeJourney } from './claude-code-connection-service'
import { createJourneyCommentaryReader } from './journey-commentary'
import type { ManagedWorkerPreferences } from '@/lib/quality-journey/managed-worker-preferences'
import type { JourneyRuntimeScope } from './journey-runtime'
import { prepareClaudeNativeSession, type ClaudeNativeSessionRequest } from './claude-code-native-sessions'

const terminalResponse = z.object({
  type: z.literal('result'),
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  error_code: z.unknown().optional(),
  error: z.unknown().optional(),
  errors: z.unknown().optional(),
})

function terminalFailureReason(terminal: z.infer<typeof terminalResponse>): ClaudeCodeJourneyFailureReason {
  const detail = terminal.error
  const nested =
    detail && typeof detail === 'object' && !Array.isArray(detail) ? (detail as Record<string, unknown>) : undefined
  const codes = [terminal.error_code, nested?.code, nested?.type]
  const categorized = codes
    .map((code): ClaudeCodeJourneyFailureReason | undefined => {
      if (
        code === 'authentication_error' ||
        code === 'authorization_error' ||
        code === 'permission_error' ||
        code === 'invalid_api_key'
      )
        return 'TERMINAL_AUTHORIZATION'
      if (code === 'rate_limit_error' || code === 'overloaded_error') return 'TERMINAL_RATE_LIMIT'
      if (code === 'invalid_request_error') return 'TERMINAL_INVALID_REQUEST'
      if (code === 'api_error') return 'TERMINAL_PROVIDER_ERROR'
      if (code === 'network_error' || code === 'transport_error') return 'TERMINAL_TRANSPORT'
      return undefined
    })
    .find(Boolean)
  if (categorized) return categorized
  const errors = Array.isArray(terminal.errors) ? terminal.errors.slice(0, 8) : []
  const descriptions = [
    terminal.result,
    typeof detail === 'string' ? detail : undefined,
    nested?.message,
    ...errors.flatMap(entry =>
      entry && typeof entry === 'object' && !Array.isArray(entry)
        ? [(entry as Record<string, unknown>).message]
        : [entry],
    ),
  ]
  for (const entry of descriptions) {
    if (typeof entry !== 'string') continue
    if (entry.startsWith('Failed to refresh OAuth token:')) return 'TERMINAL_AUTHORIZATION'
    // Claude can report a sign-in requirement inside an is_error result with
    // subtype success and no structured error code. The CLI's login instruction
    // is an exact marker, independent of the surrounding private message.
    if (
      /\b(?:please\s+run|run)\s+\/login\b/i.test(entry) ||
      /^\s*(?:not logged in|you are not logged in)\b/i.test(entry)
    )
      return 'TERMINAL_AUTHORIZATION'
    // Only a fixed CLI status prefix conveys a useful category. Never emit the error body.
    const status = /^(?:Failed to authenticate\.\s+)?API Error: (400|401|403|429|529)\b/i.exec(entry)?.[1]
    if (status === '401' || status === '403') return 'TERMINAL_AUTHORIZATION'
    if (status === '429' || status === '529') return 'TERMINAL_RATE_LIMIT'
    if (status === '400') return 'TERMINAL_INVALID_REQUEST'
  }
  if (process.env.APPRAISE_CLAUDE_TERMINAL_DIAGNOSTICS === '1')
    console.info('[claude terminal shape]', {
      subtype: ['error', 'error_during_execution', 'success'].includes(terminal.subtype) ? terminal.subtype : 'OTHER',
      codePresent: codes.some(code => typeof code === 'string'),
      messagePresent: descriptions.some(entry => typeof entry === 'string' && entry.length > 0),
      errorObject: Boolean(nested),
      errorCount: errors.length,
    })
  return 'TERMINAL_UNCLASSIFIED'
}

function readRoleOutput(raw: string, exitCode: number, outputSchema?: object) {
  let terminal: z.infer<typeof terminalResponse>
  try {
    terminal = terminalResponse.parse(JSON.parse(raw))
  } catch {
    throw new ClaudeCodeJourneyFailure(exitCode === 0 ? 'RESPONSE_INVALID' : 'CHILD_NONZERO_EXIT')
  }
  if (terminal.is_error) throw new ClaudeCodeJourneyFailure(terminalFailureReason(terminal))
  if (exitCode !== 0) throw new ClaudeCodeJourneyFailure('CHILD_NONZERO_EXIT')
  if (terminal.subtype !== 'success') throw new ClaudeCodeJourneyFailure('RESPONSE_INVALID')
  // A clean transport completion lets the owning role validate the proposal and record proved cleanup.
  return outputSchema ? JSON.stringify(terminal.structured_output ?? null) : (terminal.result ?? '')
}

const fixedFailureDetails: Record<ClaudeCodeJourneyFailureReason, string> = {
  PROXY_IDLE_TIMEOUT: 'Claude Code Journey provider connection reached its idle limit; outcome is unconfirmed.',
  CHILD_START_FAILED: 'Claude Code Journey process could not start; no result was accepted.',
  CHILD_TIMEOUT: 'Claude Code Journey process reached its 180-second deadline; outcome is unconfirmed.',
  CHILD_INTERRUPTED: 'Claude Code Journey process was interrupted; outcome is unconfirmed.',
  OUTPUT_LIMIT: 'Claude Code Journey response exceeded the transport limit; outcome is unconfirmed.',
  CHILD_IO_FAILED: 'Claude Code Journey process I/O failed; outcome is unconfirmed.',
  CHILD_CLEANUP_UNPROVEN: 'Claude Code Journey child cleanup could not be proven; outcome is unconfirmed.',
  CHILD_NONZERO_EXIT: 'Claude Code Journey process exited without a confirmed result.',
  RESPONSE_INVALID: 'Claude Code Journey response was incomplete or invalid JSON.',
  TERMINAL_AUTHORIZATION: 'Claude Code Journey reported an authorization error; outcome is unconfirmed.',
  TERMINAL_RATE_LIMIT: 'Claude Code Journey reported a provider rate or capacity limit; outcome is unconfirmed.',
  TERMINAL_INVALID_REQUEST: 'Claude Code Journey reported an invalid request; outcome is unconfirmed.',
  TERMINAL_PROVIDER_ERROR: 'Claude Code Journey reported a provider API error; outcome is unconfirmed.',
  TERMINAL_TRANSPORT: 'Claude Code Journey reported a provider transport error; outcome is unconfirmed.',
  TERMINAL_UNCLASSIFIED: 'Claude Code Journey reported an unclassified error; outcome is unconfirmed.',
}

export function classifyClaudeCodeJourneyFailure(error: unknown): string {
  return error instanceof ClaudeCodeJourneyFailure
    ? fixedFailureDetails[error.reason]
    : 'Claude Code sender did not complete; the original outcome may be unknown.'
}

export async function createClaudeCodeJourneySender(bindJourney = bindClaudeCodeJourney) {
  const bound = await bindJourney()
  let verifiedCleanup = false
  return {
    identity: bound.identity,
    dispose: bound.dispose,
    cleanupVerified: () => verifiedCleanup,
    modelOptions: bound.modelOptions,
    async run(
      prompt: string,
      outputSchema?: object,
      preferences: ManagedWorkerPreferences = {},
      signal?: AbortSignal,
      reportProgress?: ReportManagedProviderProgress,
      onChatText?: (text: string) => void,
      session?: ClaudeNativeSessionRequest,
    ): Promise<string> {
      const startedAt = performance.now()
      let stage: 'session' | 'dispatch' | 'terminal' | 'session-complete' = 'session'
      try {
        const native = session
          ? await prepareClaudeNativeSession(
              {
                ...session,
                key: JSON.stringify([
                  session.key,
                  bound.sessionRevision,
                  preferences.managedWorkerModel,
                  preferences.managedWorkerEffort,
                ]),
              },
              bound.identity,
              prompt,
            )
          : undefined
        try {
          stage = 'dispatch'
          const reply = await bound.run(
            prompt,
            outputSchema,
            preferences,
            signal,
            reportProgress,
            onChatText,
            native?.dispatch,
          )
          verifiedCleanup = true
          stage = 'terminal'
          const output = readRoleOutput(reply.output, reply.exitCode, outputSchema)
          if (native) {
            stage = 'session-complete'
            const sessionId = (JSON.parse(reply.output) as { session_id?: unknown }).session_id
            if (sessionId !== native.dispatch.id) throw new ClaudeCodeJourneyFailure('RESPONSE_INVALID')
            if (onChatText && (output.length > 7_900 || output.trimStart().startsWith('APPRAISE_')))
              await native.abandon()
            else await native.complete(sessionId)
          }
          if (onChatText || !reportProgress || outputSchema) return output
          const commentary = createJourneyCommentaryReader()
          return commentary.push(output) + commentary.finish()
        } catch (error) {
          if (onChatText && process.env.APPRAISE_CHAT_TIMINGS === '1')
            console.info('[claude chat outcome]', {
              stage,
              reason: error instanceof ClaudeCodeJourneyFailure ? error.reason : 'UNCLASSIFIED',
              elapsedMs: Math.round(performance.now() - startedAt),
            })
          if (error instanceof ClaudeCodeJourneyFailure && error.reason === 'CHILD_CLEANUP_UNPROVEN')
            await native?.hold()
          else await native?.abandon()
          await bound.dispose()
          if (onChatText && error instanceof ClaudeCodeJourneyFailure && error.reason === 'TERMINAL_AUTHORIZATION') {
            bound.authorizationFailed()
          }
          throw error
        }
      } catch (error) {
        if (stage === 'session' && onChatText && process.env.APPRAISE_CHAT_TIMINGS === '1')
          console.info('[claude chat outcome]', {
            stage,
            reason: error instanceof ClaudeCodeJourneyFailure ? error.reason : 'UNCLASSIFIED',
            elapsedMs: Math.round(performance.now() - startedAt),
          })
        throw error
      }
    },
  }
}

export const bindClaudeCodeJourneySender = (scope?: JourneyRuntimeScope) =>
  createClaudeCodeJourneySender(() => bindClaudeCodeJourney(false, scope))
export const bindClaudeCodeChatSender = () => createClaudeCodeJourneySender(() => bindClaudeCodeJourney(true))
