'use client'

import { Check } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { useHydrated } from '@/hooks/use-hydrated'

import type { AnalysisRevisionView } from './quality-journey-view-model'

type ExactAnalysisReviewProps = {
  approvalBlockedReason?: string
  analysis: AnalysisRevisionView
  canReview: boolean
  error: string | null
  isPending: boolean
  onApprove: () => void
  unresolvedQuestionIds: string[]
}

function RecordedDecision({ decision }: { decision: AnalysisRevisionView['decision'] }) {
  if (!decision) return null

  return (
    <div className="rounded-xl bg-success-surface/65 px-3 py-2 text-sm">
      <p className="font-medium text-success">{decision.decision.toLocaleLowerCase()} decision recorded</p>
    </div>
  )
}

function ReviewActions({
  approvalBlockedReason,
  canReview,
  isPending,
  onApprove,
  unresolvedQuestionIds,
}: Omit<ExactAnalysisReviewProps, 'analysis' | 'error'>) {
  const hasUnresolvedQuestions = unresolvedQuestionIds.length > 0

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={isPending || !canReview || hasUnresolvedQuestions || Boolean(approvalBlockedReason)}
          onClick={onApprove}
          type="button"
        >
          {!isPending && <Check aria-hidden="true" />}
          {isPending ? 'Recording…' : 'Approve criteria'}
        </Button>
      </div>
      {approvalBlockedReason ? <p className="text-sm text-warning">{approvalBlockedReason}</p> : null}
      {hasUnresolvedQuestions ? (
        <p className="text-sm text-warning">
          {`Answer ${unresolvedQuestionIds.length} required question${unresolvedQuestionIds.length === 1 ? '' : 's'} before`}
          approval.
        </p>
      ) : null}
    </>
  )
}

export function ExactAnalysisReview({
  approvalBlockedReason,
  analysis,
  canReview,
  error,
  isPending,
  onApprove,
  unresolvedQuestionIds,
}: ExactAnalysisReviewProps) {
  // Before the page is interactive, a click would be lost without a word.
  const hydrated = useHydrated()
  return (
    <div className="space-y-3 border-t border-border/45 pt-4">
      {analysis.decision ? <RecordedDecision decision={analysis.decision} /> : null}
      {analysis.decision ? null : (
        <ReviewActions
          approvalBlockedReason={approvalBlockedReason}
          canReview={canReview && hydrated}
          isPending={isPending}
          onApprove={onApprove}
          unresolvedQuestionIds={unresolvedQuestionIds}
        />
      )}
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
