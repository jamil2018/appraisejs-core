'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { continueQualityJourneyManagedAction } from '../quality-journey-managed-progression-actions'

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
  useEffect(() => {
    let active = true
    let inFlight = false
    const wake = async () => {
      if (inFlight || document.visibilityState === 'hidden') return
      inFlight = true
      try {
        const result = await continueQualityJourneyManagedAction({ journeyId, expectedStateHash: stateHash })
        if (active) {
          setError(result.success ? null : (result.error ?? 'Journey continuation needs attention.'))
          const data = result.data as { discoveryCaptureStatus?: string; refreshDesign?: boolean } | undefined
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
  }, [journeyId, stateHash, refresh])
  return error ? (
    <p role="status" className="rounded-lg border border-warning-border bg-warning-surface p-3 text-sm text-warning">
      {error}
    </p>
  ) : null
}
