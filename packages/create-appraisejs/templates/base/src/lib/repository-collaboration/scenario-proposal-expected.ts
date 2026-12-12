import { reviewableText } from './review-text'
import type { ScenarioPreviewRequest, ScenarioProposalTarget } from './scenario-proposal'
import type { ScenarioNote, ScenarioReference } from './scenario-thread'

type Operation = ScenarioProposalTarget['operation']

export const expectedPatterns: Record<Operation, RegExp> = {
  route: /^\/(?!\/)[a-z0-9/_-]+$/i,
  title: /^[\p{L}\p{N} .,!?'()&–-]+$/u,
}

export function eligibleExpectedValue(operation: Operation, value: string) {
  return reviewableText(value, 160) && expectedPatterns[operation].test(value)
}

const directive = /^Use (.+) as the (page title|route)\.?$/i
const alternatives =
  /\b(?:and|or|either|perhaps|maybe|possibly|if|unless|otherwise|instead|preferably|not|never|no|versus|vs|then|please|pending)\b|\bas the (?:page title|route)\b|[?!;,]/i
const literalTitle = /^[\p{Lu}\p{N}][\p{L}\p{N}.'–-]*(?: (?:[\p{Lu}\p{N}][\p{L}\p{N}.'–-]*|&))*$/u
const fieldMentions: Record<Operation, RegExp> = {
  title: /\btitle\b/i,
  route: /\b(?:route|path|url)\b/i,
}

function replacement(text: string) {
  const match = directive.exec(text)
  if (!match) return
  const operation = match[2].toLowerCase() === 'page title' ? 'title' : 'route'
  const literal = match[1]
  const quoted = /^"([^"]+)"$|^“([^“”]+)”$/.exec(literal)
  const expected = quoted ? (quoted[1] ?? quoted[2]) : literal
  const valid =
    expected === expected.trim() &&
    Boolean(expected) &&
    !alternatives.test(expected) &&
    eligibleExpectedValue(operation, expected) &&
    (operation !== 'title' || Boolean(quoted) || literalTitle.test(expected))
  return { operation, expected: valid ? expected : undefined }
}

function coversTarget(source: ScenarioReference | undefined, target: ScenarioProposalTarget) {
  return (
    source?.path === target.path &&
    source.anchor.side === 'new' &&
    source.anchor.line <= target.line &&
    (source.end ?? source.anchor.line) >= target.line
  )
}

function sameLine(left: ScenarioReference, right: ScenarioReference) {
  return (
    left.path === right.path &&
    left.file === right.file &&
    left.hunk === right.hunk &&
    left.anchor.side === right.anchor.side &&
    left.anchor.line === right.anchor.line &&
    right.end === undefined
  )
}

/** Call only with a target verified for the current queued-note request. Nothing here submits an edit. */
export function carriedScenarioValue(
  target: ScenarioProposalTarget,
  notes: ScenarioNote[],
  references: ScenarioPreviewRequest['references'],
) {
  const applicable = notes.filter(note => coversTarget(note.source, target))
  if (applicable.length !== 1) return
  const [{ id, source, text }] = applicable
  if (!source || source.end !== undefined || !references.some(reference => sameLine(source, reference))) return
  const proposed = replacement(text)
  if (proposed?.operation !== target.operation || !proposed.expected || proposed.expected === target.expected) return
  // Another note about the same field needs human interpretation, wherever it was queued.
  if (notes.some(note => note.id !== id && fieldMentions[target.operation].test(note.text))) return
  return { expected: proposed.expected, noteId: id }
}
