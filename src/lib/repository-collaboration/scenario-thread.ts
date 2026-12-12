import { z } from 'zod'

import { reviewFeedbackKey, reviewLineAnchor, reviewLineLabel } from './review-lines'
import { reviewablePath, reviewableText } from './review-text'

export const scenarioReferenceSchema = z
  .object({
    path: z.string().refine(reviewablePath),
    file: z.number().int().min(0).max(23),
    hunk: z.number().int().min(0).max(399),
    anchor: reviewLineAnchor,
    end: z.number().int().max(999_999_999).optional(),
  })
  .strict()
  .refine(({ anchor, end }) => end === undefined || (anchor.line < end && end - anchor.line < 20))

export type ScenarioReference = z.infer<typeof scenarioReferenceSchema>
type Scope = { projectId: string; view: string; revision: string; scenarioId: string }

export function safeFeedback(value: string) {
  return (
    reviewableText(value, 1000) && !/\bBearer\s+[\w.=-]{12,}|\b(?:https?|postgres):\/\/[^\s/@]+:[^\s/@]+@/i.test(value)
  )
}

export const scenarioNoteSchema = z
  .object({
    id: z.string().uuid(),
    text: z.string().trim().min(1).refine(safeFeedback),
    source: scenarioReferenceSchema.optional(),
  })
  .strict()

const threadSchema = z
  .object({
    draft: z.record(z.string().max(150), z.string().refine(safeFeedback)),
    queue: z.array(scenarioNoteSchema).max(16),
    saved: z.array(scenarioNoteSchema).max(48),
  })
  .strict()

export type ScenarioNote = z.infer<typeof scenarioNoteSchema>
export type ScenarioThread = z.infer<typeof threadSchema>
export const emptyThread: ScenarioThread = { draft: {}, queue: [], saved: [] }

export function scenarioThreadKey(scope: Scope) {
  return (
    'appraise:scenario-review:v2:' + JSON.stringify([scope.projectId, scope.view, scope.revision, scope.scenarioId])
  )
}

export function parseScenarioThread(value: string | null) {
  if (value === null) return emptyThread
  if (value.length > 90_000) throw new Error('The local scenario review exceeds its storage limit.')
  return threadSchema.parse(JSON.parse(value))
}

export function firstReferenceKey(source: ScenarioReference) {
  return reviewFeedbackKey(source.file, source.hunk, source.anchor)
}

export function draftReferenceKey(source?: ScenarioReference) {
  return source ? firstReferenceKey(source) + (source.end ? '–' + source.end : '') : 'scenario'
}

export function referenceLabel(source: ScenarioReference) {
  const label = source.end
    ? (source.anchor.side === 'new' ? 'Added lines ' : 'Removed lines ') + source.anchor.line + '–' + source.end
    : reviewLineLabel(source.anchor)
  return source.path + ' · ' + label
}

export function selectedReference(lines: ScenarioReference[]) {
  const [first] = lines
  if (!first || lines.length > 20) return undefined
  const contiguous = lines.every(
    (item, index) =>
      item.path === first.path &&
      item.file === first.file &&
      item.hunk === first.hunk &&
      item.anchor.side === first.anchor.side &&
      item.anchor.line === first.anchor.line + index,
  )
  if (!contiguous) return undefined
  return lines.length > 1 ? { ...first, end: lines[lines.length - 1].anchor.line } : first
}

export function exactScenarioReference(source: ScenarioReference, current: ScenarioReference[]) {
  const valid = scenarioReferenceSchema.safeParse(source)
  if (!valid.success) return false
  const end = source.end ?? source.anchor.line
  const relevant = current.filter(
    item =>
      item.path === source.path &&
      item.file === source.file &&
      item.hunk === source.hunk &&
      item.anchor.side === source.anchor.side,
  )
  for (let line = source.anchor.line; line <= end; line++) {
    if (!relevant.some(item => item.anchor.line === line)) return false
  }
  return true
}

export function saveReviewQueue(thread: ScenarioThread, expected: ScenarioNote[]) {
  if (!expected.length || expected.length !== thread.queue.length) return null
  if (thread.saved.length + expected.length > 48) return null
  if (JSON.stringify(expected) !== JSON.stringify(thread.queue)) return null
  return { ...thread, queue: [], saved: [...thread.saved, ...thread.queue] }
}
