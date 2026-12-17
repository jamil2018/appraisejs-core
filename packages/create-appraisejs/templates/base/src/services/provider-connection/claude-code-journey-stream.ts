import type { ReportManagedProviderProgress } from '@/lib/quality-journey/managed-progress'
import { markChat, recordChatUsage } from '@/services/conversation/chat-reply-progress'
import { createJourneyCommentaryReader } from './journey-commentary'

export function createClaudeCodeJourneyStream(reportProgress: ReportManagedProviderProgress) {
  const commentary = createJourneyCommentaryReader(reportProgress)
  let started = false
  let responding = false
  function response() {
    if (responding) return
    responding = true
    reportProgress('RESPONSE_STARTED')
  }
  return createClaudeCodeChatStream(
    text => {
      response()
      commentary.push(text)
    },
    () => {
      if (!started && !responding) reportProgress('TURN_STARTED')
      started = true
    },
    response,
  )
}

/** Decode only top-level assistant deltas. The terminal record is verified separately. */
export function createClaudeCodeChatStream(
  onText: (text: string) => void,
  onStart?: () => void,
  onResponse?: () => void,
) {
  let pending = ''
  let terminal: string | undefined
  let invalid = false

  function readLine(line: string) {
    if (!line.trim() || invalid) return
    let frame
    try {
      frame = JSON.parse(line) as {
        type?: string
        parent_tool_use_id?: unknown
        usage?: unknown
        subtype?: string
        is_error?: boolean
        result?: unknown
        structured_output?: unknown
        event?: { type?: string; delta?: { type?: string; text?: string; partial_json?: unknown } }
      } | null
    } catch {
      invalid = true
      return
    }
    if (!frame || typeof frame.type !== 'string') {
      invalid = true
      return
    }
    if (frame.parent_tool_use_id != null) return
    if (frame.type === 'result') {
      invalid = terminal !== undefined
      terminal = line
      if (
        !invalid &&
        frame.subtype === 'success' &&
        frame.is_error === false &&
        (frame.structured_output != null || (typeof frame.result === 'string' && frame.result))
      )
        onResponse?.()
      if (!invalid) recordChatUsage('claude', frame.usage)
      return
    }
    if (terminal || frame.type !== 'stream_event') return
    if (frame.event?.type === 'message_start') onStart?.()
    if (frame.event?.type !== 'content_block_delta') return
    const delta = frame.event.delta
    if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string' && delta.partial_json)
      onResponse?.()
    if (delta?.type !== 'text_delta') return
    const text = delta.text
    if (typeof text === 'string' && text) {
      markChat('firstProviderText')
      onText(text)
    }
  }

  return {
    push(chunk: string) {
      const lines = (pending + chunk).split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) readLine(line)
    },
    finish() {
      readLine(pending)
      return invalid ? '' : (terminal ?? '')
    },
  }
}
