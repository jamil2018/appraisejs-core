'use client'

import { ShieldQuestion } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { answerRunPermissionAction } from '@/actions/test-run/run-permission-actions'
import { Button } from '@/components/ui/button'
import type { RunPermissionRequest } from '@/lib/test-run/run-progress'

function readableBody(body: string) {
  try {
    return JSON.stringify(JSON.parse(body), null, 2)
  } catch {
    return body
  }
}

/** A running test is paused at a change. Show exactly what it would send, then pass on the person’s answer. */
export function RunPermissionRequestCard({
  runId,
  testTitle,
  request,
  onAnswered,
}: {
  runId: string
  testTitle?: string
  request: RunPermissionRequest
  onAnswered: () => void
}) {
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()
  const card = useRef<HTMLElement>(null)
  const url = new URL(request.url)

  // The run can start without a click, so a person who is watching may be looking at another part of the page.
  useEffect(() => {
    card.current?.scrollIntoView?.({ block: 'center' })
  }, [])

  async function answer(value: 'ALLOWED' | 'REFUSED') {
    setSending(true)
    setError(undefined)
    const result = await answerRunPermissionAction({ runId, requestId: request.requestId, answer: value }).catch(
      () => ({ success: false as const, error: 'Couldn’t send your answer. Try again.' }),
    )
    setSending(false)
    if (!result.success) setError(result.error)
    onAnswered()
  }

  return (
    <section
      ref={card}
      role="group"
      aria-labelledby="run-permission-title"
      aria-describedby="run-permission-reason"
      className="space-y-3 rounded-xl border border-warning-border bg-warning-surface p-3 text-sm [overflow-wrap:anywhere] sm:p-4"
    >
      <div className="space-y-1">
        <h3 id="run-permission-title" className="flex items-center gap-2 font-semibold">
          <ShieldQuestion aria-hidden="true" className="size-4 shrink-0 text-warning" />
          Allow this test to change data on {url.host}?
        </h3>
        <p id="run-permission-reason">
          The test used “{request.control}”, and the page wants to send a change. The run is paused and nothing has been
          sent.
        </p>
      </div>
      {request.hardToUndo && (
        <p className="font-medium text-danger">
          This looks like an order, a payment or a deletion. It may be impossible to undo.
        </p>
      )}
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)]">
        {testTitle && (
          <>
            <dt className="text-muted-foreground">Test</dt>
            <dd>{testTitle}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Request</dt>
        <dd className="font-mono text-xs leading-5">
          {request.method} {url.pathname + url.search}
        </dd>
        <dt className="text-muted-foreground">Data</dt>
        <dd>
          {request.protectedCredential ? (
            'Configured credential (not displayed)'
          ) : request.body ? (
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-5">
              {readableBody(request.body)}
            </pre>
          ) : (
            'None'
          )}
        </dd>
      </dl>
      <p className="text-xs text-muted-foreground">
        {request.protectedCredential
          ? '“Allow once” submits the configured credential only to this reviewed fixture login request. Redirects and repeated writes are refused. If you don’t answer by '
          : '“Allow once” sends only this request, as a signed-out visitor. If you don’t answer by '}
        {new Date(request.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}, the change is not
        sent and the test stops.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={sending} onClick={() => answer('ALLOWED')}>
          Allow once
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={sending} onClick={() => answer('REFUSED')}>
          Don’t allow
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </section>
  )
}
