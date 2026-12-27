'use client'

import { useEffect, useState } from 'react'

import type { RunProgress } from '@/lib/test-run/run-progress'

/** `pageStatus` is the status shown elsewhere on the page; a change there reads progress again at once. */
export function useRunProgress(runId: string, projectId: string, caseId?: string, pageStatus?: string) {
  const [progress, setProgress] = useState<RunProgress | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    let disposed = false
    let timeout: number | undefined
    const query = new URLSearchParams({ targetProjectId: projectId })
    if (caseId) query.set('case', caseId)

    async function refresh() {
      try {
        const response = await fetch(`/api/test-runs/${encodeURIComponent(runId)}/progress?${query}`, {
          cache: 'no-store',
        })
        if (disposed) return
        if (!response.ok) {
          setUnavailable(true)
          if (response.status >= 500) schedule()
          return
        }
        const next = (await response.json()) as RunProgress
        if (disposed) return
        setProgress(next)
        setUnavailable(false)
        if (next.status !== 'COMPLETED' && next.status !== 'CANCELLED') schedule()
      } catch {
        if (!disposed) {
          setUnavailable(true)
          schedule()
        }
      }
    }

    function schedule() {
      timeout = window.setTimeout(refresh, 1600)
    }

    void refresh()
    return () => {
      // Let an in-flight read settle so effect cleanup cannot surface an AbortError.
      disposed = true
      window.clearTimeout(timeout)
    }
  }, [caseId, pageStatus, projectId, retry, runId])

  return { progress, unavailable, refresh: () => setRetry(current => current + 1) }
}
