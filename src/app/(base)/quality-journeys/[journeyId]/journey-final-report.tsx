import Link from 'next/link'
import { StatusBadge } from '@/components/ui/status-badge'
import { withProjectScope } from '@/lib/project-scope'
import { readJourneyFinalReport } from '@/services/coordinator/journey-final-report'
import { outcomes } from './journey-outcomes'

type FinalReport = NonNullable<Awaited<ReturnType<typeof readJourneyFinalReport>>>
type Attempt = FinalReport['current']
const link = 'app-focus rounded-sm text-info underline underline-offset-4'
const summary = 'app-focus cursor-pointer rounded-sm font-medium'

function scenarioStatus(s: Attempt['requirements'][number]['scenarios'][number]) {
  return s.run ? outcomes[s.run.outcome].label : s.outcome
}

function Requirements({ attempt }: { attempt: Attempt }) {
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Requirements</h2>
      <details className="text-xs text-muted-foreground">
        <summary className={summary}>
          {attempt.approval ? 'Approved revision ' + attempt.approval.revision : 'Approval unavailable'} ·{' '}
          {attempt.startedAt.toUTCString()}
        </summary>
        <p>Execution cycle · {attempt.id}</p>
        {attempt.approval && (
          <>
            <p>Analysis · {attempt.approval.artifactRevisionId}</p>
            <p>Approval · {attempt.approval.decision?.id}</p>
          </>
        )}
      </details>
      {!attempt.requirements.length && <p className="text-warning">Approved requirement evidence unavailable.</p>}
      {attempt.requirements.map(req => (
        <details key={req.requirementId} className="rounded-xl border bg-card p-4">
          <summary className={summary}>
            <StatusBadge
              label={req.outcome}
              tone={req.outcome === 'Passed' ? 'success' : req.outcome === 'Failed' ? 'danger' : 'warning'}
            />
            <span className="ml-2 text-xs text-muted-foreground">{req.requirementId}</span>
            <span className="mt-2 block whitespace-pre-wrap">{req.statement}</span>
          </summary>
          {Array.from(new Set(req.expectations)).map(text => (
            <p className="mt-2" key={text}>
              Approved expectation · {text}
            </p>
          ))}
          {req.rationale && <p className="mt-3 text-muted-foreground">Review · {req.rationale}</p>}
          {!req.scenarios.length && <p className="mt-3">No approved scenario mapped.</p>}
          {req.scenarios.map(s => (
            <div key={s.id} className="mt-3 space-y-2 border-t pt-3">
              <h3 className="font-medium">
                {s.title} · {scenarioStatus(s)}
              </h3>
              <p className="text-xs text-muted-foreground">Scenario revision · {s.id}</p>
              {Array.from(new Set(s.expectations)).map(value => (
                <p key={value}>Expected · {value}</p>
              ))}
              {s.checks.map(check => (
                <div key={check.href + check.expected} className="border-l-2 pl-3">
                  <p>Recorded observation · {check.observation}</p>
                  <a className={link} href={check.href}>
                    View assertion step
                  </a>
                </div>
              ))}
              {s.finding?.postmortem && <p>Review observation · {s.finding.postmortem.observation}</p>}
              {!s.checks.length && !s.finding?.postmortem && (
                <p className="text-muted-foreground">No separate observation recorded.</p>
              )}
              {s.run?.steps.map((step, i) => (
                <div key={step.id}>
                  <a className={link} href={step.reportHref}>
                    {i + 1}. {step.label} · {step.status.toLowerCase()}
                  </a>
                  {step.errorMessage && <p className="mt-1 whitespace-pre-wrap text-danger">{step.errorMessage}</p>}
                </div>
              ))}
              {s.run?.reportHref && (
                <Link className={link} href={s.run.reportHref}>
                  Test Run Report · {s.run.testRunId}
                </Link>
              )}
              {s.outcome === 'UNVERIFIED' && <p className="text-warning">Run evidence unavailable or unverified.</p>}
            </div>
          ))}
        </details>
      ))}
    </section>
  )
}

