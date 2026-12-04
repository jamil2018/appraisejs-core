import type { ReportManagedProviderProgress } from '@/lib/quality-journey/managed-progress'
import { createJourneyCommentaryReader } from './journey-commentary'

export function createClaudeCodeJourneyStream(reportProgress: ReportManagedProviderProgress) {
  const commentary = createJourneyCommentaryReader(reportProgress)
  let pending = ''
  let terminal: string | undefined
  let invalid = false
  let responding = false

  function readLine(line: string) {
    if (!line.trim() || invalid) return
    let frame
    try {
      frame = JSON.parse(line) as {
        type?: string
        parent_tool_use_id?: unknown
        event?: { type?: string; delta?: { type?: string; text?: string } }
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
      return
    }
    if (terminal || frame.type !== 'stream_event') return
    if (frame.event?.type === 'message_start') reportProgress('TURN_STARTED')
    if (frame.event?.type !== 'content_block_delta' || frame.event.delta?.type !== 'text_delta') return
    const text = frame.event.delta.text
    if (typeof text !== 'string' || !text) return
    if (!responding) {
      responding = true
      reportProgress('RESPONSE_STARTED')
    }
    commentary.push(text)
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
