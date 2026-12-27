import { StatusBadge } from '@/components/ui/status-badge'
import type { FailureKind, SortedFailure } from '@/lib/test-failure/sort-failure'

const labels = {
  BUG: { label: 'Likely a bug', tone: 'danger' },
  CHANGED_PAGE: { label: 'Page probably changed', tone: 'info' },
  FLAKY: { label: 'Likely flaky', tone: 'warning' },
  ENVIRONMENT: { label: 'Environment problem', tone: 'warning' },
  PERMISSION: { label: 'Permission needed', tone: 'neutral' },
  UNCLEAR: { label: 'Cause unclear', tone: 'neutral' },
} as const satisfies Record<FailureKind, { label: string; tone: string }>

export function FailureSummary({ failure }: { failure: SortedFailure }) {
  return (
    <div role="group" aria-label="What went wrong" className="my-2 space-y-1 text-sm [overflow-wrap:anywhere]">
      <StatusBadge {...labels[failure.kind]} />
      <p>{failure.happened}</p>
      <p className="text-muted-foreground">{failure.why}</p>
      <p>
        <span className="font-medium">Next: </span>
        {failure.next}
      </p>
    </div>
  )
}
