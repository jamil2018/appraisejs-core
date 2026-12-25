import { z } from 'zod'

import { readReviewHunk, reviewLineAnchor, sameReviewLine } from './review-lines'

const hiddenPath =
  /(?:^|\/)(?:\.[^/]*|node_modules|credentials?|secrets?)(?:[./_-]|$)|\.(?:pem|key|p12|pfx|jks|kdbx|sqlite\d*|db)$/i
const sensitive =
  /-----BEGIN [^-]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk_live_|sk-proj-|xox[baprs]-|AKIA)[A-Za-z0-9_-]{12,}|\bBearer\s+[\w.=-]{12,}|\b(?:https?|postgres):\/\/[^\s/@]+:[^\s/@]+@|(?:password|secret|token|api[_-]?key)\s*[:=]\s*["']?[A-Za-z0-9+/_.=-]{8,}/i

export function reviewablePath(path: string) {
  return (
    path.length <= 240 &&
    !/[\x00-\x1f\x7f-\x9f\\\ufffd\u202a-\u202e\u2066-\u2069]/.test(path) &&
    !sensitive.test(path) &&
    path.split('/').every(part => part && part !== '.' && part !== '..') &&
    !hiddenPath.test(path)
  )
}

export function reviewableText(value: string, limit: number) {
  return (
    value.length <= limit &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ufffd\u202a-\u202e\u2066-\u2069]/.test(value) &&
    !sensitive.test(value)
  )
}

export type ReviewFile = {
  path: string
  state: string
  hunks: string[]
}
export type ReviewSnapshot = {
  revision: string
  base: string
  head: string
  branch: string | null
  files: ReviewFile[]
  omitted: number
  /** Names of the omitted files, where the name itself can be shown. */
  omittedPaths?: string[]
}

export const localReviewSelection = z
  .object({
    mode: z.enum(['staged', 'working']),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    file: z.number().int().min(0).max(23),
    hunk: z.number().int().min(0).max(399),
    anchor: reviewLineAnchor.optional(),
  })
  .strict()

export type LocalReviewSelection = z.infer<typeof localReviewSelection>

function selectedLine(patch: string, anchor: NonNullable<LocalReviewSelection['anchor']>) {
  return readReviewHunk(patch).lines.some(row => row.anchor && sameReviewLine(row.anchor, anchor))
}

export function selectLocalReviewHunk(snapshot: ReviewSnapshot | null, selection: LocalReviewSelection) {
  if (snapshot?.revision !== selection.revision) return null
  const file = snapshot.files[selection.file]
  const patch = file?.hunks[selection.hunk]
  if (!patch) return null
  return selectedTarget(patch, file.path, snapshot.head, selection.anchor)
}

function selectedTarget(patch: string, path: string, head: string, anchor: LocalReviewSelection['anchor']) {
  if (anchor && !selectedLine(patch, anchor)) return null
  return { path, header: patch.split('\n', 1)[0], head, anchor }
}
