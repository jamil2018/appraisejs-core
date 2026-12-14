'use client'

import Image from 'next/image'
import { useEffect, useState } from 'react'
import { readJourneyBrowserPreviewAction } from '../quality-journey-discovery-browser-actions'

export function JourneyBrowserPreview({
  journeyId,
  projectId,
  discoveryRevisionId,
  inspecting,
}: {
  journeyId: string
  projectId: string
  discoveryRevisionId: string
  inspecting: boolean
}) {
  const [image, setImage] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    let inFlight = false
    const read = async () => {
      if (document.visibilityState !== 'visible' || inFlight) return
      inFlight = true
      try {
        const preview = await readJourneyBrowserPreviewAction({ journeyId, projectId, discoveryRevisionId })
        if (active) setImage(preview)
      } catch {
        if (active) setImage(null)
      } finally {
        inFlight = false
      }
    }
    void read()
    const poll = window.setInterval(() => void read(), 2_000)
    return () => {
      active = false
      window.clearInterval(poll)
    }
  }, [journeyId, projectId, discoveryRevisionId])
  if (!image && !inspecting) return null
  return (
    <aside aria-label="Journey browser preview" className="journey-chat-surface ml-auto w-full max-w-xs space-y-2 p-3">
      <p className="text-xs font-medium text-muted-foreground">Browser preview</p>
      {image ? (
        <>
          <Image
            src={`data:image/jpeg;base64,${image}`}
            alt="The page Appraise is inspecting"
            width={640}
            height={400}
            unoptimized
            className="h-auto w-full rounded-lg"
          />
          <p className="text-xs text-muted-foreground">
            External assets and API calls may be blocked during inspection.
          </p>
        </>
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          Opening the page…
        </p>
      )}
    </aside>
  )
}
