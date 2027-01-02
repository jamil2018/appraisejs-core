'use client'

import { ComposerTextarea } from '@/components/ui/composer-textarea'

import { useActionState, useState } from 'react'

import { Button } from '@/components/ui/button'
import { useReviewDraft } from '@/lib/repository-collaboration/review-drafts'
import { reviewFeedbackKey } from '@/lib/repository-collaboration/review-lines'
import type { LocalReviewSelection } from '@/lib/repository-collaboration/review-text'
import { saveReviewNote } from '@/actions/conversation/review-note-actions'

export function ReviewNoteComposer({
  projectId,
  selection,
  idempotencyKey,
}: {
  projectId: string
  selection: LocalReviewSelection
  idempotencyKey: string
}) {
  const { draft } = useReviewDraft(projectId, selection.mode, selection.revision)
  const feedback = draft.notes[reviewFeedbackKey(selection.file, selection.hunk, selection.anchor)]
  const [edited, setEdited] = useState<string>()
  const [error, submit, pending] = useActionState(saveReviewNote.bind(null, projectId, selection), null)

  return (
    <form action={submit} className="space-y-3">
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      <label className="grid gap-1.5 text-sm">
        <span>Message</span>
        <ComposerTextarea
          name="content"
          className="app-focus block w-full rounded-md border bg-background p-3 data-[pointer-focus]:outline-none"
          rows={4}
          required
          maxLength={8000}
          value={edited ?? feedback ?? ''}
          onChange={event => setEdited(event.target.value)}
        />
      </label>
      {error && (
        <p role="alert" className="text-sm">
          {error}
        </p>
      )}
      <Button type="submit" disabled={pending}>
        Save note in Chat
      </Button>
    </form>
  )
}
