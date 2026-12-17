'use client'

import { useEffect } from 'react'

export function ScenarioPreviewFocus({ scenarioId }: { scenarioId: string | undefined }) {
  useEffect(() => {
    const anchor = window.location.hash.slice(1)
    if (scenarioId && anchor === 'scenario-preview') {
      // A native fragment navigation may focus the panel before hydration.
      // Preserve keyboard navigation that has already moved into its controls.
      const preview = document.getElementById(anchor)
      if (preview && !preview.contains(document.activeElement)) preview.focus({ preventScroll: true })
    } else if (!scenarioId && anchor.startsWith('scenario-')) {
      document
        .getElementById(anchor)
        ?.querySelector<HTMLElement>('[data-scenario-preview-trigger]')
        ?.focus({ preventScroll: true })
    }
  }, [scenarioId])

  return null
}
