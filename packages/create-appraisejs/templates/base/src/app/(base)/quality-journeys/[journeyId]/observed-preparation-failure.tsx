'use client'

import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { useJourneyStatusObservationContext } from './journey-status-observation'
import { PreparationFailureNotice } from './preparation-failure-notice'

export function ObservedPreparationFailure() {
  const { snapshot, isOutdated } = useJourneyStatusObservationContext()
  const { refresh } = useRouter()
  const observed =
    !isOutdated && snapshot?.lifecycle.stage === 'AUTOMATION' ? snapshot.activity?.preparationFailure : null
  if (!observed) return null
  return (
    <PreparationFailureNotice failure={observed} projectId={snapshot?.targetProjectId} journeyId={snapshot?.journeyId}>
      <Button size="sm" variant="outline" onClick={() => refresh()}>
        Check recovery options
      </Button>
    </PreparationFailureNotice>
  )
}
