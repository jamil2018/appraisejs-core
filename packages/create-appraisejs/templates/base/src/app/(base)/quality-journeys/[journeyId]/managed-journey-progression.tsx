'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  continueQualityJourneyManagedAction,
  runChatGptJourneyStepAction,
} from '../quality-journey-managed-progression-actions'

/** Reconnect wakes only durable eligible work. Native dispatch remains guarded by the server. */
export function ManagedJourneyProgression({
  journeyId,
  stateHash,
  discoveryCaptureStatus,
}: {
  journeyId: string
  stateHash: string
  discoveryCaptureStatus?: string | null
}) {
  const { refresh } = useRouter()
  const captureStatus = useRef(discoveryCaptureStatus ?? null)
  const refreshedDesign = useRef<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [step, setStep] = useState<string>()
  const [running, setRunning] = useState(false)
  const [failure, setFailure] = useState<string>()
  useEffect(() => {
    if (running || failure) return
    let active = true
    let inFlight = false
    const wake = async () => {
      if (inFlight || document.visibilityState === 'hidden') return
      inFlight = true
      try {
        const result = await continueQualityJourneyManagedAction({ journeyId, expectedStateHash: stateHash })
        if (active) {
          setError(result.success ? null : (result.error ?? 'Journey continuation needs attention.'))
          const data = result.data as
            { discoveryCaptureStatus?: string; refreshDesign?: boolean; chatGptStep?: string } | undefined
          setStep(result.success ? data?.chatGptStep : undefined)
          if (result.success && data?.refreshDesign && refreshedDesign.current !== stateHash) {
            refreshedDesign.current = stateHash
            refresh()
            return
          }
          const status = data?.discoveryCaptureStatus
          if (
            result.success &&
            status &&
            status !== captureStatus.current &&
            (status !== 'INACTIVE' || captureStatus.current)
          ) {
            captureStatus.current = status
            refresh()
          }
        }
      } catch {
        if (active) setError('Journey connection interrupted. Reconnect to inspect current work.')
      } finally {
        inFlight = false
      }
    }
    void wake()
    // Browser evidence and completed roles can change without changing the lifecycle hash.
    const timer = window.setInterval(() => void wake(), 10_000)
    const onVisible = () => void wake()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onVisible)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onVisible)
    }
  }, [journeyId, stateHash, refresh, running, failure])

  async function runStep() {
    if (!step || running) return
    setRunning(true)
    try {
      const result = await runChatGptJourneyStepAction({ journeyId, expectedStateHash: stateHash, step })
      if (!result.success) setFailure(result.error ?? 'Reload to check this step before continuing.')
    } catch {
      setFailure('The response was interrupted. Reload to check this step before continuing.')
    } finally {
      setStep(undefined)
      setRunning(false)
      refresh()
    }
  }

  const message = failure ?? error
  if (step && !message)
    return (
      <div className="space-y-2">
        <Button disabled={running} onClick={runStep}>
          {running ? 'Waiting for ChatGPT…' : step + ' with ChatGPT'}
        </Button>
        <p className="text-sm text-muted-foreground">
          Uses your ChatGPT plan for this step only. Further requests and retries require another click.
        </p>
      </div>
    )
  return message ? (
    <p role="status" className="rounded-lg border border-warning-border bg-warning-surface p-3 text-sm text-warning">
      {message}
    </p>
  ) : null
}
