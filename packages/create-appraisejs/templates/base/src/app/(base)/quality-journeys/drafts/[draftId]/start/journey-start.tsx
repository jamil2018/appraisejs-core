'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useEffectEvent, useRef, useState } from 'react'

import { AgentWorking } from '@/components/agent-activity/agent-activity'
import { ProviderIcon } from '@/components/quality-journey/provider-icon'
import { Button } from '@/components/ui/button'
import { toast } from '@/hooks/use-toast'
import { withProjectScope } from '@/lib/project-scope'
import type { ManagedWorkerProvider } from '@/lib/quality-journey/managed-worker-preferences'

import { userMessageClass } from '../../../../conversations/conversation-message-styles'
import { ConversationViewport } from '../../../../conversations/conversation-viewport'
import { clearJourneyStart, readJourneyStart, type JourneyStartRequest } from '../../../journey-start-request'
import { confirmQualityJourneyDraftAction } from '../../../quality-journey-actions'

type Started = { href: string; notice?: string } | { error: string }

async function confirmStart(input: JourneyStartRequest['input'], projectId: string): Promise<Started> {
  const response = await confirmQualityJourneyDraftAction(input, projectId).catch(() => undefined)
  if (!response) return { error: 'The connection was interrupted. Try again to open the same Journey.' }
  const data = response.data as { journeyId?: string; continuationError?: string } | undefined
  if (!data?.journeyId) return { error: response.error ?? 'Unable to start this Journey.' }
  return {
    href: withProjectScope(`/quality-journeys/${encodeURIComponent(data.journeyId)}`, projectId),
    notice: data.continuationError,
  }
}

/** The Journey view while its Journey is being created. The Journey page replaces it. */
export function JourneyStart({
  draftId,
  projectId,
  title,
  objective,
  provider,
  journeyId,
}: {
  draftId: string
  projectId: string
  title: string
  objective: string
  provider: ManagedWorkerProvider
  /** The Journey that this brief already started. */
  journeyId?: string
}) {
  const { replace } = useRouter()
  const [error, setError] = useState<string>()
  const [editHref, setEditHref] = useState(
    withProjectScope(`/quality-journeys/drafts/${encodeURIComponent(draftId)}`, projectId),
  )
  const started = useRef(false)
  const mounted = useRef(false)
  const progress = useRef<HTMLDivElement>(null)

  async function start() {
    const request = readJourneyStart(draftId)
    if (!request)
      return replace(
        journeyId ? withProjectScope(`/quality-journeys/${encodeURIComponent(journeyId)}`, projectId) : editHref,
      )
    setEditHref(request.editHref)
    setError(undefined)
    const result = await confirmStart(request.input, projectId)
    if ('error' in result) return setError(result.error)
    clearJourneyStart(draftId)
    if (result.notice) toast({ title: 'Journey started', description: result.notice })
    // Leaving this page while the Journey starts must not pull the person back to it.
    if (mounted.current) replace(result.href)
  }

  // The first render starts the Journey. Later attempts come from the button.
  const startOnce = useEffectEvent(() => {
    if (started.current) return
    started.current = true
    void start()
  })

  useEffect(() => {
    mounted.current = true
    startOnce()
    return () => {
      mounted.current = false
    }
  }, [])

  return (
    <ConversationViewport
      label="Journey conversation"
      followLatest={false}
      composer={null}
      header={
        <header className="space-y-1 pb-4">
          <p className="text-xs font-medium text-muted-foreground">{error ? 'Not started' : 'Preparing'}</p>
          <h1
            aria-label={title}
            className="flex items-center gap-2 break-words text-xl font-semibold tracking-tight sm:text-2xl"
          >
            <ProviderIcon provider={provider} label />
            <span className="min-w-0">{title}</span>
          </h1>
        </header>
      }
    >
      <ol aria-label="Conversation messages" className="space-y-5">
        <li aria-label="Your original brief">
          <p className={userMessageClass}>{objective}</p>
        </li>
      </ol>
      <div ref={progress} tabIndex={-1} role="group" aria-label="Journey start" className="space-y-3 outline-none">
        <p className="text-sm text-muted-foreground">Your brief is saved.</p>
        {error ? (
          <div className="space-y-3 rounded-lg border border-border/60 bg-card/35 px-4 py-3.5">
            <div role="alert" className="space-y-1 text-sm">
              <p className="font-semibold">The Journey couldn’t start</p>
              <p className="text-muted-foreground [overflow-wrap:anywhere]">{error}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                onClick={() => {
                  // This button goes away. Keep keyboard focus beside the progress it starts.
                  progress.current?.focus()
                  void start()
                }}
              >
                Try again
              </Button>
              <Button size="sm" variant="outline" nativeButton={false} render={<Link href={editHref} />}>
                Edit brief
              </Button>
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-border/60 bg-card/35 px-4 py-3">
            <AgentWorking kind="layout">Preparing your Journey</AgentWorking>
          </div>
        )}
      </div>
    </ConversationViewport>
  )
}
