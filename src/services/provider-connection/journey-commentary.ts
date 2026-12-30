import { journeyUpdateGuidance } from '@/lib/quality-journey/agent-narration'
import type { ReportManagedProviderProgress } from '@/lib/quality-journey/managed-progress'

const opening = '[Journey update]'
const closing = '[/Journey update]'
// Room for an update that runs long. Appraise leaves it out later without losing the proposal after it.
const messageLimit = 4_000

export const journeyCommentaryInstruction =
  journeyUpdateGuidance +
  ` Start each update with ${opening} and end it with ${closing}. ` +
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

const updatesProperty = 'journeyUpdates'

/**
 * A provider that must answer in a strict schema has no room for text around it. Ask for the updates as the
 * first property instead: strict output follows property order, so they still arrive before the proposal.
 */
export function withJourneyUpdates(schema: object) {
  const root = schema as { properties: Record<string, unknown>; required: string[] }
  return {
    ...root,
    properties: {
      [updatesProperty]: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 4 },
      ...root.properties,
    },
    required: [updatesProperty, ...root.required],
  }
}

export const journeyUpdatesPropertyInstruction =
  journeyUpdateGuidance + ` Put the updates in ${updatesProperty}, one string each, before the rest of the JSON.`

/** Report each complete string of the leading property as it streams in. */
export function createJourneyUpdatesPropertyReader(reportProgress: ReportManagedProviderProgress) {
  const head = new RegExp(`^\\s*\\{\\s*"${updatesProperty}"\\s*:\\s*\\[`)
  const item = /^\s*,?\s*("(?:[^"\\]|\\.)*")/
  let pending = ''
  let open = false
  let done = false
  return {
    push(chunk: string) {
      if (done) return
      pending += chunk
      if (!open) {
        const start = head.exec(pending)
        if (!start) {
          done = pending.length > 200
          return
        }
        open = true
        pending = pending.slice(start[0].length)
      }
      for (let match = item.exec(pending); match; match = item.exec(pending)) {
        pending = pending.slice(match[0].length)
        try {
          reportProgress({ kind: 'COMMENTARY', text: JSON.parse(match[1]) })
        } catch {
          // A malformed string is left to the validation of the whole answer.
        }
      }
      done = /^\s*\]/.test(pending)
    },
  }
}

/** The proposal as its owner expects it. Anything unexpected is left for validation. */
export function withoutJourneyUpdates(proposal: string) {
  try {
    const value = JSON.parse(proposal)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return proposal
    delete value[updatesProperty]
    return JSON.stringify(value)
  } catch {
    return proposal
  }
}
