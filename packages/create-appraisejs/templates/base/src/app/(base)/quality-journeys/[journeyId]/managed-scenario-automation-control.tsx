'use client'

import { useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import {
  managedWorkerProviderLabels,
  type ManagedWorkerProvider,
} from '@/lib/quality-journey/managed-worker-preferences'
import {
  startQualityJourneyManagedScenarioAutomationAction,
  recoverQualityJourneyManagedScenarioAutomationAction,
  requestQualityJourneyManagedScenarioCorrectionAction,
} from '../quality-journey-managed-scenario-automation-actions'

function ManagedScenarioAutomationControlContent({
  journeyId,
  stateHash,
  enabled,
  provider = 'CODEX',
  role,
  recovery,
  correction,
}: {
  journeyId: string
  stateHash: string
  enabled: boolean
  provider?: ManagedWorkerProvider
  role: 'TEST_SCENARIO_DESIGNER' | 'AUTOMATOR'
  recovery?: { attemptId: string; candidateHash: string; detail: string } | null
  correction?: {
    attemptId: string
    failureHash: string
    detail: string
    interrupted?: boolean
    limitReached?: boolean
  } | null
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [message, setMessage] = useState<string | null>(null)
  const consumed = useRef(false)
  const [submitted, setSubmitted] = useState(false)
  const retry = correction?.interrupted
  if (correction?.limitReached) {
    return (
      <div className="space-y-2 text-sm text-muted-foreground">
        <p>
          This design assignment has used its available attempts. Appraise cannot create another corrected design
          request from it.
        </p>
        <p>{correction.detail}</p>
      </div>
    )
  }
  return (
    <div className="space-y-2">
      <Button
        disabled={!enabled || pending || submitted}
        onClick={() => {
          if (consumed.current) return
          consumed.current = true
          setSubmitted(true)
          startTransition(async () => {
            try {
              const result = correction
                ? await requestQualityJourneyManagedScenarioCorrectionAction({
                    journeyId,
                    expectedStateHash: stateHash,
                    attemptId: correction.attemptId,
                    expectedFailureHash: correction.failureHash,
                  })
                : recovery
                  ? await recoverQualityJourneyManagedScenarioAutomationAction({
                      journeyId,
                      role,
                      expectedStateHash: stateHash,
                      attemptId: recovery.attemptId,
                      candidateHash: recovery.candidateHash,
                    })
                  : await startQualityJourneyManagedScenarioAutomationAction({
                      journeyId,
                      role,
                      expectedStateHash: stateHash,
                    })
              setMessage(
                result.success && correction
                  ? 'A new design request is queued. Your approvals and inspection are saved.'
                  : result.success
                    ? role === 'TEST_SCENARIO_DESIGNER'
                      ? 'Scenarios received. Review and approve the exact scenarios below.'
                      : 'Tests prepared. Review preparation and execution consent below.'
                    : (result.error ?? 'Preparation needs recovery. Reload to inspect its current state.'),
              )
            } catch {
              setMessage(
                'The preparation response was interrupted. Reload to inspect its current state before taking further action.',
              )
            }
            router.refresh()
          })
        }}
      >
        {pending
          ? retry
            ? 'Requesting design…'
            : 'Preparing…'
          : retry
            ? 'Retry design'
            : correction
              ? 'Create corrected design assignment'
              : recovery
                ? role === 'AUTOMATOR'
                  ? 'Retry preparation'
                  : 'Recover retained proposal'
                : role === 'TEST_SCENARIO_DESIGNER'
                  ? `Design scenarios with local ${managedWorkerProviderLabels[provider]}`
                  : `Prepare approved tests with local ${managedWorkerProviderLabels[provider]}`}
      </Button>
      {correction ? (
        <p className="text-sm text-muted-foreground">
          {correction.detail}
          {!retry && ' The new design request uses your existing inspection.'}
        </p>
      ) : null}
      {recovery ? (
        <p className="text-sm text-muted-foreground">
          {recovery.detail} Recovery uses the retained proposal without another {managedWorkerProviderLabels[provider]}{' '}
          request.
        </p>
      ) : null}
      {!enabled ? (
        <p className="text-sm text-muted-foreground">
          This assistant is unavailable for this step. Check assistant setup on the Journey page.
        </p>
      ) : null}
      {!retry && (
        <p className="text-sm text-muted-foreground">
          Scenarios require your approval. Prepared tests still require execution consent.
        </p>
      )}
      {message ? (
        <p role="status" className="text-sm">
          {message}
        </p>
      ) : null}
    </div>
  )
}

export function ManagedScenarioAutomationControl(props: Parameters<typeof ManagedScenarioAutomationControlContent>[0]) {
  return (
    <ManagedScenarioAutomationControlContent
      key={`${props.journeyId}:${props.role}:${props.correction?.failureHash ?? props.recovery?.candidateHash ?? 'start'}`}
      {...props}
    />
  )
}
