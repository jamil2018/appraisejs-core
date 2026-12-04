'use client'

import { useEffect } from 'react'

export function ScenarioPreviewFocus({ scenarioId }: { scenarioId: string | undefined }) {
  useEffect(() => {
    const anchor = window.location.hash.slice(1)
    if (scenarioId && anchor === 'scenario-preview') {
      document.getElementById(anchor)?.focus({ preventScroll: true })
    } else if (!scenarioId && anchor.startsWith('scenario-')) {
      document
        .getElementById(anchor)
        ?.querySelector<HTMLElement>('[data-scenario-preview-trigger]')
        ?.focus({ preventScroll: true })
    }
  }, [scenarioId])

  return null
}
