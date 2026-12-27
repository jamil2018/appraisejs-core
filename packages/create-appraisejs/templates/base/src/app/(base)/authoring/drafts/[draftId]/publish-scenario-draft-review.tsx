'use client'

import { useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { publishReviewedScenarioDraft } from '@/actions/authoring/authoring-actions'

type Selection = Readonly<{ projectId: string; draftId: string; draftVersion: number; suiteId: string }>

export function PublishScenarioDraftReview({
  selection,
  reviewHash,
  canPublish,
}: {
  selection: Selection
  reviewHash: string
  canPublish: boolean
}) {
  const { refresh } = useRouter()
  const requestId = useRef<string | undefined>(undefined)
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState('')

  function publish() {
    startTransition(async () => {
      setError('')
      const result = await publishReviewedScenarioDraft({
        ...selection,
        reviewHash,
        requestId: (requestId.current ??= crypto.randomUUID()),
      }).catch(() => ({ error: 'Could not confirm publication. Refresh this review before retrying.' }))
      if ('error' in result) return setError(result.error)
      refresh()
    })
  }

  return (
    <section aria-label="Publish saved scenario" className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Publication saves this reviewed version to its suite. It does not start a test run.
      </p>
      {!canPublish && (
        <p role="status" className="text-sm">
          Add and save at least one ready step before publishing.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={pending || !canPublish} onClick={publish}>
          {pending ? 'Publishing…' : 'Publish to suite'}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => {
            setError('')
            requestId.current = undefined
            refresh()
          }}
        >
          Refresh review
        </Button>
      </div>
    </section>
  )
}
