'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { retryJourneyRequest } from '../quality-journey-request-retry-actions'
import { useJourneyStatusObservationContext } from './journey-status-observation'

export function RequestRetryControl({ journeyId }: { journeyId: string }) {
  const { snapshot } = useJourneyStatusObservationContext()
  const [message, setMessage] = useState('')
  const [sent, setSent] = useState('')
  const [pending, startTransition] = useTransition()
  const router = useRouter()
  const activity = snapshot?.activity
  const failureHash = activity?.needsRecovery ? activity.providerRetryHash : undefined
  if (!snapshot || snapshot.lifecycle.status !== 'ACTIVE' || !activity || !failureHash) return null
  // The same refusal can repeat, so the send time tells one failure from the next.
  const failure = activity.id + activity.startedAt
  const retry = () =>
    startTransition(async () => {
      setMessage('')
      try {
        const result = await retryJourneyRequest({
          journeyId,
          expectedStateHash: snapshot.lifecycle.stateHash,
          attemptId: activity.id,
          failureHash,
        })
        if (result.success) setSent(failure)
        else setMessage(result.error ?? 'The Journey changed. Check its current status.')
      } catch {
        setMessage('Connection interrupted. Check the Journey status before trying again.')
      }
      router.refresh()
    })
  return (
    <div className="space-y-2">
      <Button onClick={retry} disabled={pending || sent === failure}>
        {pending || sent === failure ? 'Trying again…' : 'Try again'}
      </Button>
      <p className="text-sm text-muted-foreground">
        Appraise sends this step to ChatGPT again. Your brief, answers and approvals are saved.
      </p>
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </div>
  )
}
