'use client'

import { EvidenceDisclosure } from '@/components/data-state/evidence-disclosure'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import { useHydrated } from '@/hooks/use-hydrated'
import { rerunApprovalText } from '@/lib/conversation/rerun-review'
import { journeyArtifactViewerHref } from '@/lib/quality-journey/artifact-viewer'
import { withProjectScope } from '@/lib/project-scope'
import type { readHistoricalRerun } from '@/services/test-run/historical-rerun-service'
import { historicalRerunAction } from './historical-rerun-action'

type Review = NonNullable<Awaited<ReturnType<typeof readHistoricalRerun>>>
type RerunRequest = {
  testRunId: string
  projectId: string
  reviewHash: string
  scenarioRevisionId?: string
  chat?: { conversationId: string; messageId: string }
}
type ReadyReview = Extract<Review, { status: 'ready' }>
type Result = Awaited<ReturnType<typeof historicalRerunAction>>

export function RerunButton({ request }: { request: RerunRequest }) {
  const [result, setResult] = useState<Result>()
  const hydrated = useHydrated()
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  function submit() {
    startTransition(async () => {
      try {
        setResult(await historicalRerunAction(request))
        router.refresh()
      } catch {
        setResult({
          status: 'error',
          message: request.chat
            ? 'The response was interrupted. Refresh this saved review to check its state.'
            : 'The response was interrupted. Reopen the run to recover its saved state.',
        })
      }
    })
  }
  return (
    <div className="space-y-2">
      {result?.status === 'error' && (
        <p role="alert" className="text-danger">
          {result.message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!hydrated || pending || result?.status === 'started'} onClick={submit}>
          {pending ? 'Starting…' : rerunApprovalText}
        </Button>
        {request.chat && result?.status === 'error' && (
          <Button size="sm" variant="outline" onClick={() => router.refresh()}>
            Refresh saved review
          </Button>
        )}
      </div>
    </div>
  )
}

/** Everything one “Allow and rerun” covers. */
function RerunScope({ review }: { review: ReadyReview }) {
  return (
    <>
      <h2 className="font-medium">{review.scenarioTitle}</h2>
      <ul className="list-disc space-y-1 pl-5" aria-label="Approved steps">
        {review.steps.map(step => (
          <li key={step.stepId}>
            {step.action} — {step.expected}
          </li>
        ))}
      </ul>
      <p className="break-words text-muted-foreground">
        {review.environmentName} · {review.environmentUrl} · {review.browserEngine}
      </p>
      <h3 className="font-medium">If you allow it</h3>
      <ol className="list-decimal space-y-1 pl-5">
        {review.checksPagesFirst && (
          <li>
            Appraise opens the approved pages and tries the selected actions, to check that they still match. It holds
            back anything that would change data.
          </li>
        )}
        <li>The test runs once with its approved steps.</li>
        <li>
          {review.autonomy === 'FULL'
            ? 'This Journey is set to “Full autonomy”, so the test can change data without asking you. That includes orders, payments and deletions.'
            : 'If the test is about to change data, it stops and asks you first.'}
        </li>
      </ol>
      <EvidenceDisclosure title="Original approval and execution" compact>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          <dt>Scenario</dt>
          <dd className="break-all">
            Portfolio revision {review.portfolioRevision} · {review.scenarioRevisionId}
          </dd>
          <dt>Approval</dt>
          <dd className="break-all">{review.approvalId}</dd>
          <dt>Prepared capsule</dt>
          <dd className="break-all">{review.preparedCapsuleId}</dd>
          <dt>Attempt</dt>
          <dd className="break-all">{review.attemptId}</dd>
          <dt>Evidence receipt</dt>
          <dd className="break-all">{review.receiptId}</dd>
          <dt>Effects</dt>
          <dd>{review.actions.map(action => action.replaceAll('_', ' ').toLowerCase()).join(', ')}</dd>
          {review.nativeTarget && (
            <>
              <dt>Runner</dt>
              <dd>
                Native {review.nativeTarget === 'playwright' ? 'Playwright' : 'Selenium'}
                {review.nativePreflight && ' · Typed v1 preflight'}
              </dd>
            </>
          )}
        </dl>
      </EvidenceDisclosure>
    </>
  )
}

export function HistoricalRerunControl({
  review,
  testRunId,
  projectId,
  artifactView,
  chat,
}: {
  review: Review
  testRunId: string
  projectId: string
  artifactView: boolean
  chat?: { conversationId: string; messageId: string }
}) {
  // In chat the person has just asked for this review, so it opens at once.
  const [expanded, setExpanded] = useState(Boolean(chat))
  const hydrated = useHydrated()
  if (review.status === 'started')
    return review.successorRunId ? (
      <Link
        className="app-focus text-sm font-medium underline"
        href={journeyArtifactViewerHref(
          withProjectScope(`/test-runs/${encodeURIComponent(review.successorRunId)}`, projectId),
          artifactView,
        )}
      >
        View rerun
      </Link>
    ) : (
      <p role="status" className="text-sm">
        Appraise recorded the rerun. Its activity is being prepared.
      </p>
    )
  if (!expanded)
    return (
      <Button variant="outline" size="sm" disabled={!hydrated} onClick={() => setExpanded(true)}>
        Rerun this approved check
      </Button>
    )
  const scenarioRevisionId = review.selectedScenarioRevisionId
  return (
    <section aria-label="Rerun approved check" className="space-y-3 rounded-lg border p-4 text-sm">
      <RerunScope review={review} />
      <RerunButton
        request={{
          testRunId,
          projectId,
          reviewHash: review.reviewHash,
          ...(scenarioRevisionId && { scenarioRevisionId }),
          ...(chat && { chat }),
        }}
      />
      {!chat && (
        <Button size="sm" variant="ghost" onClick={() => setExpanded(false)}>
          Close
        </Button>
      )}
    </section>
  )
}
