import Link from 'next/link'
import { notFound } from 'next/navigation'
import { BackLink } from '@/components/navigation/back-link'
import PageHeader from '@/components/typography/page-header'
import { requireActiveProject } from '@/lib/active-project'
import { withProjectScope } from '@/lib/project-scope'
import { reportStepEvidenceHref } from '@/lib/report-step-evidence'
import { readReleaseReview } from '@/services/journey-stage/release-review'

export default async function ReleaseReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ journeyId: string; testRunId: string }>
  searchParams: Promise<{ project?: string; scenarioRevisionId?: string }>
}) {
  const [{ journeyId, testRunId }, query] = await Promise.all([params, searchParams])
  const project = await requireActiveProject(query.project)
  const review = await readReleaseReview({
    targetProjectId: project.id,
    journeyId,
    testRunId,
    scenarioRevisionId: query.scenarioRevisionId,
  })
  if (!review) notFound()
  const verified = review.status === 'verified' ? review : null
  const back = withProjectScope(`/quality-journeys/${encodeURIComponent(journeyId)}`, project.id)
  return (
    <div className="mx-auto max-w-2xl space-y-5 p-4">
      <BackLink href={back + '#run-results'}>Back to Journey results</BackLink>
      <PageHeader>Release sign-off preview</PageHeader>
      <section className="space-y-2 rounded-xl border p-4">
        <h2 className="font-semibold">Test result</h2>
        {verified ? (
          <>
            <p>
              {verified.result === 'PASSED' ? 'Passed' : 'Failed'} · {verified.approval.scenarioTitle}
            </p>
            {verified.failedStep && <p>Expected: {verified.failedStep.expected}</p>}
            <Link
              className="app-focus text-sm underline"
              href={
                verified.failedStep
                  ? reportStepEvidenceHref(project.id, verified.reportId, verified.failedStep.id)
                  : withProjectScope(`/reports/${encodeURIComponent(verified.reportId)}`, project.id)
              }
            >
              {verified.failedStep ? 'Open failed step and approval' : 'Open run report'}
            </Link>
            <details>
              <summary className="cursor-pointer text-sm">Original approval and execution</summary>
              <dl className="mt-2 grid gap-1 break-all text-sm">
                {Object.entries({
                  'Approved revision': verified.approval.scenarioRevisionId,
                  Approval: verified.approval.approvalId,
                  'Prepared capsule': verified.approval.preparedCapsuleId,
                  Attempt: verified.approval.attemptId,
                  'Evidence receipt': verified.approval.receiptId,
                }).map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </details>
          </>
        ) : (
          <p>Evidence unavailable</p>
        )}
      </section>
      <section className="space-y-2 rounded-xl border p-4">
        <h2 className="font-semibold">Accepted risk</h2>
        {verified?.risk.status === 'accepted' ? (
          <>
            <p>{verified.risk.rationale}</p>
            <ul className="list-disc pl-5">
              {verified.risk.items.map(item => (
                <li key={item.id}>{item.summary}</li>
              ))}
            </ul>
            <p className="break-all text-sm text-muted-foreground">
              Closure {verified.risk.closureId} · Report revision {verified.risk.reportRevisionId}
            </p>
          </>
        ) : (
          <p>
            {!verified || verified.risk.status === 'unavailable'
              ? 'Risk evidence unavailable'
              : 'No risk acceptance recorded for this result.'}
          </p>
        )}
      </section>
      <section className="space-y-2 rounded-xl border p-4">
        <h2 className="font-semibold">Deployment approval</h2>
        <p>No deployment approval recorded.</p>
      </section>
    </div>
  )
}
