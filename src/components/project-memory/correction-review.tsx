import { Button } from '@/components/ui/button'
import { canRecord } from '@/services/project-memory/types'
import type { Entry, ReviewDecision, View } from '@/services/project-memory/types'

type Props = {
  view: View
  sourceId?: string
  busy: boolean
  decide: (input: ReviewDecision) => void
}

function citation(entry: Entry) {
  return (
    <p>
      {entry.subject} · {entry.property} · {entry.value}{' '}
      <a className="underline" href={entry.href} title={entry.id}>
        Source {entry.id.slice(0, 8)}
      </a>
    </p>
  )
}

function Evidence({ candidate, recovery }: { candidate?: Entry; recovery?: { sourceId: string; value: string } }) {
  if (recovery) return <p>From your message · {recovery.value}</p>
  if (!candidate) return null
  return (
    <>
      {citation(candidate)}
      <p className="text-xs text-muted-foreground">
        Dismissing a change to the same field moves the proposed value to history. Other proposals stay unconfirmed.
      </p>
    </>
  )
}
function reviewHint(relation: string) {
  if (relation === 'UNVERIFIED') return 'Verify this uncertain statement before recording a change.'
  if (relation === 'CAPACITY')
    return 'No verified excerpt. After making room, send the correction again and review the new link before dismissing this one.'
  return 'Source unavailable'
}
function Change({
  prior,
  candidateId,
  relation,
  recovery,
  view,
  busy,
  decide,
}: Props & { prior: Entry; candidateId: string; relation: string; recovery?: { sourceId: string; value: string } }) {
  const candidate = view.entries.find(e => e.id === candidateId && e.pendingReview)
  const input = { binding: view.binding, priorId: prior.id, candidateId }
  const available = candidate || (recovery && ['RECHECK', 'CAPACITY'].includes(relation))
  const multiple = prior.reviews?.length !== 1
  return (
    <div className="space-y-1 border-t pt-2">
      <p className="text-xs text-muted-foreground">
        {relation} · {available ? 'Unconfirmed' : reviewHint(relation)}
      </p>
      <Evidence candidate={candidate} recovery={recovery} />
      <div className="flex flex-wrap gap-1">
        {available && !multiple && canRecord(view, true) && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => decide({ ...input, choice: 'replace' })}
          >
            Confirm replacement
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => decide({ ...input, choice: 'keep' })}
        >
          {multiple ? 'Dismiss this link' : 'Keep original assertion'}
        </Button>
      </div>
    </div>
  )
}

export function CorrectionReview(props: Props) {
  const { view, sourceId } = props
  const ids = new Set(view.entries.filter(e => e.sourceId === sourceId).map(e => e.id))
  return view.entries
    .filter(
      e =>
        e.reviews &&
        (!sourceId ||
          ids.has(e.id) ||
          e.reviews.some(r => ids.has(r.candidateId) || r.recovery?.sourceId === sourceId)),
    )
    .map(prior => (
      <section
        className="space-y-2 rounded-lg border border-border p-2"
        aria-label="Review possible change"
        key={prior.id}
      >
        <p className="font-medium">{prior.route || 'Project-wide'} · DISPUTED</p>
        {citation(prior)}
        <p className="text-xs text-muted-foreground">
          {prior.reason}{' '}
          {prior.reviews!.length > 1
            ? 'Dismiss other links before confirming one replacement.'
            : 'Review the scope before replacing the entire assertion.'}
        </p>
        {prior.reviews!.map(r => (
          <Change key={r.candidateId} {...props} prior={prior} {...r} />
        ))}
      </section>
    ))
}
