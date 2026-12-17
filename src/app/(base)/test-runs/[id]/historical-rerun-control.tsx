'use client'

import { EvidenceDisclosure } from '@/components/data-state/evidence-disclosure'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import { useHydrated } from '@/hooks/use-hydrated'
import { journeyArtifactViewerHref } from '@/lib/quality-journey/artifact-viewer'
import { withProjectScope } from '@/lib/project-scope'
import type { readHistoricalRerun } from '@/services/test-run/historical-rerun-service'
import { historicalRerunAction } from './historical-rerun-action'

type Review = NonNullable<Awaited<ReturnType<typeof readHistoricalRerun>>>
type Result = Awaited<ReturnType<typeof historicalRerunAction>>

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
  const [expanded, setExpanded] = useState(false)
  const [result, setResult] = useState<Result>()
  const hydrated = useHydrated()
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const started = review.status === 'started' ? review : result?.status === 'started' ? result : undefined
  if (started && chat)
    return (
      <div role="status" className="space-y-2 text-sm">
        <p>Rerun recorded. Checking the successor run.</p>
        <Button variant="outline" size="sm" onClick={() => router.refresh()}>
          Refresh rerun status
        </Button>
      </div>
    )
  if (started)
    return started.successorRunId ? (
      <Link
        className="app-focus text-sm font-medium underline"
        href={journeyArtifactViewerHref(
          withProjectScope(`/test-runs/${encodeURIComponent(started.successorRunId)}`, projectId),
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
  if (review.status !== 'ready') return null
  const scenarioRevisionId = review.selectedScenarioRevisionId
  const permission = result?.status === 'permission' ? result : undefined
  function submit(reviewHash: string) {
    startTransition(async () => {
      try {
        const next = await historicalRerunAction({
          testRunId,
          projectId,
          reviewHash,
          ...(scenarioRevisionId && { scenarioRevisionId }),
          ...(chat && { chat }),
          ...(permission ? { permission: permission.permission } : {}),
        })
        setResult(next)
        if (chat && next.status === 'started') router.refresh()
      } catch {
        setResult({
          status: 'error',
          message: chat
            ? 'The response was interrupted. Refresh this saved review to check its state.'
            : 'The response was interrupted. Reopen the run to recover its saved state.',
        })
      }
    })
  }
  if (!expanded)
    return (
      <Button variant="outline" size="sm" disabled={!hydrated} onClick={() => setExpanded(true)}>
        Rerun this approved check
      </Button>
    )
  return (
    <section aria-label="Rerun approved check" className="space-y-3 rounded-lg border p-4 text-sm">
      <h2 className="font-medium">{review.scenarioTitle}</h2>
      <p>
        Portfolio revision {review.portfolioRevision} · {review.scenarioRevisionId}
      </p>
      <h3 className="font-medium">Reuse original approved steps</h3>
      <ul className="list-disc space-y-1 pl-5">
        {review.steps.map(step => (
          <li key={step.stepId}>
            {step.action} — {step.expected}
          </li>
        ))}
      </ul>
      <EvidenceDisclosure title="Original approval and execution" compact>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          <dt>Approval</dt>
          <dd className="break-all">{review.approvalId}</dd>
          <dt>Prepared capsule</dt>
          <dd className="break-all">{review.preparedCapsuleId}</dd>
          <dt>Attempt</dt>
          <dd className="break-all">{review.attemptId}</dd>
          <dt>Evidence receipt</dt>
          <dd className="break-all">{review.receiptId}</dd>
        </dl>
      </EvidenceDisclosure>
      <h3 className="font-medium">Original target</h3>
      <p className="break-words">
        {review.environmentName} · {review.environmentUrl} · {review.browserEngine}
      </p>
      {permission && (
        <div role="status">
          <h3 className="font-medium">Run permission</h3>
          {permission.nativeTarget && (
            <p>Runner · Native {permission.nativeTarget === 'playwright' ? 'Playwright' : 'Selenium'}</p>
          )}
          {permission.nativePreflight && <p>Preflight · Typed v1</p>}
          <p>Allow one new execution with these actions?</p>
          <ul className="list-disc pl-5">
            {permission.actions.map(action => (
              <li key={action}>{action.replaceAll('_', ' ').toLowerCase()}</li>
            ))}
          </ul>
        </div>
      )}
      {result?.status === 'error' && <p role="alert">{result.message}</p>}
      {chat && result?.status === 'error' && (
        <Button size="sm" variant="outline" onClick={() => router.refresh()}>
          Refresh saved review
        </Button>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={pending} onClick={() => submit(review.reviewHash)}>
          {permission ? 'Allow and rerun' : 'Review run permission'}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() => {
            setExpanded(false)
            setResult(undefined)
          }}
        >
          Close
        </Button>
      </div>
    </section>
  )
}
