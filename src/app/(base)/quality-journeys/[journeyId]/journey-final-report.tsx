import { ArrowUpRight, ChevronRight, CircleCheck, CircleAlert, ListChecks, FileText, FlaskConical } from 'lucide-react'
import Link from 'next/link'
import { TemplateProvenance } from '@/components/quality-journey/template-provenance'
import { StatusBadge } from '@/components/ui/status-badge'
import { withProjectScope } from '@/lib/project-scope'
import { readJourneyFinalReport } from '@/services/coordinator/journey-final-report'
import { outcomes } from './journey-outcomes'
import { ExecutionHistory } from './journey-execution-history'
import { RuntimeFiles } from './journey-runtime-files'
import { closingTests, generatedCase, type Attempt, type Data } from './journey-test-scope'

const link = 'app-focus rounded-sm text-info hover:underline underline-offset-4'
const summary = 'app-focus cursor-pointer rounded-sm font-medium'
type Requirement = Attempt['requirements'][number]

function Observations({ s }: { s: Requirement['scenarios'][number] }) {
  return (
    <>
      {s.checks.map(check => (
        <div key={check.href + check.expected}>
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
      {s.outcome === 'UNVERIFIED' && <p className="text-warning">Run evidence unavailable or unverified.</p>}
    </>
  )
}
function ScenarioLinks({
  s,
  req,
  attempt,
  generated,
}: {
  s: Requirement['scenarios'][number]
  req: Requirement
  attempt: Attempt
  generated: ReturnType<typeof generatedCase>
}) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 border-t pt-2">
      {s.run?.reportHref && (
        <Link className={link} href={s.run.reportHref}>
          View Test Run Report
        </Link>
      )}
      <details className="text-muted-foreground">
        <summary className={summary}>Scenario and steps</summary>
        <p>Scenario revision · {s.id}</p>
        {generated && (
          <p>
            {req.requirementId} · revision {attempt.approval?.revision} ·{' '}
            {generated.preparedCapsule ? 'Prepared for execution' : 'Preparation unconfirmed'}
          </p>
        )}
        {Array.from(new Set(s.expectations))
          .filter(e => !req.expectations.includes(e))
          .map(value => (
            <p key={value}>Scenario expectation · {value}</p>
          ))}
        {s.run?.steps.map((step, i) => (
          <div key={step.id}>
            <a className={link} href={step.reportHref}>
              {i + 1}. {step.label} · {step.status.toLowerCase()}
            </a>
            {step.errorMessage && <p className="whitespace-pre-wrap text-danger">{step.errorMessage}</p>}
          </div>
        ))}
      </details>
    </div>
  )
}
function Scenario({
  s,
  req,
  attempt,
  data,
  projectId,
}: {
  s: Requirement['scenarios'][number]
  req: Requirement
  attempt: Attempt
  data: Data
  projectId: string
}) {
  const generated = generatedCase(data, attempt, s)
  const status =
    s.run === null ? { label: 'Not run', tone: 'warning' as const } : outcomes[s.run?.outcome ?? 'UNVERIFIED']
  return (
    <div className="space-y-2 rounded-lg border bg-background/60 p-3 text-xs leading-5">
      <div className="flex items-center gap-2">
        <FlaskConical className="size-4 shrink-0 text-muted-foreground" />
        <h4 className="min-w-0 flex-1 text-sm font-medium">
          {generated?.testCaseId ? (
            <Link
              className={link}
              href={withProjectScope('/test-cases/' + encodeURIComponent(generated.testCaseId), projectId)}
            >
              {s.title}
            </Link>
          ) : (
            s.title
          )}
        </h4>
        <StatusBadge label={status.label} tone={status.tone} />
      </div>
      {!generated && <p className="text-warning">Generated test scenario mapping unavailable.</p>}
      <Observations s={s} />
      <ScenarioLinks {...{ s, req, attempt, generated }} />
    </div>
  )
}

function reviewNote(req: Requirement) {
  const repeated = req.scenarios.some(
    s =>
      s.finding?.postmortem?.observation === req.rationale ||
      s.checks.some(check => check.observation === req.rationale),
  )
  return !repeated && req.rationale
}

function Requirements({ attempt, data, projectId }: { attempt: Attempt; data: Data; projectId: string }) {
  return (
    <div className="divide-y">
      {!attempt.requirements.length && <p className="p-4 text-warning">Approved requirement evidence unavailable.</p>}
      {attempt.requirements.map(req => (
        <details open key={req.requirementId} className="group/req p-4 sm:p-5">
          <summary className={summary + ' list-none'}>
            <span className="flex items-center gap-2">
              <ChevronRight
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground group-open/req:rotate-90"
              />
              <span className="flex-1 text-xs font-medium text-muted-foreground">{req.requirementId}</span>
              <StatusBadge
                label={req.outcome}
                tone={req.outcome === 'Passed' ? 'success' : req.outcome === 'Failed' ? 'danger' : 'warning'}
              />
            </span>
            <span className="mt-3 block whitespace-pre-wrap text-base font-semibold">{req.statement}</span>
            {Array.from(new Set(req.expectations)).map(text => (
              <span
                key={text}
                className="mt-3 block whitespace-pre-wrap border-l-2 border-info/60 pl-3 font-normal leading-6"
              >
                Approved expectation · {text}
              </span>
            ))}
            {!req.expectations.length && (
              <span className="mt-2 block font-normal text-muted-foreground">
                Separate approved expectation unavailable.
              </span>
            )}
          </summary>
          {reviewNote(req) && <p className="mt-2 text-xs text-muted-foreground">Review · {req.rationale}</p>}
          <div className="mt-4 space-y-2">
            <h3 className="text-xs font-medium text-muted-foreground">Mapped scenarios · {req.scenarios.length}</h3>
            {!req.scenarios.length && <p className="text-warning">No approved scenario mapped.</p>}
            {req.scenarios.map(s => (
              <Scenario key={s.id} {...{ s, req, attempt, data, projectId }} />
            ))}
          </div>
        </details>
      ))}
    </div>
  )
}

function ProductOutcome({ data }: { data: Data }) {
  const rows = data.current.requirements
  const failed = rows.some(r => r.outcome === 'Failed')
  const passed = rows.length > 0 && rows.every(r => r.outcome === 'Passed')
  const Icon = passed ? CircleCheck : CircleAlert
  return (
    <div className="flex items-center gap-3 bg-info/5 p-4 sm:p-5">
      <Icon className={'size-8 shrink-0 ' + (passed ? 'text-success' : failed ? 'text-danger' : 'text-warning')} />
      <div>
        <p className="text-xs font-medium text-muted-foreground">Journey verdict · Closing scope</p>
        <h2 className="mt-1 text-lg font-semibold leading-tight">
          {failed
            ? 'Product failure recorded'
            : passed
              ? 'All approved requirements passed'
              : 'Product pass not established'}
        </h2>
      </div>
    </div>
  )
}
function Verdict({ data }: { data: Data }) {
  const rows = data.current.requirements
  const tests = closingTests(data)
  const metrics = [
    ['Approved requirements', rows.length || null],
    ['Generated tests', tests.generated],
    ['Passed tests', tests.passed],
    ['Failed tests', tests.failed],
  ] as const
  return (
    <section aria-label="Closing scope" className="overflow-hidden rounded-xl border bg-card">
      <div className="grid min-[1150px]:grid-cols-[1.6fr_4fr]">
        <ProductOutcome data={data} />
        <dl className="grid grid-cols-2 md:grid-cols-4">
          {metrics.map(([title, value]) => (
            <div
              key={title}
              className="flex flex-col justify-between gap-1 border-l border-t px-4 py-3 min-[1150px]:border-t-0 min-[1150px]:py-5"
            >
              <dt className="text-xs font-medium text-muted-foreground">{title}</dt>
              <dd className="text-2xl font-semibold tabular-nums">
                {value ?? <span className="text-sm text-muted-foreground">Unavailable</span>}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      {!!(tests.unverified + tests.notRun + tests.skipped + tests.missing) && (
        <div className="flex flex-wrap gap-3 border-t px-5 py-3 text-xs text-warning">
          {tests.unverified > 0 && <span>{tests.unverified} unverified</span>}
          {tests.notRun > 0 && <span>{tests.notRun} not run</span>}
          {tests.skipped > 0 && <span>{tests.skipped} skipped</span>}
          {tests.missing > 0 && <span>Partial counts · {tests.missing} scenario mappings unavailable</span>}
        </div>
      )}
    </section>
  )
}

type ReportProps = { data: Data; journeyId: string; projectId: string }
function GenerationIssues({ data }: { data: Data }) {
  const issues = data.generated.filter(g => g.status !== 'MATERIALIZED')
  if (!issues.length) return null
  return (
    <details>
      <summary className={summary}>Generation issues ({issues.length})</summary>
      {issues.map(g => (
        <p key={g.cycleId + g.scenarioRevisionId + g.createdAt.toISOString()}>
          {g.status} · {g.failureKind ?? 'Reason unavailable'} · {g.scenarioRevisionId} · Cycle {g.cycleId}
        </p>
      ))}
    </details>
  )
}

function JourneyContext({ data, journeyId, projectId }: ReportProps) {
  return (
    <>
      <section aria-label="Original brief" className="space-y-1.5 bg-muted/30 p-4 text-xs leading-5 sm:px-5">
        <h3 className="flex items-center gap-2 font-semibold">
          <FileText className="size-4 text-muted-foreground" />
          Original brief
        </h3>
        {data.brief ? (
          <>
            <p className="line-clamp-3 whitespace-pre-wrap">{data.brief.objective}</p>
            {data.brief.context && (
              <p className="line-clamp-2 whitespace-pre-wrap text-muted-foreground">{data.brief.context}</p>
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
      <div className="flex flex-wrap gap-x-4 gap-y-2 p-4 text-xs text-muted-foreground sm:px-5 [&_details[open]]:w-full">
        <details>
          <summary className={summary}>Approved scope and history</summary>
          <p>Execution cycle · {data.current.id}</p>
          <p>Analysis · {data.current.approval?.artifactRevisionId ?? 'Unavailable'}</p>
          <p>Approval · {data.current.approval?.decision?.id ?? 'Unavailable'}</p>
          {!!data.history.length && (
            <section className="space-y-3 border-t pt-4">
              <h2 className="text-sm font-semibold">Earlier approvals and evidence</h2>
              <p>Each attempt shows only its own approved scope and evidence.</p>
              {data.history.map(a => (
                <details className="space-y-4" key={a.id}>
                  <summary className={summary}>
                    {a.startedAt.toUTCString()} ·{' '}
                    {a.approval ? 'Revision ' + a.approval.revision : 'Approval unavailable'} · {a.id}
                  </summary>
                  <Requirements attempt={a} data={data} projectId={projectId} />
                </details>
              ))}
            </section>
          )}
        </details>
        <GenerationIssues data={data} />
        <ReviewDecision data={data} journeyId={journeyId} />
      </div>
    </>
  )
}
function ReviewDecision({ data, journeyId }: Omit<ReportProps, 'projectId'>) {
  return (
    <>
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
    </>
  )
}
export async function JourneyFinalReport({ journeyId, projectId }: { journeyId: string; projectId: string }) {
  const data = await readJourneyFinalReport({ journeyId, targetProjectId: projectId })
  const closedAt = data && new Date(data.receipt.closedAt).toUTCString()
  const timeline = withProjectScope('/quality-journeys/' + encodeURIComponent(journeyId), projectId) + '&view=timeline'
  return (
    <article className="mx-auto w-full max-w-7xl space-y-4 pb-12 text-sm [overflow-wrap:anywhere]">
      <nav className="flex flex-wrap justify-between gap-3 text-xs">
        <Link className={link} href={withProjectScope('/reports', projectId)}>
          Reports
        </Link>
        <Link className={link} href={timeline}>
          View Journey timeline <ArrowUpRight className="inline size-3" />
        </Link>
      </nav>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h1 className="text-2xl font-semibold tracking-tight">Journey Report</h1>
          <p className="line-clamp-2 font-medium text-muted-foreground [overflow-wrap:anywhere]">
            {data?.title || data?.brief?.objective || journeyId}
          </p>
        </div>
        {data && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <StatusBadge
              label={data.receipt.riskAcceptance ? 'Closed with risks accepted' : 'Journey closed'}
              tone={data.receipt.riskAcceptance ? 'warning' : 'neutral'}
            />
            <time dateTime={data.receipt.closedAt}>{closedAt}</time>
          </div>
        )}
      </header>
      {!data ? (
        <p role="alert">The final report could not be verified. Review the Journey timeline.</p>
      ) : (
        <>
          <Verdict data={data} />
          <TemplateProvenance projectId={projectId} journeyId={journeyId} />
          <div className="grid items-start gap-4 min-[1150px]:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
            <section
              aria-label="Requirements and tests"
              className="min-w-0 divide-y overflow-hidden rounded-xl border bg-card"
            >
              <header className="flex flex-wrap items-center justify-between gap-2 p-4 sm:p-5">
                <h2 className="flex items-center gap-2 text-base font-semibold">
                  <ListChecks className="size-4 text-info" />
                  Requirements and tests
                </h2>
                <span className="text-xs text-muted-foreground">
                  {data.current.approval
                    ? 'Approved revision ' + data.current.approval.revision
                    : 'Approval unavailable'}
                </span>
              </header>
              <Requirements attempt={data.current} data={data} projectId={projectId} />
              <JourneyContext {...{ data, journeyId, projectId }} />
            </section>
            <ExecutionHistory data={data} projectId={projectId} />
          </div>
          <RuntimeFiles data={data} projectId={projectId} />
        </>
      )}
    </article>
  )
}
