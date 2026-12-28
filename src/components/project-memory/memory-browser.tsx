import { rankMemory } from '@/services/project-memory/ranking'
import { useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { StatusBadge } from '@/components/ui/status-badge'
import type { Entry, View } from '@/services/project-memory/types'

const kindLabels = {
  TEST: 'Test intent',
  RESULT: 'Test result',
  REQUIREMENT: 'Requirement',
  OBSERVATION: 'Observation',
  ASSERTION: 'Assertion',
  INFERENCE: 'Inference',
}
const modeLabels = { DIRECT: 'Direct', DELEGATED: 'Delegated', UNKNOWN: 'Unknown' }
const statusLabels = {
  ESTABLISHED: 'Established',
  PROVISIONAL: 'Provisional',
  DISPUTED: 'Disputed',
  SUPERSEDED: 'Superseded',
}

type Props = { onPage: (cursor?: string) => void; view: View; busy: boolean; onForget: (id: string) => void }
type CardProps = Pick<Props, 'busy' | 'onForget'> & { entry: Entry; environment: string }

function EntryStatus({ entry, environment }: Pick<CardProps, 'entry' | 'environment'>) {
  const { kind, status, fresh } = entry
  const established = status === 'ESTABLISHED' && fresh
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <span>{kindLabels[kind]}</span>
      <StatusBadge
        tone={status === 'DISPUTED' ? 'warning' : established ? 'info' : 'neutral'}
        label={statusLabels[status]}
      />
      {!fresh && <StatusBadge tone="warning" label="Stale" />}
      {status !== 'SUPERSEDED' && !established && <span className="text-warning">Reverify</span>}
      <span className="sm:ml-auto">
        {environment} · {entry.route || 'Route unspecified'}
      </span>
    </div>
  )
}

type ProvenanceProps = Omit<CardProps, 'environment'>
function ForgetEntry({ entry, busy, onForget }: ProvenanceProps) {
  const [forget, setForget] = useState(false)
  if (entry.kind !== 'ASSERTION' && entry.kind !== 'INFERENCE') return null
  return (
    <div className="mt-2">
      {forget ? (
        <div className="space-y-2">
          <p>
            Remove this saved entry? This cannot be undone.
            {entry.predecessor && ' Its previous version stays retired.'}
          </p>
          <Button type="button" size="sm" variant="destructive" disabled={busy} onClick={() => onForget(entry.id)}>
            Confirm forget
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setForget(false)}>
            Cancel
          </Button>
        </div>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={() => setForget(true)}>
          Forget
        </Button>
      )}
    </div>
  )
}

function Provenance({ entry, busy, onForget }: ProvenanceProps) {
  const { href } = entry
  const local = href.startsWith('/') && !href.startsWith('//') && !href.includes('\\')
  return (
    <div className="flex flex-wrap items-start gap-2 text-xs">
      <details className="min-w-0 flex-1">
        <summary className="app-focus cursor-pointer rounded text-muted-foreground">Provenance</summary>
        <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 font-mono text-muted-foreground">
          <dt>Entry</dt>
          <dd>{entry.id}</dd>
          <dt>Source</dt>
          <dd>{entry.sourceId || 'Manual'}</dd>
          <dt>Revision</dt>
          <dd>{entry.revision}</dd>
          {entry.executionRevision && (
            <>
              <dt>Run snapshot</dt>
              <dd>{entry.executionRevision}</dd>
            </>
          )}
          <dt>Group</dt>
          <dd>{entry.group}</dd>
          {entry.predecessor && (
            <>
              <dt>Corrects</dt>
              <dd>{entry.predecessor}</dd>
            </>
          )}
          {entry.successor && (
            <>
              <dt>Retired into</dt>
              <dd>{entry.successor}</dd>
            </>
          )}
          <dt>Recorded</dt>
          <dd>
            <time dateTime={entry.recordedAt}>{entry.recordedAt}</time>
          </dd>
        </dl>
        <ForgetEntry entry={entry} busy={busy} onForget={onForget} />
      </details>
      {local && (
        <Link prefetch={false} className="app-focus rounded text-info underline underline-offset-2" href={href}>
          View source
        </Link>
      )}
    </div>
  )
}

function MemoryCard({ entry, environment, busy, onForget }: CardProps) {
  const { status, kind, fresh } = entry
  return (
    <li
      className="space-y-2 rounded-xl border border-border bg-muted/30 p-3"
      data-memory-id={entry.id}
      data-memory-kind={kind}
      data-memory-status={status}
      data-memory-fresh={fresh}
    >
      <EntryStatus entry={entry} environment={environment} />
      <div>
        <h3 className="font-medium">
          {entry.subject} · {entry.property}
        </h3>
        <p className="whitespace-pre-wrap">{entry.value}</p>
      </div>
      <p className="text-xs text-muted-foreground">
        {modeLabels[entry.mode]} review{entry.reason && ' · ' + entry.reason}
      </p>
      <Provenance entry={entry} busy={busy} onForget={onForget} />
    </li>
  )
}

export function MemoryBrowser({ view, onPage, ...actions }: Props) {
  const [filter, setFilter] = useState('')
  const matching = rankMemory(view.entries, filter, true)
  const current = matching.filter(entry => entry.status !== 'SUPERSEDED' && entry.fresh)
  const history = matching.filter(entry => entry.status === 'SUPERSEDED' || (!view.before && !entry.fresh))
  const routes = new Set(current.map(entry => entry.route).filter(Boolean))
  function card(entry: Entry) {
    const environment = entry.environmentId
      ? view.environments.find(env => env.id === entry.environmentId)?.name || entry.environmentId
      : 'Project-wide'
    return <MemoryCard key={entry.id} {...actions} environment={environment} entry={entry} />
  }
  return (
    <div className="space-y-3">
      <Input
        type="search"
        aria-label="Filter memory"
        placeholder="Filter by subject, property, value, route or ID"
        value={filter}
        onChange={event => setFilter(event.target.value)}
      />
      {view.before && (
        <Button type="button" size="sm" variant="outline" disabled={actions.busy} onClick={() => onPage()}>
          Back to current memory
        </Button>
      )}
      {(history.length > 0 || view.older || view.before) && (
        <details key={view.before ?? 'recent'} open={Boolean(view.before)} className="space-y-2">
          <summary className="app-focus cursor-pointer rounded text-muted-foreground">
            History ({history.length} on this page)
          </summary>
          <ul className="space-y-2" aria-label="Project memory history">
            {history.map(card)}
          </ul>
          {view.older && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={actions.busy}
              onClick={() => onPage(view.older)}
            >
              Older claims
            </Button>
          )}
        </details>
      )}
      {!view.before && (
        <>
          {routes.size > 1 && (
            <p className="text-xs text-warning">Multiple pages match. Check the route before applying a rule.</p>
          )}
          {current.length ? (
            <ul className="space-y-2" aria-label="Current project memory">
              {current.map(card)}
            </ul>
          ) : (
            <p className="text-muted-foreground">No current entries match.</p>
          )}
        </>
      )}
    </div>
  )
}
