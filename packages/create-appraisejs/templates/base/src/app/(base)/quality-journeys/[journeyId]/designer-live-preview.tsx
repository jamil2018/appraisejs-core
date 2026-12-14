'use client'

import { useEffect, useState } from 'react'
import type { DesignerView } from '@/lib/quality-journey/designer'
import { BrowserState } from './designer-evidence'

type Scope = { journeyId: string; projectId: string; version: number; status: DesignerView['status'] }
type Preview = Scope & {
  observation?: DesignerView['observations'][number]
  checkpoint?: DesignerView['checkpoints'][number]
}

// Server Actions may keep navigation pending while the browser runs. Only poll saved, redacted state.
export function DesignerLivePreview({
  journeyId,
  projectId,
  version,
  status,
  onFinished,
}: Scope & { onFinished?: () => void }) {
  const [preview, setPreview] = useState<Preview>()
  useEffect(() => {
    const controller = new AbortController()
    let reading = false
    const url =
      '/quality-journeys/' + encodeURIComponent(journeyId) + '/design-preview?project=' + encodeURIComponent(projectId)
    async function poll() {
      if (reading || document.visibilityState !== 'visible') return
      reading = true
      try {
        const response = await fetch(url, { cache: 'no-store', signal: controller.signal })
        const next: Preview | undefined = response.status === 200 ? await response.json() : undefined
        if (controller.signal.aborted) return
        if (!next || next.projectId !== projectId || next.journeyId !== journeyId || next.version < version) {
          setPreview(undefined)
          return
        }
        setPreview(next.status === 'RUNNING' ? next : undefined)
        if (next.status !== 'RUNNING' && onFinished && (next.status !== status || next.version > version)) {
          window.clearInterval(timer)
          onFinished()
        }
      } catch {
        if (!controller.signal.aborted) setPreview(undefined)
      } finally {
        reading = false
      }
    }
    const timer = window.setInterval(() => void poll(), status === 'READY' ? 4000 : 2000)
    return () => {
      window.clearInterval(timer)
      controller.abort()
    }
  }, [journeyId, projectId, version, status, onFinished])
  if (!preview || preview.journeyId !== journeyId || preview.projectId !== projectId || preview.version < version)
    return null
  return (
    <aside aria-label="Live browser preview" className="space-y-2 rounded-xl border bg-card p-3">
      <h3 className="text-sm font-medium">Browser preview</h3>
      {preview.checkpoint && (
        <p role="status" className="text-xs text-muted-foreground">
          {preview.checkpoint.operation.replaceAll('_', ' ').toLowerCase()} · {preview.checkpoint.status.toLowerCase()}
        </p>
      )}
      {preview.observation && <BrowserState observation={preview.observation} />}
    </aside>
  )
}
