import { z } from 'zod'

export const reviewLineAnchor = z
  .object({ side: z.enum(['old', 'new']), line: z.number().int().min(1).max(999_999_999) })
  .strict()

export type ReviewLineAnchor = z.infer<typeof reviewLineAnchor>

type Range = { start: number; count: number }
type ReviewLine = { text: string; anchor?: ReviewLineAnchor; contextLine?: number }

const hunkHeader = /^@@ -(\d{1,9})(?:,(\d{1,9}))? \+(\d{1,9})(?:,(\d{1,9}))? @@(?: .*)?$/
const noNewline = '\\ No newline at end of file'
const steps = new Map([
  [' ', { old: 1, new: 1 }],
  ['-', { old: 1, new: 0 }],
  ['+', { old: 0, new: 1 }],
  [noNewline, { old: 0, new: 0 }],
])

function readRange(start: string, count: string | undefined): Range {
  return { start: Number(start), count: Number(count ?? '1') }
}

function validRange(range: Range) {
  return range.count === 0 || (range.start > 0 && range.start + range.count <= 1_000_000_000)
}

function changedAnchor(text: string, oldLine: number, newLine: number): ReviewLineAnchor | undefined {
  if (text.startsWith('-')) return { side: 'old', line: oldLine }
  if (text.startsWith('+')) return { side: 'new', line: newLine }
  return undefined
}

function lineStep(text: string) {
  return steps.get(text === noNewline ? noNewline : text.charAt(0))
}

function parseLines(body: string[], old: Range, next: Range): ReviewLine[] | null {
  let oldLine = old.start
  let newLine = next.start
  const rows: ReviewLine[] = []
  for (const text of body) {
    const step = lineStep(text)
    if (!step) return null
    const anchor = changedAnchor(text, oldLine, newLine)
    rows.push(step.old && step.new ? { text, contextLine: newLine } : { text, anchor })
    oldLine += step.old
    newLine += step.new
  }
  return oldLine - old.start === old.count && newLine - next.start === next.count ? rows : null
}

function anchoredLines(header: string, body: string[]) {
  const match = hunkHeader.exec(header)
  if (!match) return null
  const old = readRange(match[1], match[2])
  const next = readRange(match[3], match[4])
  if (!validRange(old) || !validRange(next)) return null
  return parseLines(body, old, next)
}

export function readReviewHunk(patch: string) {
  const content = patch.endsWith('\n') ? patch.slice(0, -1) : patch
  const [header, ...body] = content.split('\n')
  return { header, lines: anchoredLines(header, body) ?? body.map((text): ReviewLine => ({ text })) }
}

export function sameReviewLine(left: ReviewLineAnchor, right: ReviewLineAnchor) {
  return left.side === right.side && left.line === right.line
}

export function reviewLineLabel(anchor: ReviewLineAnchor) {
  return (anchor.side === 'new' ? 'Added line ' : 'Removed line ') + anchor.line
}

export function reviewFeedbackKey(file: number, hunk: number, anchor?: ReviewLineAnchor) {
  const key = file + '.' + hunk
  return anchor ? key + '.' + anchor.side + '.' + anchor.line : key
}
