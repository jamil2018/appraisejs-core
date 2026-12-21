import { JourneyOverview, GeneratedTests, ExecutionHistory } from './journey-execution-history'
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
          {attempt.approval ? 'Approved scope · revision ' + attempt.approval.revision : 'Approval unavailable'} ·{' '}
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
            {Array.from(new Set(req.expectations)).map(text => (
              <span className="mt-2 block whitespace-pre-wrap font-normal" key={text}>
                Approved expectation · {text}
              </span>
            ))}
            {!req.expectations.length && (
              <span className="mt-2 block font-normal text-muted-foreground">
                Separate approved expectation unavailable.
              </span>
            )}
          </summary>
          {req.rationale && !req.scenarios.some(s => s.finding?.postmortem?.observation === req.rationale) && (
            <p className="mt-3 text-muted-foreground">Review · {req.rationale}</p>
          )}
          {!req.scenarios.length && <p className="mt-3">No approved scenario mapped.</p>}
          {req.scenarios.map(s => (
            <div key={s.id} className="mt-3 space-y-2 border-t pt-3">
              <h3 className="font-medium">
                {s.title} · {scenarioStatus(s)}
              </h3>

              {Array.from(new Set(s.expectations))
                .filter(e => !req.expectations.includes(e))
                .map(value => (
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
              <details>
                <summary className={summary}>Scenario revision and step evidence</summary>
                <p className="text-xs text-muted-foreground">Scenario revision · {s.id}</p>
                {s.run?.steps.map((step, i) => (
                  <div key={step.id}>
                    <a className={link} href={step.reportHref}>
                      {i + 1}. {step.label} · {step.status.toLowerCase()}
                    </a>
                    {step.errorMessage && <p className="mt-1 whitespace-pre-wrap text-danger">{step.errorMessage}</p>}
                  </div>
                ))}
              </details>
              {s.run?.reportHref && (
                <Link className={link} href={s.run.reportHref}>
                  View Test Run Report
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

function Verdict({ rows }: { rows: Attempt['requirements'] }) {
  if (!rows.length) return <p>Product pass not established · Approved scope unavailable</p>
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
        Requirements · {passed} passed · {failed} failed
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
        <p className="font-medium text-muted-foreground">{data?.title || journeyId}</p>
        <h1 className="text-2xl font-semibold">Journey Report</h1>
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
            <JourneyOverview data={data} />
            {data.receipt.riskAcceptance && <p>Accepted risk · {data.receipt.riskAcceptance.rationale}</p>}
            {data.receipt.unresolvedItems.length > 0 && (
              <details>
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
              <p>Journey · {journeyId}</p>
              <p>{data.receipt.closureId}</p>
              <p>Report revision · {data.receipt.reportRevision.revisionId}</p>
            </details>
          </section>
          <section aria-label="Original brief" className="space-y-2">
            <h2 className="text-lg font-semibold">Original brief</h2>
            {data.brief ? (
              <>
                <p className="whitespace-pre-wrap">{data.brief.objective}</p>
                {data.brief.context && (
                  <p className="whitespace-pre-wrap text-muted-foreground">{data.brief.context}</p>
                )}
                <Link
                  className={link}
                  href={withProjectScope(
                    '/quality-journeys/' +
                      encodeURIComponent(journeyId) +
                      '/artifacts/' +
                      encodeURIComponent('REQUIREMENT_REVISION:' + data.brief.id),
                    projectId,
                  )}
                >
                  View full saved brief
                </Link>
              </>
            ) : (
              <p>Original brief unavailable.</p>
            )}
          </section>
          <Requirements attempt={data.current} />
          <GeneratedTests data={data} projectId={projectId} />
          <ExecutionHistory data={data} projectId={projectId} />
          {!!data.history.length && (
            <section className="space-y-3 border-t pt-4">
              <h2 className="text-lg font-semibold">Earlier approvals and evidence</h2>
              <p>Each attempt shows only its own approved scope and evidence.</p>
              {data.history.map(a => (
                <details className="space-y-4" key={a.id}>
                  <summary className={summary}>
                    {a.startedAt.toUTCString()} ·{' '}
                    {a.approval ? 'Revision ' + a.approval.revision : 'Approval unavailable'} · {a.id}
                  </summary>
                  <Requirements attempt={a} />
                </details>
              ))}
            </section>
          )}
        </>
      )}
    </article>
  )
}
