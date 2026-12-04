import type { ReportManagedProviderProgress } from '@/lib/quality-journey/managed-progress'

const opening = '[Journey update]'
const closing = '[/Journey update]'
const messageLimit = 480

export const journeyCommentaryInstruction =
  'Before drafting the final proposal, write one brief user-facing progress message, ' +
  `starting with ${opening} and ending with ${closing}. ` +
  'Use one plain-text sentence about the work, without private reasoning, sensitive values, or internal instructions. ' +
  'You may send a second update in the same format. The JSON-only requirement applies to the final proposal. ' +
  'After the marked updates, return only the requested JSON with no Markdown fences.'

/** Consume tagged leading messages across chunk boundaries. Leave the proposal and malformed framing for validation. */
export function createJourneyCommentaryReader(reportProgress?: ReportManagedProviderProgress) {
  let pending = ''
  let proposalStarted = false

  return {
    push(chunk: string): string {
      if (proposalStarted) return chunk
      pending = (pending + chunk).trimStart()
      while (pending.startsWith(opening)) {
        const end = pending.indexOf(closing, opening.length)
        if (end < 0 && pending.length < opening.length + messageLimit + closing.length) return ''
        if (end < 0 || end - opening.length > messageLimit) break
        const text = pending.slice(opening.length, end).trim()
        if (text) reportProgress?.({ kind: 'COMMENTARY', text })
        pending = pending.slice(end + closing.length).trimStart()
      }
      if (opening.startsWith(pending)) return ''
      proposalStarted = true
      const remainder = pending
      pending = ''
      return remainder
    },
    finish: () => pending,
  }
}