function AttemptDetails({ attempt, projectId }: { attempt: Attempt; projectId: string }) {
  return (
    <div className="space-y-5">
      <Requirements attempt={attempt} />
      <section className="space-y-2">
        <h2 className="text-base font-semibold">Test Run Reports</h2>
        {!attempt.testRuns.length && <p>No run evidence available.</p>}
        {attempt.testRuns.map(({ testRunId, testRun }) => (
          <div key={testRunId}>
            <Link className={link} href={withProjectScope('/test-runs/' + encodeURIComponent(testRunId), projectId)}>
              Run {testRunId}
            </Link>
            {testRun.reports.length === 0 && ' · Report unavailable'}
            {testRun.reports.map(report => (
              <span key={report.id}>
                {' '}
                ·{' '}
                <Link className={link} href={withProjectScope('/reports/' + encodeURIComponent(report.id), projectId)}>
                  Open Test Run Report
                </Link>
              </span>
            ))}
            {attempt.runs
              .filter(r => r.testRunId === testRunId)
              .map(run => (
                <p className="text-muted-foreground" key={run.scenarioRevisionId ?? run.testRunId}>
                  {run.title ?? run.scenarioRevisionId ?? 'Test'} · {outcomes[run.outcome].label}
                </p>
              ))}
          </div>
        ))}
      </section>
    </div>
  )
}

function Verdict({ rows }: { rows: Attempt['requirements'] }) {
  const passed = rows.filter(r => r.outcome === 'Passed').length
  const failed = rows.filter(r => r.outcome === 'Failed').length
  const remaining = Array.from(new Set(rows.map(r => r.outcome))).filter(s => s !== 'Passed' && s !== 'Failed')
  return (
    <>
      <h2 className="text-lg font-semibold">
        {failed
          ? 'Product failure recorded'
          : passed && passed === rows.length
            ? 'All approved requirements passed'
            : 'Product pass not established'}
      </h2>
      <p>
        {passed} passed · {failed} failed
        {remaining.map(status => (
          <span key={status}>
            {' '}
            · {rows.filter(r => r.outcome === status).length} {status.toLowerCase()}
          </span>
        ))}
      </p>
    </>
  )
}

export async function JourneyFinalReport({ journeyId, projectId }: { journeyId: string; projectId: string }) {
  const data = await readJourneyFinalReport({ journeyId, targetProjectId: projectId })
  const closedAt = data && new Date(data.receipt.closedAt).toUTCString()
  const timeline = withProjectScope('/quality-journeys/' + encodeURIComponent(journeyId), projectId) + '&view=timeline'
  return (
    <article className="mx-auto w-full max-w-4xl space-y-6 pb-12 text-sm [overflow-wrap:anywhere]">
      <nav className="flex flex-wrap justify-between gap-3">
        <Link className={link} href={withProjectScope('/reports', projectId)}>
          Reports
        </Link>
        <Link className={link} href={timeline}>
          View Journey timeline
        </Link>
      </nav>
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold">Journey Report</h1>
        <p className="text-xs text-muted-foreground">{journeyId}</p>
      </header>
      {!data ? (
        <p role="alert">The final report could not be verified. Review the Journey timeline.</p>
      ) : (
        <>
          <section className="space-y-3 rounded-xl border bg-card p-5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge
                label={data.receipt.riskAcceptance ? 'Closed with risks accepted' : 'Journey closed'}
                tone={data.receipt.riskAcceptance ? 'warning' : 'neutral'}
              />
              <time dateTime={data.receipt.closedAt}>{closedAt}</time>
            </div>
            <Verdict rows={data.current.requirements} />
            {data.receipt.riskAcceptance && <p>Accepted risk · {data.receipt.riskAcceptance.rationale}</p>}
            {data.receipt.unresolvedItems.length > 0 && (
              <details open>
                <summary className={summary}>Unresolved items ({data.receipt.unresolvedItems.length})</summary>
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  {data.receipt.unresolvedItems.map(item => (
                    <li key={item.itemId}>{item.summary}</li>
                  ))}
                </ul>
              </details>
            )}
            {!!data.current.recommendations?.length && (
              <details>
                <summary className={summary}>Recommended follow-up</summary>
                {Array.from(new Set(data.current.recommendations)).map(r => (
                  <p key={r}>{r}</p>
                ))}
              </details>
            )}
            <details>
              <summary className={summary}>Closure record</summary>
              <p>{data.receipt.closureId}</p>
              <p>Report revision · {data.receipt.reportRevision.revisionId}</p>
            </details>
          </section>
          <AttemptDetails attempt={data.current} projectId={projectId} />
          {!!data.history.length && (
            <section className="space-y-3 border-t pt-4">
              <h2 className="text-lg font-semibold">Earlier attempts</h2>
              <p>Each attempt shows only its own approved scope and evidence.</p>
              {data.history.map(a => (
                <details className="space-y-4" key={a.id}>
                  <summary className={summary}>
                    {a.startedAt.toUTCString()} ·{' '}
                    {a.approval ? 'Revision ' + a.approval.revision : 'Approval unavailable'} · {a.id}
                  </summary>
                  <AttemptDetails attempt={a} projectId={projectId} />
                </details>
              ))}
            </section>
          )}
        </>
      )}
    </article>
  )
}
