import Link from 'next/link'

import { withProjectScope } from '@/lib/project-scope'
import { StatusBadge } from '@/components/ui/status-badge'
import { selectEvidenceStep } from '@/lib/conversation/journey-evidence'
import type { ConversationJourneyEvidenceRun } from '@/services/conversation/conversation-journey-evidence'

const outcomes = {
  PASSED: { label: 'Passed', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
  SKIPPED: { label: 'Skipped', tone: 'neutral' },
  UNVERIFIED: { label: 'Unverified', tone: 'warning' },
} as const

const unverifiedReasons: Record<NonNullable<ConversationJourneyEvidenceRun['reason']>, string> = {
  RUN_CANCELLED: 'The run was cancelled before Appraise could verify the outcome.',
  RUN_IN_PROGRESS: 'The run is still in progress.',
  EVIDENCE_MISSING: 'Appraise has no sealed evidence for this run.',
  EVIDENCE_INVALID: 'Appraise could not verify the recorded evidence.',
  REPORT_MISSING: 'The recorded run has no report.',
  REPORT_AMBIGUOUS: 'Appraise could not identify one report for this run.',
  REPORT_INCOMPLETE: 'Step evidence is incomplete.',
  OUTCOME_UNCORROBORATED: 'The report does not confirm the recorded outcome.',
}

export function ChatJourneyResultCard({
  id,
  runs,
  journeyHref,
  scope,
}: {
  id?: string
  runs: readonly ConversationJourneyEvidenceRun[]
  scope?: { projectId: string; journeyId: string }
  journeyHref?: string
}) {
  const evidence = selectEvidenceStep(runs)
  const counts = {
    passed: runs.filter(run => run.outcome === 'PASSED').length,
    failed: runs.filter(run => run.outcome === 'FAILED').length,
    skipped: runs.filter(run => run.outcome === 'SKIPPED').length,
    unverified: runs.filter(run => run.outcome === 'UNVERIFIED').length,
  }
  const outcomeSummary = [
    counts.passed && `${counts.passed} passed`,
    counts.failed && `${counts.failed} failed`,
    counts.skipped && `${counts.skipped} skipped`,
    counts.unverified && `${counts.unverified} unverified`,
  ].filter(Boolean)

  return (
    <article
      aria-label="Result and evidence"
      className="app-focus journey-chat-surface space-y-4 px-4 py-4 sm:px-5"
      id={id}
      tabIndex={id ? -1 : undefined}
    >
      <div className="space-y-1">
        <h2 className="text-sm font-semibold">Result and evidence</h2>
        <p className="text-sm text-muted-foreground">
          {outcomeSummary.length ? outcomeSummary.join(' · ') : 'No recorded results yet.'}
        </p>
      </div>
      <ul aria-label="Recorded results" className="space-y-2 text-sm">
        {runs.map((run, index) => {
          const failure = run.outcome === 'FAILED' ? run.steps.find(step => step.status === 'FAILED') : undefined
          const skipped = run.outcome !== 'UNVERIFIED' ? run.steps.filter(step => step.status === 'SKIPPED').length : 0
          return (
            <li key={run.testRunId} className="space-y-2 rounded-xl border border-border/35 bg-muted/30 px-3 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words font-medium">{run.title ?? `Test run ${index + 1}`}</span>
                <StatusBadge {...outcomes[run.outcome]} />
              </div>
              {failure && (
                <div className="space-y-1 border-l-2 border-danger-border/60 pl-3">
                  <p className="break-words font-medium">{failure.label}</p>
                  {failure.errorMessage && <p className="break-words text-muted-foreground">{failure.errorMessage}</p>}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                    <Link
                      href={failure.reportHref}
                      className="app-focus rounded-sm text-info underline underline-offset-4"
                    >
                      Step evidence
                    </Link>
                    {failure.screenshotHref && (
                      <Link
                        href={failure.screenshotHref}
                        className="app-focus rounded-sm text-info underline underline-offset-4"
                      >
                        Screenshot
                      </Link>
                    )}
                  </div>
                </div>
              )}
              {skipped > 0 && (
                <p className="text-muted-foreground">
                  {skipped === 1 ? '1 step skipped.' : `${skipped} steps skipped.`}
                </p>
              )}
              {scope && run.status === 'COMPLETED' && (
                <a
                  className="app-focus text-xs text-info underline underline-offset-4"
                  href={withProjectScope(
                    `/quality-journeys/${encodeURIComponent(scope.journeyId)}/release-review/${encodeURIComponent(run.testRunId)}`,
                    scope.projectId,
                  )}
                >
                  Release sign-off preview
                </a>
              )}
              {run.reason && <p className="text-muted-foreground">{unverifiedReasons[run.reason]}</p>}
            </li>
          )
        })}
      </ul>
      {(evidence || journeyHref) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {evidence && (
            <Link
              href={evidence.step.reportHref}
              className="app-focus rounded-sm text-sm text-info underline underline-offset-4"
            >
              Show me where
            </Link>
          )}
          {journeyHref && (
            <Link
              href={journeyHref}
              className="app-focus rounded-sm text-sm text-muted-foreground underline underline-offset-4"
            >
              Open Journey results
            </Link>
          )}
        </div>
      )}
    </article>
  )
}
