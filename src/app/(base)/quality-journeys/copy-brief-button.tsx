'use client'

import { Copy } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useTransition } from 'react'

import { Button } from '@/components/ui/button'
import { toast } from '@/hooks/use-toast'
import { copyQualityJourneyBriefToDraftAction } from './quality-journey-actions'

export function CopyBriefButton({ journeyId, projectId }: { journeyId: string; projectId: string }) {
  const { push } = useRouter()
  const [isPending, startTransition] = useTransition()
  return (
    <Button
      className="relative z-20"
      disabled={isPending}
      onClick={() =>
        startTransition(async () => {
          const response = await copyQualityJourneyBriefToDraftAction({
            journeyId,
            idempotencyKey: `copy-brief:${crypto.randomUUID()}`,
          }).catch(() => undefined)
          const draft =
            response?.success && response.data && typeof response.data === 'object' && 'draft' in response.data
              ? response.data.draft
              : null
          if (!draft || typeof draft !== 'object' || !('id' in draft) || typeof draft.id !== 'string') {
            toast({
              title: 'Couldn’t copy the brief',
              description: 'Try again from the original Journey.',
              variant: 'destructive',
            })
            return
          }
          toast({ title: 'Brief copied to a new draft' })
          push(`/quality-journeys/drafts/${draft.id}?project=${encodeURIComponent(projectId)}`)
        })
      }
      size="sm"
      type="button"
      variant="outline"
    >
      {isPending ? (
        'Copying brief…'
      ) : (
        <>
          <Copy aria-hidden="true" className="size-3.5" /> Copy brief
        </>
      )}
    </Button>
  )
}
