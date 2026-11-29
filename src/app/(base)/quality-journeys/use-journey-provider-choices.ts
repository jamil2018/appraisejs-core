'use client'

import { useEffect, useState } from 'react'

import type { JourneyProviderChoices, JourneyProviderChoiceScope } from '@/lib/quality-journey/journey-provider-choices'

export function useJourneyProviderChoices(
  initial: JourneyProviderChoices | undefined,
  scope: JourneyProviderChoiceScope,
  { keepFresh = false }: { keepFresh?: boolean } = {},
) {
  const { targetProjectId, returnTo } = scope
  const [update, setUpdate] = useState<{
    initial: JourneyProviderChoices
    projectId: string
    returnTo?: string
    choices: JourneyProviderChoices
  }>()
  const choices =
    update && update.initial === initial && update.projectId === targetProjectId && update.returnTo === returnTo
      ? update.choices
      : initial

  useEffect(() => {
    if (!initial || (!initial.refreshing && !keepFresh)) return
    const snapshot = initial
    const controller = new AbortController()
    const params = new URLSearchParams({ project: targetProjectId })
    if (returnTo) params.set('returnTo', returnTo)
    const stopAt = Date.now() + 120_000
    let payload = JSON.stringify(snapshot)
    let refreshing = snapshot.refreshing
    let refreshDelay = 1_000
    let pending = false
    let stopped = false
    let timer: number | undefined

    function schedule(delay: number) {
      if (keepFresh && document.hidden) return
      timer = window.setTimeout(poll, delay)
    }

    async function poll() {
      if (pending || stopped || (keepFresh && document.hidden)) return
      pending = true
      try {
        const response = await fetch(`/api/quality-journeys/provider-choices?${params}`, {
          cache: 'no-store',
          signal: controller.signal,
        })
        if (response.ok) {
          const nextPayload = await response.text()
          if (controller.signal.aborted) return
          if (nextPayload !== payload) {
            const choices: JourneyProviderChoices = JSON.parse(nextPayload)
            payload = nextPayload
            refreshing = choices.refreshing
            setUpdate({ choices, initial: snapshot, projectId: targetProjectId, returnTo })
          }
        } else if (response.status < 500) {
          stopped = true
          return
        }
      } catch {
        // Keep the last snapshot through transient failures.
      } finally {
        pending = false
      }

      if (controller.signal.aborted || (!keepFresh && (!refreshing || Date.now() >= stopAt))) return
      refreshDelay = refreshing ? Math.min(4_000, refreshDelay * 2) : 1_000
      schedule(refreshing ? refreshDelay : 5_000)
    }

    function resumeWhenVisible() {
      window.clearTimeout(timer)
      if (!document.hidden) void poll()
    }

    schedule(refreshing ? refreshDelay : 5_000)
    if (keepFresh) {
      document.addEventListener('visibilitychange', resumeWhenVisible)
      window.addEventListener('focus', resumeWhenVisible)
    }
    return () => {
      window.clearTimeout(timer)
      controller.abort()
      document.removeEventListener('visibilitychange', resumeWhenVisible)
      window.removeEventListener('focus', resumeWhenVisible)
    }
  }, [initial, targetProjectId, returnTo, keepFresh])

  return choices
}
