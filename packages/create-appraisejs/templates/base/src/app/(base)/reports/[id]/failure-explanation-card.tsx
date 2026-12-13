'use client'

import { EvidenceDisclosure } from '@/components/data-state/evidence-disclosure'
import Link from 'next/link'
import { useEffect, useRef, useState, useTransition } from 'react'

import { explainReportFailureAction } from '@/actions/reports/failure-explanation-action'
import { Button } from '@/components/ui/button'
import { useHydrated } from '@/hooks/use-hydrated'
import { moduleExecutionHref } from '@/lib/module-execution-location'
import { journeyArtifactViewerHref } from '@/lib/quality-journey/artifact-viewer'
import type { ReportFailureExplanationView } from '@/lib/report-failure-explanation'
import { reportStepEvidenceHref } from '@/lib/report-step-evidence'

type Props = {
  view: ReportFailureExplanationView
  projectId: string
  reportId: string
  reportStepId: string
  artifactView: boolean
  evidenceScope?: Parameters<typeof reportStepEvidenceHref>[3]
}

const citationClass = 'app-focus w-fit rounded-sm text-info underline underline-offset-4'

export function FailureExplanationCard({
  view,
  projectId,
  reportId,
  reportStepId,
  artifactView,
  evidenceScope,
}: Props) {
  const hydrated = useHydrated()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const requested = useRef(false)
  useEffect(() => {
    if (requested.current && view.status === 'saved') {
      heading.current?.focus({ preventScroll: true })
      requested.current = false
    }
  }, [view.status])
  const { explanation, evidenceKey } = view
  if (!evidenceKey && (view.status === 'stale' || view.status === 'unverified')) {
    return (
      <p className="mt-2 text-sm text-muted-foreground">
        {view.status === 'stale'
          ? 'The saved explanation’s sources can no longer be verified for this attempt. Inspect the recorded step and run diagnostics.'
          : 'There is insufficient evidence to explain this failure against an approved check. Inspect the recorded step and run diagnostics.'}
      </p>
    )
  }
  if (!explanation || view.status !== 'saved') {
    return (
      <div className="mt-2 space-y-2">
        {view.status === 'stale' && (
          <p className="text-sm text-muted-foreground">
            The sources have changed since the earlier explanation was saved.
          </p>
        )}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={!hydrated || pending || !evidenceKey}
          onClick={() => {
            if (!evidenceKey) return
            requested.current = true
            setError('')
            startTransition(async () => {
              try {
                const response = await explainReportFailureAction({
                  projectId,
                  reportId,
                  reportStepId,
                  expectedEvidenceKey: evidenceKey,
                })
                if (!response.success) setError(response.error ?? 'Reopen the report and retry.')
              } catch {
                setError('The response was interrupted. Reopen the report or retry to recover the saved explanation.')
              }
            })
          }}
        >
          {pending
            ? 'Explaining…'
            : view.status === 'stale'
              ? 'Explain using updated evidence'
              : 'Explain this failure'}
        </Button>
        {error && (
          <p role="alert" className="mt-1 text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    )
  }
  const { sources } = explanation
  const stepHref = journeyArtifactViewerHref(
    reportStepEvidenceHref(projectId, reportId, reportStepId, evidenceScope),
    artifactView,
  )
  const approvalHref = stepHref.replace(/#step-evidence$/, '#approved-assertion')
  const runHref = journeyArtifactViewerHref(
    moduleExecutionHref(`/test-runs/${encodeURIComponent(sources.testRunId)}`, projectId, evidenceScope?.moduleId, {
      filter: evidenceScope?.filter,
    }),
    artifactView,
  )
  return (
    <section
      aria-label="Failure explanation"
      className="mt-3 space-y-3 rounded-lg border border-border bg-card p-3 text-sm"
    >
      <h3 ref={heading} tabIndex={-1} className="app-focus w-fit rounded-sm font-semibold">
        Failure explanation
      </h3>
      <dl className="grid gap-2 break-words">
        <div>
          <dt className="font-medium">Approved expectation</dt>
          <dd className="whitespace-pre-wrap">{explanation.expected}</dd>
        </div>
        <div>
          <dt className="font-medium">Observed</dt>
          <dd className="whitespace-pre-wrap">{explanation.observed}</dd>
        </div>
        {explanation.hypothesis && (
          <div>
            <dt className="font-medium">Hypothesis</dt>
            <dd>{explanation.hypothesis}</dd>
          </div>
        )}
        <div>
          <dt className="font-medium">Next step</dt>
          <dd>{explanation.nextStep}</dd>
        </div>
        <div>
          <dt className="font-medium">Unknowns</dt>
          <dd>{explanation.uncertainty}</dd>
        </div>
      </dl>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <Link prefetch={false} className={citationClass} href={approvalHref}>
          Approved step
        </Link>
        <Link prefetch={false} className={citationClass} href={stepHref}>
          Observed step
        </Link>
        <Link prefetch={false} className={citationClass} href={runHref}>
          Execution attempt
        </Link>
      </div>
      <EvidenceDisclosure title="Evidence citations" compact>
        <dl className="mt-2 space-y-1">
          {[
            ['Report', sources.reportId],
            ['Sealed report hash', sources.reportHash],
            ['Report step', sources.reportStepId],
            ['Execution attempt', sources.attemptId],
            ['Evidence receipt', sources.evidenceReceiptId],
            ['Scenario revision', sources.scenarioRevisionId],
            ['Approved step', sources.approvedStepId],
            ['Approval', sources.approvalId],
            ['Triage revision', sources.triageReportRevisionId],
            ['Triage report hash', sources.triageReportHash],
            ['Triage finding', sources.findingId],
          ].flatMap(([label, value]) =>
            value
              ? [
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd className="break-all font-mono">{value}</dd>
                  </div>,
                ]
              : [],
          )}
        </dl>
      </EvidenceDisclosure>
    </section>
  )
}
