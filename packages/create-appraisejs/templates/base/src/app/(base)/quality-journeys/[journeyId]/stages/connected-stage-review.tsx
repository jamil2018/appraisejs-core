'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'

type Finding = { summary: string; followUp: string[] }

export function ConnectedStageReview({
  projectId,
  journeyId,
  executionCycleId,
  stageVersionId,
}: {
  projectId: string
  journeyId: string
  executionCycleId: string
  stageVersionId: string
}) {
  const active = useRef<AbortController | null>(null)
  const [finding, setFinding] = useState<Finding>()
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState(false)
  useEffect(() => () => active.current?.abort(), [])

  async function start() {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setPending(true)
    setFinding(undefined)
    setNotice('Reviewing this run cycle with ChatGPT…')
    try {
      const response = await fetch(`/api/quality-journeys/stage-advisory?project=${encodeURIComponent(projectId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ journeyId, executionCycleId, stageVersionId }),
        signal: controller.signal,
      })
      const result = await response.json()
      if (controller.signal.aborted || active.current !== controller) return
      if (response.ok) setFinding(result)
      setNotice(response.ok ? 'Advisory review received.' : (result.error ?? 'The advisory could not be confirmed.'))
    } catch {
      if (active.current === controller && !controller.signal.aborted)
        setNotice('The advisory could not be confirmed. You can retry.')
    } finally {
      if (active.current === controller) {
        active.current = null
        setPending(false)
      }
    }
  }

  return (
    <section aria-label="Connected advisory review" className="space-y-2 rounded-lg border p-3 text-sm">
      <p className="font-medium">Post-results advisory</p>
      <p className="text-muted-foreground">
        Share the aggregate pass and fail counts from this cycle’s verified reports with the ChatGPT account bound to
        the Journey. This review is temporary and won’t be saved to the Journey or report.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={pending || !!finding} onClick={() => void start()}>
          {notice && !finding && !pending ? 'Retry advisory review' : 'Review with ChatGPT'}
        </Button>
        {pending && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              active.current?.abort()
              active.current = null
              setPending(false)
              setNotice('Advisory review cancelled.')
            }}
          >
            Cancel advisory review
          </Button>
        )}
      </div>
      <p role="status">{notice}</p>
      {finding && (
        <div className="space-y-1 break-words">
          <p className="font-medium">Agent advisory</p>
          <p className="text-xs text-muted-foreground">Temporary review · Not saved to the Journey or report</p>
          <p>{finding.summary}</p>
          <ul className="list-disc pl-5">
            {finding.followUp.map(item => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">Source · Verified reports for this run cycle</p>
        </div>
      )}
    </section>
  )
}
