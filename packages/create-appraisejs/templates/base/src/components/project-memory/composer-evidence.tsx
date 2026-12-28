'use client'

import { useState } from 'react'
import { loadMemory } from '@/actions/project-memory'
import { Button } from '@/components/ui/button'
import type { AnalysisBrowserGrant } from '@/lib/quality-journey/analysis-browser'
import { planningPage, type ReviewedPlan } from '@/lib/quality-journey/memory-scope'
import type { Context, View, RequestScope } from '@/services/project-memory/types'
import { ConsentActions, SharedFields, useMemoryRequest } from './memory-request'
import { ScopeFields } from './memory-fields'

type Props = {
  context: Context
  question: string
  model?: string | null
  browserGrant?: AnalysisBrowserGrant
  onAdd?: (plan?: ReviewedPlan) => void
  plan?: ReviewedPlan
  disabled?: boolean
}

function Review({ plan, onAdd, added = false }: Pick<Props, 'onAdd'> & { plan: ReviewedPlan; added?: boolean }) {
  return (
    <div className="space-y-2 rounded-xl border border-border bg-muted/30 p-3">
      <h3 className="text-sm font-medium">{added ? 'Checks in this brief' : 'Review before adding'}</h3>
      {added && (
        <ul className="list-disc space-y-1 pl-4 text-sm">
          {plan.scope.map(line => (
            <li key={line}>{line.slice(line.indexOf('] ') + 2)}</li>
          ))}
        </ul>
      )}
      <a href={plan.sourceHref} target="_blank" rel="noreferrer" className="underline">
        View approved source
      </a>
      <p className="text-muted-foreground">
        Starting saves the checks and source IDs for use throughout this Journey. Review criteria before execution.
      </p>
      <details>
        <summary className="cursor-pointer">Exact brief entries</summary>
        {plan.scope.map(line => (
          <p key={line} className="font-mono text-xs">
            {line}
          </p>
        ))}
      </details>
      <Button type="button" size="sm" variant="outline" onClick={() => onAdd?.(added ? undefined : plan)}>
        {added ? 'Remove checks' : 'Add checks to brief'}
      </Button>
    </div>
  )
}
function Selection({
  context,
  view,
  initial,
  onAdd,
}: {
  context: Context
  view: View
  initial: Partial<RequestScope>
  onAdd?: Props['onAdd']
}) {
  const consent = useMemoryRequest(context, view.binding, initial)
  const { request, edit, busy, error, advice } = consent
  if (!view.canAsk) return <p>Evidence sharing is unavailable for this account or page.</p>
  return (
    <>
      <p>
        {view.account} · {request.model ?? view.model ?? 'Provider default'}
      </p>
      <p>
        Send only this question and the checked fields for one planning request. No other Chat messages. Keep secrets
        out of the question.
      </p>
      <p className="font-medium">{request.question}</p>
      <ScopeFields
        view={view}
        environmentId={request.environmentId}
        route={request.route}
        disabled={busy || !!request.planning}
        onChange={scope => edit({ ...scope, ids: [] })}
      />
      <SharedFields entries={view.entries} request={request} busy={busy} edit={edit} />
      {error && <p role="alert">{error}</p>}
      <ConsentActions {...consent} question={request.question} />
      {advice && (
        <section aria-label="Planning advice" className="space-y-2 rounded-xl border p-3">
          <h3>Planning advice · verify against the source</h3>
          <p className="whitespace-pre-wrap">{advice.answer}</p>
          {advice.plan && <Review plan={advice.plan} onAdd={onAdd} />}
        </section>
      )}
    </>
  )
}
function EvidenceRequest({
  context,
  initial,
  onAdd,
}: {
  context: Context
  initial: Partial<RequestScope>
  onAdd?: Props['onAdd']
}) {
  const [view, setView] = useState<View>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  async function toggle() {
    if (view) return setView(undefined)
    setLoading(true)
    setError('')
    try {
      const result = await loadMemory(context)
      if ('error' in result) return setError(result.error)
      setView(result)
    } catch {
      setError('Could not load project evidence.')
    } finally {
      setLoading(false)
    }
  }
  return (
    <div className="min-w-0 text-xs [overflow-wrap:anywhere]">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={loading}
        aria-expanded={!!view}
        onClick={() => void toggle()}
      >
        {view ? 'Close evidence' : 'Use project evidence'}
      </Button>
      {error && <p role="alert">{error}</p>}
      {view && (
        <section
          aria-label="Plan with project evidence"
          className="max-h-[48dvh] space-y-3 overflow-y-auto rounded-xl border border-border bg-background p-3"
        >
          <Selection context={context} initial={initial} view={view} onAdd={onAdd} />
        </section>
      )}
    </div>
  )
}
export function ComposerEvidence({ context, question, model, browserGrant, onAdd, plan, disabled }: Props) {
  const objective = question.trim()
  if (disabled || !objective || objective.length > 800) return null
  if (plan)
    return (
      <div className="p-2 text-xs [overflow-wrap:anywhere]">
        <Review added plan={plan} onAdd={onAdd} />
      </div>
    )
  const page = browserGrant && planningPage(objective, browserGrant.baseUrl)
  if (onAdd && !page) return null
  const initial: Partial<RequestScope> = { question: page?.question ?? objective, model: model ?? undefined }
  if (browserGrant && page)
    Object.assign(initial, {
      route: page.route,
      environmentId: browserGrant.environmentId,
      planning: { objective, browserGrant },
    })
  return <EvidenceRequest key={JSON.stringify([context, initial])} context={context} initial={initial} onAdd={onAdd} />
}
