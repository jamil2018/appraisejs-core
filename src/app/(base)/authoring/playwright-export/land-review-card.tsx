'use client'

import { useRef, useState, type FormEvent } from 'react'

import { Button } from '@/components/ui/button'
import type { LandAgentResult, LandCard } from '@/services/github-setup/land-rehearsal'

export function LandReviewCard({ initial, endpoint }: { initial: LandCard; endpoint: string }) {
  const [review, setReview] = useState(initial)
  const [composing, setComposing] = useState(false)
  const [feedback, setFeedback] = useState('')
  const existing = initial.state === 'review' ? initial.active : null
  const [pending, setPending] = useState<string | null>(existing?.attempt ?? null)
  const [queued, setQueued] = useState(existing?.state === 'queued')
  const [message, setMessage] = useState(
    existing?.state === 'queued'
      ? 'Proposal queued.'
      : existing
        ? 'Preparing proposal. Check its status or cancel.'
        : '',
  )
  const [stale, setStale] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const requestInProgress = useRef<string | null>(existing?.attempt ?? null)
  if (review.state === 'held') return null
  const activeReview = review.state === 'review' ? review : null
  const current = activeReview?.history.at(-1)?.proposal

  async function post(payload: Record<string, unknown>) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!response.ok) throw new Error('Review request unavailable')
    return response.json()
  }

  function show(attempt: string, result: LandAgentResult) {
    if (requestInProgress.current !== attempt) return
    if (result.status === 'queued' || result.status === 'preparing') {
      setQueued(result.status === 'queued')
      setMessage(result.message)
      return
    }
    requestInProgress.current = null
    setPending(null)
    setQueued(false)
    if (result.status === 'ok') {
      setReview(result.card)
      setComposing(false)
      setFeedback('')
      setMessage('')
    } else {
      setMessage(result.message)
      if (result.status === 'stale') setStale(true)
    }
  }
  async function operate(action: 'advance' | 'status' | 'cancel', attempt: string) {
    if (!activeReview || requestInProgress.current !== attempt) return
    try {
      const result: LandAgentResult = await post({ action, scope: activeReview.scope, attempt })
      show(attempt, result)
    } catch {
      if (requestInProgress.current === attempt) setMessage('The response was interrupted. Check the proposal status.')
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!activeReview || requestInProgress.current || stale || (current && !feedback.trim())) return
    const attempt = crypto.randomUUID()
    requestInProgress.current = attempt
    setPending(attempt)
    setMessage('Requesting proposal…')
    try {
      const result: LandAgentResult = await post({
        action: 'request',
        scope: activeReview.scope,
        previous: current?.revision ?? null,
        attempt,
        feedback: current ? feedback.trim() : null,
      })
      show(attempt, result)
      if (result.status === 'queued' && requestInProgress.current === attempt) {
        setQueued(false)
        setMessage('Preparing proposal…')
        await operate('advance', attempt)
      }
    } catch {
      if (requestInProgress.current === attempt) setMessage('The response was interrupted. Check the proposal status.')
    }
  }

  return (
    <section className="min-w-0 space-y-3 border-b pb-4" aria-label="Conflict review">
      <h3 className="text-sm font-medium">Conflict review</h3>
      <p className="text-sm text-muted-foreground">Local rehearsal using a synthetic agent. Land is unavailable.</p>
      {review.state === 'blocked' && (
        <p role="alert" className="text-sm">
          {review.message}
        </p>
      )}
      {activeReview && !activeReview.providerReady && (
        <p role="status" className="text-sm">
          The synthetic proposal provider is unavailable.
        </p>
      )}
      {activeReview && current && (
        <>
          <ol className="space-y-2" aria-label="Proposal history">
            {activeReview.history.map(({ proposal, feedback: earlierFeedback }) => (
              <li key={proposal.revision} className="break-words rounded-md border p-2 text-sm">
                {earlierFeedback && <p className="pb-1 text-muted-foreground">You: {earlierFeedback}</p>}
                <p>
                  Synthetic agent: {proposal.previous ? 'Revised proposal' : 'Initial proposal'} uses the{' '}
                  {proposal.selected} label “{proposal.label}”.
                </p>
              </li>
            ))}
          </ol>
          <p className="text-sm">
            The canonical snapshot passed validation. Test intent and locator behavior are preserved. Tests were not
            run.
          </p>
          <details>
            <summary className="app-focus cursor-pointer text-sm font-medium">Label diff and revision evidence</summary>
            <dl className="space-y-2 break-words text-xs">
              <div>
                <dt>Feature label</dt>
                <dd>{current.featureLabel}</dd>
              </div>
              <div>
                <dt>Proposed label</dt>
                <dd>{current.label}</dd>
              </div>
              <div>
                <dt>Changed files</dt>
                <dd>{current.validation.changedPaths.join(', ')}</dd>
              </div>
              <div>
                <dt>Proposal revision</dt>
                <dd className="break-all" data-testid="land-revision">
                  {current.revision}
                </dd>
              </div>
              {current.previous && (
                <div>
                  <dt>Previous revision</dt>
                  <dd className="break-all">{current.previous}</dd>
                </div>
              )}
              <div>
                <dt>Head</dt>
                <dd className="break-all">{current.evidence.head}</dd>
              </div>
              <div>
                <dt>Base</dt>
                <dd className="break-all">{current.evidence.base}</dd>
              </div>
              <div>
                <dt>Merge base</dt>
                <dd className="break-all">{current.evidence.mergeBase}</dd>
              </div>
              <div>
                <dt>Validation digest</dt>
                <dd className="break-all">{current.validation.snapshot}</dd>
              </div>
            </dl>
          </details>
        </>
      )}
      {activeReview?.providerReady && !stale && (!current || composing) && (
        <form onSubmit={submit} className="space-y-2" aria-label={current ? 'Revise proposal' : 'Initial proposal'}>
          {current && (
            <>
              <label className="block text-sm font-medium" htmlFor="land-feedback">
                What should the agent revise?
              </label>
              <textarea
                ref={input}
                id="land-feedback"
                rows={2}
                maxLength={160}
                required
                placeholder="Use the feature branch’s label."
                className="app-focus w-full min-w-0 resize-y rounded-md border bg-background p-2 text-sm"
                value={feedback}
                onChange={event => setFeedback(event.target.value)}
                disabled={!!pending}
              />
            </>
          )}
          <Button type="submit" variant="outline" disabled={!!pending}>
            {current ? 'Send revision' : 'Request proposal'}
          </Button>
        </form>
      )}
      {activeReview?.providerReady && current && !composing && !stale && !pending && (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setComposing(true)
            requestAnimationFrame(() => input.current?.focus())
          }}
        >
          Ask agent to revise
        </Button>
      )}
      {pending && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="ghost" onClick={() => operate('status', pending)}>
            Check proposal status
          </Button>
          {queued && activeReview?.providerReady && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setQueued(false)
                setMessage('Preparing proposal…')
                void operate('advance', pending)
              }}
            >
              Continue queued proposal
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={() => operate('cancel', pending)}>
            Cancel request
          </Button>
        </div>
      )}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </section>
  )
}
