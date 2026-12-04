'use client'

import { useActionState } from 'react'
import { Button } from '@/components/ui/button'

export type PublicationState =
  { outcome: 'idle' } | { outcome: 'refused' } | { outcome: 'PUBLISHED'; receiptId: string; testCaseId: string }

export function FixturePublicationControl({
  publish,
}: {
  publish: (previous: PublicationState) => Promise<PublicationState>
}) {
  const [publication, submit, pending] = useActionState(publish, { outcome: 'idle' })
  return (
    <form action={submit} aria-label="Fixture publication">
      <p>Review the saved receipt navigation and exact title check for this suite.</p>
      <Button type="submit" disabled={pending}>
        Publish exact draft
      </Button>
      {publication.outcome === 'refused' && <p role="alert">Fixture publication refused</p>}
      {publication.outcome === 'PUBLISHED' && <output>Published receipt {publication.receiptId}</output>}
    </form>
  )
}
