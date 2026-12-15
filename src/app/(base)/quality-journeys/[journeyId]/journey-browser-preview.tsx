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
  const [frame, setFrame] = useState<Awaited<ReturnType<typeof readJourneyBrowserPreviewAction>>>(null)
  useEffect(() => {
    let active = true
    let inFlight = false
    const read = async () => {
      if (document.visibilityState !== 'visible' || inFlight) return
      inFlight = true
      try {
        const preview = await readJourneyBrowserPreviewAction({ journeyId, projectId, discoveryRevisionId })
        if (active) setFrame(preview)
      } catch {
        if (active) setFrame(null)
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
  if (!frame && !inspecting) return null
  return (
    <aside aria-label="Journey browser preview" className="journey-chat-surface ml-auto w-full max-w-xs space-y-2 p-3">
      <p className="text-xs font-medium text-muted-foreground">Browser preview</p>
      {frame ? (
        <>
          <Image
            src={`data:image/jpeg;base64,${frame.image}`}
            alt="The page Appraise is inspecting"
            width={640}
            height={400}
            unoptimized
            className="h-auto w-full rounded-lg"
          />
          {frame.blocked > 0 && (
            <p className="text-xs text-muted-foreground">
              Appraise blocked {frame.blocked === 1 ? 'one request' : `${frame.blocked} requests`} outside this
              inspection’s permissions.
            </p>
          )}
          {frame.unavailable > 0 && (
            <p className="text-xs text-muted-foreground">
              The site returned an error for {frame.unavailable === 1 ? 'one request' : `${frame.unavailable} requests`}
              .
            </p>
          )}
          {frame.stillLoading && (
            <p className="text-xs text-muted-foreground">The page was still loading when this preview was taken.</p>
          )}
        </>
      ) : (
        <p role="status" className="text-sm text-muted-foreground">
          Opening the page…
        </p>
      )}
    </aside>
  )
}
