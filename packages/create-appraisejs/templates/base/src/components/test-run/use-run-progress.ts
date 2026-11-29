'use client'

import { useEffect, useState } from 'react'

import type { RunProgress } from '@/lib/test-run/run-progress'

export function useRunProgress(runId: string, projectId: string, caseId?: string) {
  const [progress, setProgress] = useState<RunProgress | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let timeout: number | undefined
    const query = new URLSearchParams({ targetProjectId: projectId })
    if (caseId) query.set('case', caseId)

    async function refresh() {
      try {
        const response = await fetch(`/api/test-runs/${encodeURIComponent(runId)}/progress?${query}`, {
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!response.ok) {
          if (!controller.signal.aborted) setUnavailable(true)
          if (response.status >= 500) schedule()
          return
        }
        const next = (await response.json()) as RunProgress
        if (controller.signal.aborted) return
        setProgress(next)
        setUnavailable(false)
        if (next.status !== 'COMPLETED' && next.status !== 'CANCELLED') schedule()
      } catch {
        if (!controller.signal.aborted) {
          setUnavailable(true)
          schedule()
        }
      }
    }

    function schedule() {
      if (!controller.signal.aborted) timeout = window.setTimeout(refresh, 1600)
    }

    void refresh()
    return () => {
      controller.abort()
      window.clearTimeout(timeout)
    }
  }, [caseId, projectId, retry, runId])

  return { progress, unavailable, refresh: () => setRetry(current => current + 1) }
}
