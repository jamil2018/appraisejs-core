import { randomUUID } from 'node:crypto'

import Link from 'next/link'
import { z } from 'zod'

import { requireActiveProject } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { reviewLineAnchor, reviewLineLabel } from '@/lib/repository-collaboration/review-lines'
import { localReviewSelection, selectLocalReviewHunk } from '@/lib/repository-collaboration/review-text'
import { readLocalCodeReview } from '@/services/github-setup/local-code-review'

import { ReviewNoteComposer } from './review-note-composer'

type Query = Record<string, unknown>

const querySchema = localReviewSelection.extend({
  file: z
    .string()
    .regex(/^(?:0|[1-9]\d{0,2})$/)
    .transform(Number)
    .pipe(localReviewSelection.shape.file),
  hunk: z
    .string()
    .regex(/^(?:0|[1-9]\d{0,2})$/)
    .transform(Number)
    .pipe(localReviewSelection.shape.hunk),
})

const queryAnchor = z.union([
  z.object({ side: z.undefined(), line: z.undefined() }).transform(() => undefined),
  z.object({
    side: reviewLineAnchor.shape.side,
    line: z
      .string()
      .regex(/^[1-9]\d{0,8}$/)
      .transform(Number)
      .pipe(reviewLineAnchor.shape.line),
  }),
])

function readSelection(query: Query, projectId: string) {
  if (query.project !== projectId) return null
  const anchor = queryAnchor.safeParse(query)
  if (!anchor.success) return null
  const selection = querySchema.safeParse({
    mode: query.review,
    revision: query.revision,
    file: query.file,
    hunk: query.hunk,
    anchor: anchor.data,
  })
  return selection.success ? selection.data : null
}

async function resolveDraft(query: Query) {
  const project = await requireActiveProject(typeof query.project === 'string' ? query.project : undefined)
  const selection = readSelection(query, project.id)
  if (!selection) return { project, review: null }
  const snapshot = await readLocalCodeReview(project, selection.mode)
  const hunk = selectLocalReviewHunk(snapshot, selection)
  return { project, review: hunk ? { selection, hunk } : null }
}

export async function ReviewChatDraft({ query }: { query: Query }) {
  const { project, review } = await resolveDraft(query)
  const changes = withProjectScope('/collaboration/changes?view=' + (review?.selection.mode ?? 'working'), project.id)
  return (
    <section className="mx-auto max-w-3xl space-y-4">
      <Link className="app-focus text-sm text-primary underline" href={changes}>
        Back to Changes
      </Link>
      <h1 className="text-2xl font-semibold">Save a review note in Chat</h1>
      {review ? (
        <>
          <p className="break-words text-sm">
            {review.hunk.path} · {review.hunk.anchor ? reviewLineLabel(review.hunk.anchor) : review.hunk.header}
          </p>
          <p className="text-sm text-muted-foreground">
            Edit the selected feedback before saving it as a local Chat note.
          </p>
          <ReviewNoteComposer
            key={JSON.stringify([project.id, review.selection])}
            projectId={project.id}
            selection={review.selection}
            idempotencyKey={randomUUID()}
          />
        </>
      ) : (
        <p role="status">This review link is stale or unavailable for this project.</p>
      )}
    </section>
  )
}
