import { readReportJourneyAssertion } from '@/services/report/journey-assertion-lineage'

export async function ApprovedAssertion({
  reportId,
  reportStepId,
  targetProjectId,
}: {
  reportId: string
  reportStepId: string
  targetProjectId: string
}) {
  const assertion = await readReportJourneyAssertion({ reportId, reportStepId, targetProjectId })
  if (!assertion) {
    return (
      <p className="rounded-lg border border-border bg-muted/30 p-3 text-sm text-muted-foreground">
        The approved assertion could not be verified for this step. The report does not have complete, verifiable
        Journey approval and execution evidence for this result.
      </p>
    )
  }

  return (
    <>
      <a
        className="app-focus block w-fit rounded-sm text-sm text-info underline underline-offset-4"
        href="#approved-assertion"
      >
        View approved assertion
      </a>
      <section
        id="approved-assertion"
        aria-labelledby="approved-assertion-heading"
        tabIndex={-1}
        className="app-focus scroll-mt-4 space-y-3 rounded-lg border border-border p-3"
      >
        <h3 id="approved-assertion-heading" className="text-sm font-semibold">
          Approved scenario and assertion
        </h3>
        <p className="break-words text-sm font-medium">
          {assertion.scenarioTitle} · Portfolio revision {assertion.portfolioRevision}
        </p>
        <dl className="space-y-2 break-words text-sm">
          <div>
            <dt className="text-muted-foreground">Scenario revision</dt>
            <dd className="font-mono text-xs">{assertion.scenarioRevisionId}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Approved step</dt>
            <dd className="whitespace-pre-wrap">{assertion.step.action}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Expected outcome</dt>
            <dd className="whitespace-pre-wrap">{assertion.step.expected}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Recorded approval</dt>
            <dd className="font-mono text-xs">{assertion.approvalId}</dd>
            <dd>
              <time dateTime={assertion.approvedAt.toISOString()}>{assertion.approvedAt.toLocaleString()}</time>
            </dd>
          </div>
        </dl>
        <details className="text-xs text-muted-foreground">
          <summary className="app-focus w-fit cursor-pointer rounded-sm">Execution lineage</summary>
          <dl className="mt-2 space-y-1 break-all">
            <div>
              <dt>Approved step ID</dt>
              <dd className="font-mono">{assertion.step.stepId}</dd>
            </div>
            <div>
              <dt>Execution attempt</dt>
              <dd className="font-mono">{assertion.attemptId}</dd>
            </div>
            <div>
              <dt>Sealed evidence receipt</dt>
              <dd className="font-mono">{assertion.evidenceReceiptId}</dd>
            </div>
          </dl>
        </details>
      </section>
    </>
  )
}
