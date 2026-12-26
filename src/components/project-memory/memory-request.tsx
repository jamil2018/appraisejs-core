import { rankMemory } from '@/services/project-memory/ranking'
import { useEffect, useRef, useState } from 'react'
import { askMemory, authorizeMemory, revokeMemory } from '@/actions/project-memory'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import {
  eligibleForScope,
  type Context,
  type Entry,
  type Proposal,
  type RequestScope,
  type View,
} from '@/services/project-memory/types'
import { Choice, ScopeFields } from './memory-fields'

type Props = { context: Context; view: View; onReview: (proposal: Proposal) => void }
type Advice = { plan?: import('@/lib/quality-journey/memory-scope').ReviewedPlan; answer: string; proposal?: Proposal }
type RowProps = { entry: Entry; checked: boolean; disabled: boolean; onToggle: () => void }

function RequestRow({ entry, checked, disabled, onToggle }: RowProps) {
  return (
    <li
      data-memory-id={entry.id}
      data-memory-kind={entry.kind}
      className="rounded-xl border border-border bg-muted/30 p-3 has-[[data-checked]]:border-selection-border has-[[data-checked]]:bg-selection-surface"
    >
      <label className="flex cursor-pointer items-start gap-3">
        <Checkbox checked={checked} onCheckedChange={onToggle} disabled={disabled} className="mt-0.5" />
        <span className="min-w-0 space-y-1">
          <span className="block font-medium">
            {entry.subject} · {entry.property}
          </span>
          <span className="block whitespace-pre-wrap">{entry.preview}</span>
          <span className="block text-xs text-muted-foreground">
            {entry.route || 'Route unspecified'} · {entry.kind} · {entry.status} · {entry.mode}
          </span>
          <span className="block font-mono text-xs text-muted-foreground">
            ID {entry.id} · Group {entry.group}
          </span>
        </span>
      </label>
    </li>
  )
}

export function useMemoryRequest(initialContext: Context, binding: string, initial?: Partial<RequestScope>) {
  // The dialog remounts on project, conversation or Journey change.
  const [context] = useState(initialContext)
  const [request, setRequest] = useState<RequestScope>({
    binding,
    environmentId: '',
    route: '',
    ids: [],
    question: '',
    ...initial,
  })
  const [advice, setAdvice] = useState<Advice>()
  const [authorized, setAuthorized] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const grant = useRef<string>('')
  const mounted = useRef(false)

  // Also discard authorizations which resolve after the dialog was closed.
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (grant.current) void revokeMemory(context, grant.current).catch(() => {})
      grant.current = ''
    }
  }, [context])

  function revoke() {
    const token = grant.current
    grant.current = ''
    setAuthorized(false)
    if (token)
      void revokeMemory(context, token).catch(() =>
        setError('Could not verify revocation. This dialog has discarded the authorization.'),
      )
  }

  function edit(changes: Partial<RequestScope>) {
    setError('')
    revoke()
    setAdvice(undefined)
    setRequest({ ...request, ...changes })
  }

  async function authorize() {
    setBusy(true)
    setError('')
    setAdvice(undefined)
    try {
      const result = await authorizeMemory(context, request)
      if ('error' in result) return setError(result.error)
      if (!mounted.current) return await revokeMemory(context, result.token)
      grant.current = result.token
      setAuthorized(true)
    } catch {
      setError('Could not authorize this request.')
    } finally {
      setBusy(false)
    }
  }

  async function send() {
    const token = grant.current
    if (!token || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await askMemory(context, request, token)
      if (grant.current !== token) return
      if ('error' in result) setError(result.error)
      else setAdvice(result)
    } catch {
      if (grant.current === token) setError('Could not verify delivery. The provider may have received your request.')
    } finally {
      grant.current = ''
      setAuthorized(false)
      setBusy(false)
    }
  }

  return { request, edit, busy, error, advice, authorized, authorize, revoke, send }
}

