'use client'

import type { AgentWork } from '@/components/agent-activity/agent-activity'
import { StageWorking } from './stage-messages'
import { useEffect, useState } from 'react'
import type { DesignerView, DesignerCommand } from '@/lib/quality-journey/designer'
import { BrowserState } from './designer-evidence'

type Scope = { journeyId: string; projectId: string; version: number; status: DesignerView['status'] }
type Preview = Scope & {
  observation?: DesignerView['observations'][number]
  checkpoint?: DesignerView['checkpoints'][number]
}

function checkpointActivity({ operation, status }: DesignerView['checkpoints'][number]): [AgentWork, string] {
  if (status === 'RESERVED') {
    if (operation === 'fill') return ['query', 'Entering test data']
    if (operation === 'activate') return ['browser', 'Using the selected control']
    if (operation === 'submit') return ['browser', 'Submitting the approved search']
    if (operation === 'open') return ['browser', 'Opening the selected result']
    return ['browser', 'Opening the page']
  }
  if (operation === 'select_examples') return ['browser', 'Finding test data on the page']
  if (operation === 'retry_inspection' && status.startsWith('RETRY_'))
    return ['browser', 'Retrying page check · ' + status.slice(-1) + ' of 2']
  if (operation === 'lookup_product_knowledge') return ['query', 'Looking up earlier observations']
  if (operation === 'inspect_page' || operation === 'verify_product_knowledge')
    return ['verify', 'Comparing page evidence']
  if (operation === 'verify_scenario' || operation === 'preparation_recheck')
    return ['verify', 'Checking scenario outcomes']
  return ['browser', 'Inspecting the page']
}

// Server Actions may keep navigation pending while the browser runs. Only poll saved, redacted state.
export function DesignerLivePreview({
  journeyId,
  projectId,
  version,
  status,
  onFinished,
  pendingCommand,
}: Scope & { onFinished?: () => void; pendingCommand?: DesignerCommand['type'] }) {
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
  if (!preview || preview.journeyId !== journeyId || preview.projectId !== projectId || preview.version < version) {
    if (!pendingCommand) return null
    return pendingCommand === 'retryInspection' ||
      pendingCommand === 'refreshDiscovery' ||
      pendingCommand === 'resume' ? (
      <StageWorking kind="browser">Checking the approved examples</StageWorking>
    ) : (
      <StageWorking kind="write">Saving the design decision</StageWorking>
    )
  }
  const [kind, label] = preview.checkpoint
    ? checkpointActivity(preview.checkpoint)
    : ['browser' as const, 'Inspecting the page']
  return (
    <aside aria-label="Live browser preview" className="space-y-2 rounded-xl border bg-card p-3">
      <h3 className="text-sm font-medium">Browser preview</h3>
      <StageWorking kind={kind}>{label}</StageWorking>
      {preview.observation && <BrowserState observation={preview.observation} />}
    </aside>
  )
}
