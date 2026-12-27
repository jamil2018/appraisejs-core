'use client'

import { useRouter } from 'next/navigation'
import { useId, useState, useTransition } from 'react'

import { requestChatJourneyExecutionPermission } from '@/actions/conversation/chat-journey-execution-actions'
import { Button } from '@/components/ui/button'
import { runRequestFormId } from '@/lib/conversation/typed-control'
import { JourneyEnvironmentSelect } from './journey-environment-select'
import { useJourneyStatusFreshness } from './journey-status-observation'

type RunRequestProps = {
  conversationId: string
  journeyId: string
  expectedStateHash: string
  environments: Array<{ id: string; name: string }>
}

export function ChatRunRequest(props: RunRequestProps) {
  return (
    <article
      aria-label="Run permission"
      data-journey-focus="run-permission"
      className="space-y-3 rounded-xl border border-border bg-card px-4 py-3"
    >
      <h2 className="text-sm font-semibold">Run permission</h2>
      <ChatRunRequestForm {...props} />
    </article>
  )
}

export function ChatRunRequestForm({ conversationId, journeyId, expectedStateHash, environments }: RunRequestProps) {
  const controlId = useId()
  const [environmentId, setEnvironmentId] = useState(environments[0]?.id ?? '')
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const { refresh } = useRouter()
  const { newerVersionAvailable, loadNewerVersion } = useJourneyStatusFreshness()
  const review = () =>
    startTransition(async () => {
      setError(null)
      try {
        const result = await requestChatJourneyExecutionPermission({
          conversationId,
          journeyId,
          environmentId,
          browserEngine: 'CHROMIUM',
          expectedStateHash,
        })
        if (!result.success) setError(result.error)
        refresh()
      } catch {
        setError('Appraise could not confirm the request. Refresh to check the saved permission before trying again.')
      }
    })

  return (
    <form
      id={runRequestFormId}
      className="space-y-3"
      onSubmit={event => {
        event.preventDefault()
        if (environmentId && !pending && !newerVersionAvailable) review()
      }}
    >
      <p className="text-sm">
        Choose where the approved tests will run, then choose or type “Review run permission”. Appraise shows the exact
        scope for permission before starting them.
      </p>
      <label htmlFor={controlId} className="block text-sm font-medium">
        Environment
      </label>
      <JourneyEnvironmentSelect
        controlId={controlId}
        environments={environments}
        value={environmentId}
        onValueChange={setEnvironmentId}
        disabled={pending}
        triggerClassName="max-w-sm"
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {newerVersionAvailable ? (
        <Button type="button" size="sm" variant="outline" onClick={loadNewerVersion}>
          Load latest Journey
        </Button>
      ) : (
        <Button type="submit" size="sm" disabled={!environmentId || pending}>
          {pending ? 'Checking scope…' : 'Review run permission'}
        </Button>
      )}
    </form>
  )
}