type SharedFieldsProps = {
  entries: Entry[]
  request: RequestScope
  busy: boolean
  edit: (changes: Partial<RequestScope>) => void
}
export function SharedFields({ entries, request, busy, edit }: SharedFieldsProps) {
  const { environmentId, route, ids } = request
  const rows = rankMemory(
    entries.filter(entry => eligibleForScope(entry, environmentId, route)),
    request.question,
  )
  return (
    <div className="space-y-2">
      <h3 className="text-xs font-medium">Share structured fields ({ids.length} of 6)</h3>
      <p className="text-xs text-muted-foreground">
        {request.planning
          ? 'Only eligible entries for this page and project are shown. Select an approved requirement to suggest checks.'
          : 'Leave everything unchecked for a question only. Enter an exact path such as /login to include page-specific entries.'}
      </p>
      {entries.some(entry => entry.reviews && entry.route === route && !entry.environmentId) && (
        <p className="text-xs text-warning">
          A confirmed assertion is withheld. Review the possible correction in Project memory.
        </p>
      )}
      {rows.length > 0 ? (
        <ul aria-label="Eligible fields" className="max-h-[30dvh] space-y-2 overflow-y-auto">
          {rows.map(entry => (
            <RequestRow
              key={entry.id}
              entry={entry}
              checked={ids.includes(entry.id)}
              disabled={busy || (ids.length >= 6 && !ids.includes(entry.id))}
              onToggle={() =>
                edit({ ids: ids.includes(entry.id) ? ids.filter(id => id !== entry.id) : [...ids, entry.id] })
              }
            />
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">No eligible entries for this scope.</p>
      )}
    </div>
  )
}

type ConsentProps = Pick<
  ReturnType<typeof useMemoryRequest>,
  'authorized' | 'authorize' | 'revoke' | 'send' | 'busy'
> & { question: string }
export function ConsentActions({ busy, authorized, authorize, revoke, send, question }: ConsentProps) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {busy && !authorized && (
        <p className="text-xs text-muted-foreground" role="status">
          Working…
        </p>
      )}
      {authorized ? (
        <>
          <p role="status" className="mr-auto text-xs text-info">
            {busy
              ? 'Sending… Revoke requests cancellation of remaining steps. It cannot recall sent data.'
              : 'Authorized for two minutes. Edits cancel authorization.'}
          </p>
          <Button type="button" variant="outline" onClick={revoke}>
            Revoke
          </Button>
          <Button type="button" disabled={busy} onClick={() => void send()}>
            Send
          </Button>
        </>
      ) : (
        <Button type="button" disabled={busy || !question.trim()} onClick={() => void authorize()}>
          Authorize once
        </Button>
      )}
    </div>
  )
}

function DesignAdvice({ advice, onReview }: Pick<Props, 'onReview'> & { advice: Advice }) {
  return (
    <section aria-label="Design advice" className="space-y-2 rounded-xl border border-border bg-muted/30 p-3">
      <h3 className="font-medium">Design advice</h3>
      <p className="text-xs text-warning">Unverified provider output. Check every source before use.</p>
      <p className="whitespace-pre-wrap">{advice.answer}</p>
      {advice.proposal && (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            if (advice.proposal) onReview(advice.proposal)
          }}
        >
          Review proposal
        </Button>
      )}
    </section>
  )
}

export function MemoryRequest({ context, view, onReview }: Props) {
  const { request, edit, busy, error, advice, ...consent } = useMemoryRequest(context, view.binding)
  const { environmentId, route, question } = request
  if (!view.canAsk)
    return (
      <p role="status" className="text-muted-foreground">
        No eligible provider is available for this request. You can still browse and record knowledge locally.
      </p>
    )

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <p className="font-medium">
          {view.account}
          {view.model && ' · ' + view.model}
        </p>
        <p className="text-xs text-muted-foreground">
          Send the question shown below and the selected fields to ChatGPT for one request. No other messages are
          included. Keep secrets out of your question.
        </p>
      </div>
      {!!view.messages.length && (
        <Choice
          label="Use a Chat message"
          value={request.messageId ?? ''}
          disabled={busy}
          options={[
            { value: '', label: 'Write a question' },
            ...view.messages.map(m => ({ value: m.id, label: m.text })),
          ]}
          onChange={id =>
            edit({ messageId: id || undefined, question: view.messages.find(m => m.id === id)?.text ?? '' })
          }
        />
      )}
      <label className="block space-y-1 text-xs font-medium">
        Question
        <Textarea
          maxLength={800}
          value={question}
          disabled={busy}
          className="min-h-16"
          rows={2}
          onChange={event => edit({ question: event.target.value, messageId: undefined })}
        />
      </label>
      <ScopeFields
        view={view}
        environmentId={environmentId}
        route={route}
        disabled={busy}
        onChange={scope => edit({ ...scope, ids: [] })}
      />
      <SharedFields entries={view.entries} request={request} busy={busy} edit={edit} />
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <ConsentActions {...consent} question={question} busy={busy} />
      {advice && <DesignAdvice advice={advice} onReview={onReview} />}
    </div>
  )
}
