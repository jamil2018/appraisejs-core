'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import {
  managedWorkerProviderLabels,
  type ManagedWorkerProvider,
} from '@/lib/quality-journey/managed-worker-preferences'
import { createQualityJourneyDiscoveryCorrectionAction } from '../quality-journey-managed-discovery-actions'

export function ManagedDiscoveryControl(props: {
  journeyId: string
  stateHash: string
  enabled: boolean
  unifiedDesign?: boolean
  provider?: ManagedWorkerProvider
  scoutAccepted?: boolean
  resourceAccepted?: boolean
  resourceAttemptId?: string
  correctionReady?: boolean
}) {
  return (
    <div className="space-y-3">
      {props.correctionReady ? (
        <DiscoveryCorrectionControl {...props} />
      ) : (
        <>
          {!props.scoutAccepted ? <DiscoveryCorrectionControl {...props} role="SCOUT" /> : null}
          {!props.resourceAccepted ? <DiscoveryCorrectionControl {...props} role="RESOURCE_EXPLORER" /> : null}
        </>
      )}
      {!props.enabled ? (
        <p className="text-sm text-muted-foreground">
          {managedWorkerProviderLabels[props.provider ?? 'CODEX']} is unavailable for this step. Check assistant setup
          on the Journey page.
        </p>
      ) : null}
    </div>
  )
}

function DiscoveryCorrectionControl({
  journeyId,
  stateHash,
  enabled,
  correctionReady,
  unifiedDesign,
  resourceAttemptId,
  role = 'RESOURCE_EXPLORER',
}: {
  journeyId: string
  stateHash: string
  enabled: boolean
  resourceAttemptId?: string
  correctionReady?: boolean
  unifiedDesign?: boolean
  role?: 'SCOUT' | 'RESOURCE_EXPLORER'
}) {
  const resourcesOnly = role === 'RESOURCE_EXPLORER' && !correctionReady && resourceAttemptId
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [message, setMessage] = useState<string | null>(null)
  return (
    <div className="space-y-2">
      <Button
        variant="outline"
        disabled={!enabled || pending}
        onClick={() =>
          startTransition(async () => {
            try {
              const result = await createQualityJourneyDiscoveryCorrectionAction({
                journeyId,
                expectedStateHash: stateHash,
                ...(correctionReady ? {} : { role }),
                ...(resourcesOnly ? { resourceAttemptId } : {}),
              })
              setMessage(
                result.success
                  ? unifiedDesign
                    ? 'Scenario design is resuming.'
                    : 'Inspection is resuming in this Journey.'
                  : (result.error ??
                      (unifiedDesign ? 'Scenario design could not resume.' : 'Inspection could not resume.')),
              )
            } catch {
              setMessage('The correction response was interrupted. Reload to inspect the assignment before continuing.')
            }
            router.refresh()
          })
        }
      >
        {resourcesOnly
          ? pending
            ? 'Retrying resource review…'
            : 'Retry resource review'
          : pending
            ? 'Retrying inspection…'
            : 'Retry inspection'}
      </Button>
      <p className="text-sm text-muted-foreground">
        {resourcesOnly
          ? 'Review project resources again using the saved page evidence and approved criteria.'
          : 'Collect fresh page evidence and retry this stage. Your answers and approved criteria stay in this Journey.'}
      </p>
      {message ? (
        <p role="status" className="text-sm">
          {message}
        </p>
      ) : null}
    </div>
  )
}
