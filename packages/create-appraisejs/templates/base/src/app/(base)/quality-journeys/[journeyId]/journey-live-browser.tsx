'use client'

import Image from 'next/image'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { JourneyLiveView } from '@/services/coordinator/journey-live-view'

const liveDelay = 400
const idleDelay = 1500

/** What the agent's browser shows right now, with the elements it is looking at outlined. */
export function JourneyLiveBrowser({ journeyId, projectId }: { journeyId: string; projectId: string }) {
  const [view, setView] = useState<JourneyLiveView | null>(null)
  const [showPersonal, setShowPersonal] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    let latest: JourneyLiveView | null = null
    const url = `/quality-journeys/${encodeURIComponent(journeyId)}/live-browser?project=${encodeURIComponent(projectId)}`
    async function read() {
      if (document.visibilityState === 'visible') {
        try {
          const query = `&after=${latest?.image ? latest.sequence : 0}${showPersonal ? '&show=personal' : ''}`
          const response = await fetch(url + query, { cache: 'no-store', signal: controller.signal })
          const next: JourneyLiveView | null = response.ok ? await response.json() : null
          if (controller.signal.aborted) return
          // An unchanged picture is not sent again.
          latest = next && next.sequence === latest?.sequence ? latest : next
        } catch {
          if (controller.signal.aborted) return
          latest = null
        }
        setView(latest)
      }
      timer = window.setTimeout(() => void read(), latest ? liveDelay : idleDelay)
    }
    void read()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [journeyId, projectId, showPersonal])
  if (!view) return null
  return (
    <figure aria-label="Live browser" className="overflow-hidden rounded-xl border bg-card">
      <figcaption className="flex items-center gap-2 border-b px-3 py-2 text-xs text-muted-foreground">
        <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${view.live ? 'bg-success' : 'bg-muted'}`} />
        <span className="min-w-0 truncate">{view.path}</span>
      </figcaption>
      {view.image ? (
        <div className="relative">
          <Image
            src={`data:image/jpeg;base64,${view.image}`}
            alt="The page the agent is looking at"
            width={960}
            height={540}
            unoptimized
            className="block h-auto w-full"
          />
          {view.marks.map((mark, index) => (
            <span
              key={index}
              aria-hidden="true"
              className="pointer-events-none absolute rounded-sm outline outline-2 outline-offset-2 outline-selection"
              style={{
                left: `${mark.x * 100}%`,
                top: `${mark.y * 100}%`,
                width: `${mark.width * 100}%`,
                height: `${mark.height * 100}%`,
              }}
            />
          ))}
        </div>
      ) : (
        <div className="flex flex-col items-center gap-3 px-4 py-10 text-center text-sm">
          <p>This page may show personal details.</p>
          <Button type="button" size="sm" variant="outline" onClick={() => setShowPersonal(true)}>
            Show page
          </Button>
        </div>
      )}
    </figure>
  )
}
