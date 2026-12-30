import { StatusBadge } from '@/components/ui/status-badge'
import type { JourneyAutonomy } from '@/lib/quality-journey/autonomy'
import type { DesignerView } from '@/lib/quality-journey/designer'
import { hardToUndo } from '../../../../../packages/cucumber-runtime/src/sensitive-actions.ts'

type Observation = DesignerView['observations'][number]
type Check = DesignerView['checks'][number]

function instant(value: string) {
  return <time dateTime={value}>{value.slice(0, 19).replace('T', ' ')} UTC</time>
}

export function BrowserState({ observation }: { observation: Observation }) {
  const named = observation.tree.filter(node => node.name)
  const unnamed = observation.tree.length - named.length
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        {observation.route} · {instant(observation.capturedAt)}
      </p>
      {!observation.complete && (
        <p className="text-xs text-warning">Partial page. Missing controls cannot be ruled out.</p>
      )}
      {named.length > 0 && (
        <ol
          aria-label="Observed page structure"
          className="max-h-56 divide-y overflow-auto rounded-lg border px-3 text-sm"
        >
          {named.map((node, index) => (
            <li key={index} className="flex flex-wrap items-baseline gap-x-2 py-1.5">
              <span className="text-xs text-muted-foreground">
                {node.region} · {node.role}
              </span>
              <span>{node.name}</span>
              {!node.enabled && ['button', 'link', 'searchbox', 'textbox'].includes(node.role) && (
                <span className="text-xs text-muted-foreground">Unavailable in this view</span>
              )}
            </li>
          ))}
        </ol>
      )}
      {unnamed > 0 && (
        <p className="text-xs text-muted-foreground">
          {unnamed} {unnamed === 1 ? 'element has' : 'elements have'} no saved label. To protect private page content,
          Appraise keeps only labels approved for the check and recognized search labels.
        </p>
      )}
    </div>
  )
}

/** The change was held during design. The run asks a person before it is sent, except at full autonomy. */
export function AsksDuringRun({
  request,
  control = '',
  autonomy,
}: {
  request?: string
  control?: string
  autonomy?: JourneyAutonomy
}) {
  if (!request) return null
  const [method, path = ''] = request.split(' ')
  return (
    <p className="text-warning">
      {autonomy === 'FULL'
        ? `This test changes data. It sends ${request} without asking you.`
        : `This test changes data. The run pauses and asks you before it sends ${request}.`}
      {hardToUndo(control, { method, path }) && ' It may be impossible to undo.'}
    </p>
  )
}

export function EvidenceLinks({ observations, ids }: { observations: Observation[]; ids: string[] }) {
  const available = ids.flatMap(id => observations.filter(observation => observation.id === id))
  return available.length ? (
    <div className="space-y-1">
      {available.map((observation, index) => (
        <details key={observation.id} className="space-y-1">
          <summary className="app-focus w-fit cursor-pointer rounded text-xs text-selection">
            View observation {index + 1} · {observation.route}
          </summary>
          <BrowserState observation={observation} />
        </details>
      ))}
    </div>
  ) : (
    <p className="text-xs text-muted-foreground">No retained page observation is available.</p>
  )
}

export function DesignEvidence({ view, action }: { view: DesignerView; action?: (check: Check) => React.ReactNode }) {
  const latest = view.observations.at(-1)
  const checkpoint = view.checkpoints.at(-1)
  return (
    <>
      {checkpoint && (
        <details>
          <summary className="app-focus w-fit cursor-pointer rounded text-sm">
            Latest checkpoint ·{' '}
            {view.issues?.some(i => i.open)
              ? 'Unverified checks'
              : checkpoint.operation.replaceAll('_', ' ').toLowerCase() + ' · ' + checkpoint.status.toLowerCase()}
          </summary>
          <ol
            aria-label="Design checkpoints"
            className="mt-2 max-h-44 space-y-1 overflow-y-auto text-xs text-muted-foreground"
          >
            {view.checkpoints.map((item, index) => (
              <li key={index}>
                {instant(item.time)} · {item.operation.replaceAll('_', ' ').toLowerCase()} · {item.status.toLowerCase()}
              </li>
            ))}
          </ol>
        </details>
      )}
      {latest && view.status !== 'RUNNING' && (
        <details className="space-y-2">
          <summary className="app-focus w-fit cursor-pointer rounded text-sm">Browser preview · {latest.route}</summary>
          <BrowserState observation={latest} />
        </details>
      )}
      {view.questions.some(q => !q.open && q.choice) && (
        <details className="space-y-2 text-sm">
          <summary className="app-focus w-fit cursor-pointer rounded">Previous design answers</summary>
          {view.questions
            .filter(q => !q.open && q.choice)
            .map(q => (
              <div key={q.id}>
                <p>
                  {view.probes.find(p => p.id === q.probeId)?.expected ?? q.current} · {q.choice}
                </p>
                {q.note && <p className="whitespace-pre-wrap text-muted-foreground">{q.note}</p>}
              </div>
            ))}
        </details>
      )}
      {view.checks.length > 0 && (
        <details className="space-y-2">
          <summary className="app-focus w-fit cursor-pointer rounded text-sm">
            Product knowledge and evidence ({view.checks.length})
          </summary>
          <p className="text-xs text-muted-foreground">
            Design checks describe what the browser saw during this Journey. The test run collects separate evidence.
          </p>
          <ul className="divide-y text-sm">
            {view.checks.map(check => (
              <li key={check.id} className="space-y-2 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <strong>{check.subject}</strong>
                  <StatusBadge
                    tone={check.status === 'VERIFIED' ? 'success' : 'warning'}
                    label={
                      check.status === 'VERIFIED'
                        ? check.reused
                          ? 'Verified again'
                          : 'Verified'
                        : check.status === 'ACTION_OBSERVED'
                          ? 'Action observed'
                          : check.status.toLowerCase()
                    }
                  />
                </div>
                <p>{check.signal}</p>
                {check.asksBefore && <p className="text-warning">Changes data · {check.asksBefore}</p>}
                <EvidenceLinks ids={check.observationIds} observations={view.observations} />
                <details className="text-xs text-muted-foreground">
                  <summary className="app-focus w-fit cursor-pointer rounded">Technical details</summary>
                  <p>Claim revision · {check.claimRevisionId}</p>
                  <p>Verification · {check.id}</p>
                </details>
                {action?.(check)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  )
}
