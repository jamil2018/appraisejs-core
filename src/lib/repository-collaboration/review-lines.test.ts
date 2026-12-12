import { describe, expect, it } from 'vitest'

import { readReviewHunk, reviewFeedbackKey } from './review-lines'
import { selectLocalReviewHunk, type LocalReviewSelection, type ReviewSnapshot } from './review-text'

const patch = '@@ -8,3 +21,3 @@ fixture\n same\n-repeat\n-repeat\n+repeat\n+repeat\n\\ No newline at end of file'
const revision = 'd'.repeat(64)
const selection = { mode: 'working', revision, file: 0, hunk: 0 } satisfies LocalReviewSelection
const snapshot: ReviewSnapshot = {
  revision,
  head: 'b'.repeat(40),
  base: 'Git index',
  branch: 'fixture',
  files: [{ path: 'fixture.txt', state: 'Modified', hunks: [patch] }],
  omitted: 0,
}

describe('review line anchors', () => {
  it('counts context and two identical lines independently on both sides', () => {
    expect(readReviewHunk(patch).lines.map(row => row.anchor)).toEqual([
      undefined,
      { side: 'old', line: 9 },
      { side: 'old', line: 10 },
      { side: 'new', line: 22 },
      { side: 'new', line: 23 },
      undefined,
    ])
    expect(readReviewHunk(patch).lines.map(row => row.contextLine)).toEqual([
      21,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ])
    expect(reviewFeedbackKey(0, 0)).toBe('0.0')
    expect(reviewFeedbackKey(0, 0, { side: 'old', line: 9 })).not.toBe(
      reviewFeedbackKey(0, 0, { side: 'new', line: 9 }),
    )
  })

  it('allows a zero-count side and a default single-line count', () => {
    expect(readReviewHunk('@@ -0,0 +1 @@\n+fixture\n').lines).toEqual([
      { text: '+fixture', anchor: { side: 'new', line: 1 } },
    ])
  })

  it('refuses inconsistent or malformed hunk coordinates', () => {
    expect(readReviewHunk('@@ -6,3 +6,1 @@\n-old\n+new').lines.every(line => !line.anchor)).toBe(true)
    expect(readReviewHunk('@@ -0 +0 @@\n-old\n+new').lines.every(line => !line.anchor)).toBe(true)
  })

  it('opens only a changed line of the selected file, hunk, side, and revision', () => {
    expect(selectLocalReviewHunk(snapshot, { ...selection, anchor: { side: 'new', line: 23 } })).toMatchObject({
      path: 'fixture.txt',
      anchor: { side: 'new', line: 23 },
    })
    expect(selectLocalReviewHunk(snapshot, { ...selection, anchor: { side: 'new', line: 21 } })).toBeNull()
    expect(selectLocalReviewHunk(snapshot, { ...selection, anchor: { side: 'old', line: 23 } })).toBeNull()
    expect(selectLocalReviewHunk(snapshot, { ...selection, file: 1 })).toBeNull()
    expect(selectLocalReviewHunk(snapshot, { ...selection, hunk: 1 })).toBeNull()
    expect(selectLocalReviewHunk(snapshot, { ...selection, revision: 'c'.repeat(64) })).toBeNull()
    expect(selectLocalReviewHunk(snapshot, selection)).toMatchObject({ path: 'fixture.txt' })
  })
})
