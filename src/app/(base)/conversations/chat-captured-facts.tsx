'use client'

import { useHydrated } from '@/hooks/use-hydrated'
import { useState, useTransition } from 'react'
import { CorrectionReview } from '@/components/project-memory/correction-review'
import { reviewCorrection, decideMemory, forgetMemory, loadMemory } from '@/actions/project-memory'
import { Button } from '@/components/ui/button'
import { canRecord } from '@/services/project-memory/types'
import type { Context, Entry, View } from '@/services/project-memory/types'

type Props = { context: Context; sourceId: string }
type Review = { view: View; rows: Entry[]; binding: string; canConfirm: boolean }
function review(view: View, sourceId: string): Review {
  return {
    view,
    binding: view.binding,
    rows: view.entries.filter(row => row.sourceId === sourceId && ['ASSERTION', 'INFERENCE'].includes(row.kind)),
    canConfirm: canRecord(view),
  }
}

type RowProps = { entry: Entry; canConfirm: boolean; busy: boolean; onForget: () => void; onConfirm: () => void }
function CapturedFact({ entry, canConfirm, busy, onForget, onConfirm }: RowProps) {
  const confirmable =
    canConfirm &&
    !entry.pendingReview &&
    entry.fresh &&
    entry.status === 'PROVISIONAL' &&
    entry.kind === 'ASSERTION' &&
    entry.mode === 'UNKNOWN'
  return (
    <div className="space-y-1 border-t border-border pt-2">
      <p>
        <strong>{entry.subject}</strong> · {entry.property} · {entry.value}
      </p>
      <p className="text-xs text-muted-foreground">
        {entry.route || 'Project-wide'} · {entry.kind} · {entry.status} · {entry.reason}
      </p>
      <div className="flex gap-1">
        {confirmable && (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onConfirm}>
            Confirm assertion
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onForget}>
          Forget
        </Button>
      </div>
    </div>
  )
}

export function ChatCapturedFacts({ context, sourceId }: Props) {
  const hydrated = useHydrated()
  const [current, setCurrent] = useState<Review>()
  const [error, setError] = useState('')
  const [busy, start] = useTransition()

  function update(action: () => Promise<View | { error: string }>) {
    start(async () => {
      setError('')
      try {
        const result = await action()
        if ('error' in result) {
          setError(result.error)
          setCurrent(undefined)
        } else setCurrent(review(result, sourceId))
      } catch {
        setCurrent(undefined)
        setError('Unable to review these facts. Try again.')
      }
    })
  }

  function confirm({ subject, property, value, route, environmentId, id }: Entry, binding: string) {
    update(() =>
      decideMemory(context, {
        subject,
        property,
        value,
        route,
        environmentId,
        sourceId,
        kind: 'ASSERTION',
        predecessor: id,
        confirm: true,
        binding,
      }),
    )
  }

  return (
    <div className="space-y-2 rounded-lg border border-border bg-card p-2 text-sm">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-expanded={!!current}
        disabled={!hydrated || busy}
        onClick={() => (current ? setCurrent(undefined) : update(() => loadMemory(context)))}
      >
        {current ? 'Hide captured facts' : 'Review captured facts'}
      </Button>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {current && (
        <section aria-label="Captured facts" className="space-y-2 [overflow-wrap:anywhere]">
          <p className="text-xs text-muted-foreground">
            From your message above. New facts are provisional. Confirming an assertion does not approve a Journey
            requirement. Open Project memory to review conflicts or corrections.
          </p>
          {current.view.atCapacity && (
            <p className="text-xs text-warning">
              Memory is full. Some proposals may have been skipped. Forget an unneeded entry in Project memory before
              recording a change.
            </p>
          )}
          <CorrectionReview
            view={current.view}
            sourceId={sourceId}
            busy={busy}
            decide={input => update(() => reviewCorrection(context, input))}
          />
          {!current.rows.length && (
            <p>No facts recorded for this message. Review any proposed change above or use Record in Project memory.</p>
          )}
          {current.rows.map(entry => (
            <CapturedFact
              key={entry.id}
              entry={entry}
              busy={busy}
              canConfirm={current.canConfirm}
              onConfirm={() => confirm(entry, current.binding)}
              onForget={() => update(() => forgetMemory(context, entry.id, current.binding))}
            />
          ))}
        </section>
      )}
    </div>
  )
}
