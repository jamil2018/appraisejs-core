import { StatusBadge } from '@/components/ui/status-badge'
import { failureLabels } from '@/lib/test-failure/labels'
import type { FailureKind, SortedFailure } from '@/lib/test-failure/sort-failure'

const tones = {
  BUG: 'danger',
  CHANGED_PAGE: 'info',
  FLAKY: 'warning',
  ENVIRONMENT: 'warning',
  PERMISSION: 'neutral',
  UNCLEAR: 'neutral',
} as const satisfies Record<FailureKind, string>

export function FailureSummary({ failure }: { failure: SortedFailure }) {
  return (
    <div role="group" aria-label="What went wrong" className="my-2 space-y-1 text-sm [overflow-wrap:anywhere]">
      <StatusBadge label={failureLabels[failure.kind]} tone={tones[failure.kind]} />
      <p>{failure.happened}</p>
      <p className="text-muted-foreground">{failure.why}</p>
      <p>
        <span className="font-medium">Next: </span>
        {failure.next}
      </p>
    </div>
  )
}
