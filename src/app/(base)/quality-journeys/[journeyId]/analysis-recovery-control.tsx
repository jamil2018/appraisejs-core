'use client'

import { JourneySignIn } from './journey-sign-in'
import { useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import {
  readJourneyAnalysisRecovery,
  resumeJourneyAnalysis,
  type AnalysisRecoveryChoice,
} from '../quality-journey-analysis-recovery-actions'
import { useJourneyStatusObservationContext } from './journey-status-observation'

export function AnalysisRecoveryControl({ journeyId }: { journeyId: string }) {
  const { snapshot } = useJourneyStatusObservationContext()
  const activity = snapshot?.activity
  const hash = snapshot?.lifecycle.stateHash
  const stalledAttempt = activity?.role === 'REQUIREMENT_ANALYZER' && activity.needsRecovery ? activity.id : null
  const checkRecovery =
    snapshot?.lifecycle.status === 'ACTIVE' &&
    ['ANALYSIS', 'ANALYSIS_REVIEW'].includes(snapshot.lifecycle.stage) &&
    (Boolean(stalledAttempt) || (!activity && snapshot.runtimeStatus === 'RECOVERY'))
  if (!checkRecovery || !hash) return null
  return (
    <RecoveryButton
      key={JSON.stringify([journeyId, hash, stalledAttempt])}
      journeyId={journeyId}
      hash={hash}
      stalledAttempt={stalledAttempt}
      signIn={activity?.browserIssue === 'SIGN_IN_REQUIRED'}
    />
  )
}

function RecoveryButton({
  journeyId,
  hash,
  stalledAttempt,
  signIn,
}: {
  journeyId: string
  hash: string
  stalledAttempt: string | null
  signIn: boolean
}) {
  const [choice, setChoice] = useState<AnalysisRecoveryChoice | null>(null)
  const [message, setMessage] = useState('')
  const [request, setRequest] = useState(0)
  const [pending, startTransition] = useTransition()
  const router = useRouter()
  useEffect(() => {
    let active = true

    readJourneyAnalysisRecovery({ journeyId, expectedStateHash: hash })
      .then(option => {
        if (active && option && (!stalledAttempt || option.attemptId === stalledAttempt)) setChoice(option)
      })
      .catch(() => {
        if (active) setMessage('Couldn’t check recovery options. Refresh to try again.')
      })
    return () => {
      active = false
    }
  }, [stalledAttempt, hash, journeyId, request])
  const recover = () =>
    startTransition(async () => {
      if (!choice) return
      setMessage('')
      try {
        const result = await resumeJourneyAnalysis({ journeyId, expectedStateHash: hash, recovery: choice })
        if (!result.success)
          setMessage(('error' in result && result.error) || 'The journey changed. Check its current status.')
      } catch {
        setMessage('Connection interrupted. Check the journey status before retrying.')
      }
      setChoice(null)
      setRequest(n => n + 1)
      router.refresh()
    })
  return (
    <>
      {choice && (!stalledAttempt || choice.attemptId === stalledAttempt) && (
        <div className="space-y-2">
          {choice.kind === 'interrupted' && (
            <p className="text-sm text-muted-foreground">
              ChatGPT disconnected before confirming a reply. The earlier request will stay marked unknown. Both
              requests may count toward usage.
            </p>
          )}
          {choice.kind === 'environment' && (
            <p className="text-sm text-muted-foreground">
              Appraise can link the selected environment to the saved criteria without asking the agent again.
            </p>
          )}
          {choice.kind === 'collision' && (
            <p className="text-sm text-muted-foreground">
              These criteria used a revision ID that was already taken. Appraise can save them with a new ID and keep
              your answers without asking the agent again.
            </p>
          )}
          {signIn && choice.kind === 'browser' ? (
            <JourneySignIn
              journeyId={journeyId}
              hash={hash}
              attemptId={choice.attemptId}
              failureHash={choice.failureHash}
              disabled={pending}
              resume={recover}
            />
          ) : (
            <Button onClick={recover} disabled={pending}>
              {choice.kind === 'browser'
                ? pending
                  ? 'Retrying…'
                  : 'Retry browser exploration'
                : pending
                  ? 'Resuming…'
                  : choice.kind === 'interrupted'
                    ? 'Start new analysis request'
                    : choice.kind === 'replacement'
                      ? 'Resume criteria revision'
                      : 'Finish saving criteria'}
            </Button>
          )}
        </div>
      )}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </>
  )
}
