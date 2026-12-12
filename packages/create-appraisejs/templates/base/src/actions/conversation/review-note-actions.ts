'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { z } from 'zod'

import { requireActiveProjectForMutation } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { reviewLineLabel } from '@/lib/repository-collaboration/review-lines'
import {
  localReviewSelection,
  selectLocalReviewHunk,
  type LocalReviewSelection,
} from '@/lib/repository-collaboration/review-text'
import { saveLocalReviewConversation } from '@/services/conversation/conversation-service'
import { readLocalCodeReview } from '@/services/github-setup/local-code-review'

const note = z.object({ content: z.string().trim().min(1).max(8000), idempotencyKey: z.string().uuid() })

async function save(
  projectId: string,
  selection: LocalReviewSelection,
  { content, idempotencyKey }: z.infer<typeof note>,
) {
  const project = await requireActiveProjectForMutation(projectId)
  const snapshot = await readLocalCodeReview(project, selection.mode)
  const hunk = selectLocalReviewHunk(snapshot, selection)
  if (!hunk) return null
  const target = hunk.anchor ? reviewLineLabel(hunk.anchor) + ' · ' + hunk.header : hunk.header
  return saveLocalReviewConversation({
    targetProjectId: project.id,
    idempotencyKey,
    content,
    selection,
    receipt:
      'Saved review notes for ' +
      hunk.path +
      ' at ' +
      hunk.head +
      ' (' +
      target +
      ').\nReview revision ' +
      selection.revision +
      ' (' +
      selection.mode +
      ').',
  })
}

function parseReviewNote(selection: unknown, data: FormData) {
  const scope = localReviewSelection.safeParse(selection)
  const payload = note.safeParse({ content: data.get('content'), idempotencyKey: data.get('idempotencyKey') })
  return scope.success && payload.success ? { selection: scope.data, note: payload.data } : null
}

export async function saveReviewNote(projectId: string, selection: unknown, _previous: string | null, data: FormData) {
  const input = parseReviewNote(selection, data)
  if (!input) return 'Enter a review note and reopen the selected change if needed.'
  const saved = await save(projectId, input.selection, input.note).then(
    turn => ({ turn }),
    () => null,
  )
  if (!saved) return 'This review note could not be saved for the active project.'
  if (!saved.turn) return 'The checkout changed. Return to Changes and reopen the review draft.'
  revalidatePath('/conversations')
  redirect(withProjectScope('/conversations/' + saved.turn.conversation.id, projectId))
}
