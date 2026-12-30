import { ArrowUpRight, ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { TemplateProvenance } from '@/components/quality-journey/template-provenance'
import { withProjectScope } from '@/lib/project-scope'
import { formatDateTime } from '@/lib/utils'
import { readJourneyFinalReport } from '@/services/coordinator/journey-final-report'
import { unverifiedReasons } from './journey-outcomes'
import { ExecutionHistory } from './journey-execution-history'
import { ReportSection } from './journey-report-section'
import { openItemTexts, unattributedFailure, type CheckedItem, type ResultState } from './journey-result-summary'
import { RuntimeFiles } from './journey-runtime-files'
import { stepLabel } from './journey-task-messages'
import { closingTests, generatedCase, type Attempt, type Data } from './journey-test-scope'
import { FailedChecks, ResultMark, ResultOverview, UnconfirmedChecks, type FailedCheck } from './journey-verdict'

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
              {i + 1}. {stepLabel(step.label)} · {step.status.toLowerCase()}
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
  return (
    <div className="space-y-2 rounded-lg border bg-background/60 p-3 text-xs leading-5">
      <div className="flex items-center gap-2">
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
        <ResultMark state={s.run === null ? 'NOT_RUN' : (s.run?.outcome ?? 'UNVERIFIED')} />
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
        <details key={req.requirementId} className="group/req px-4 py-3 sm:px-5">
          <summary className={summary + ' flex list-none items-start gap-2'}>
            <ChevronRight
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-muted-foreground group-open/req:rotate-90"
            />
            <span className="min-w-0 flex-1 space-y-1">
              <span className="block whitespace-pre-wrap">{req.statement}</span>
              {Array.from(new Set(req.expectations)).map(text => (
                <span key={text} className="block whitespace-pre-wrap font-normal text-muted-foreground">
                  {text}
                </span>
              ))}
            </span>
            <ResultMark state={requirementStates[req.outcome] ?? 'UNVERIFIED'} />
          </summary>
          <div className="mt-3 space-y-2 sm:pl-6">
            {reviewNote(req) && <p className="text-xs text-muted-foreground">Review · {req.rationale}</p>}
            {!req.expectations.length && (
              <p className="text-xs text-muted-foreground">Separate approved expectation unavailable.</p>
            )}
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

const requirementStates: Record<string, ResultState | undefined> = {
  Passed: 'PASSED',
  Failed: 'FAILED',
  Skipped: 'SKIPPED',
  'Not run': 'NOT_RUN',
  'Partly run': 'PARTLY_RUN',
}

function unverifiedReason(req: Requirement) {
  const unread = req.scenarios.find(s => s.run?.reason)?.run?.reason
  if (unread) return unverifiedReasons[unread]
  if (req.scenarios.some(s => s.outcome === 'FAILED'))
    return [unattributedFailure, req.rationale].filter(Boolean).join(' ')
  // A reviewer's note about a pass does not explain why the saved evidence no longer supports it.
  return req.outcome === 'Not evaluated' ? req.rationale : undefined
}

function checkedItems(attempt: Attempt): CheckedItem[] {
  return attempt.requirements.map(req => {
    const state = requirementStates[req.outcome] ?? 'UNVERIFIED'
    return {
      id: req.requirementId,
      title: req.statement,
      state,
      ...(state === 'UNVERIFIED' && { reason: unverifiedReason(req) }),
    }
  })
}

function failedChecks(attempt: Attempt): FailedCheck[] {
  const failed = attempt.requirements.flatMap(req => req.scenarios.filter(s => s.outcome === 'FAILED'))
  return Array.from(new Map(failed.map(s => [s.id, s])).values(), s => ({
    id: s.id,
    title: s.title,
    run: s.run,
    observation: s.finding?.postmortem?.observation,
  }))
}

function testMeta(data: Data) {
  const tests = closingTests(data)
  return [
    tests.generated && tests.generated + (tests.generated === 1 ? ' test' : ' tests'),
    ...(['unverified', 'notRun', 'skipped'] as const).map(
      key => tests[key] > 0 && tests[key] + ' ' + (key === 'notRun' ? 'not run' : key),
    ),
    tests.missing > 0 && 'test counts are partial, because ' + tests.missing + ' could not be matched',
  ]
    .filter(Boolean)
    .join(' · ')
}

function nextAction(items: CheckedItem[]) {
  if (!items.length)
    return 'The approved requirements could not be read. Open the Journey timeline to see what was run.'
  if (items.some(item => item.state === 'FAILED')) return
  return items.every(item => item.state === 'PASSED')
    ? 'Every approved requirement was checked. Nothing here needs fixing.'
    : 'Do not count this as a pass. Check the items below, or test them again in a new Journey.'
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
    <div className="divide-y text-xs leading-5">
      <section aria-label="Original brief" className="space-y-1.5 p-4 sm:px-5">
        <h3 className="font-semibold">Original brief</h3>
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
      <div className="space-y-2 p-4 text-muted-foreground sm:px-5">
        <p>{data.current.approval ? 'Approved revision ' + data.current.approval.revision : 'Approval unavailable'}</p>
        <TemplateProvenance projectId={projectId} journeyId={journeyId} />
        {!!data.history.length && (
          <details>
            <summary className={summary}>Earlier approvals and evidence</summary>
            <p>Each attempt shows only its own approved scope and evidence.</p>
            {data.history.map(a => (
              <details className="space-y-4" key={a.id}>
                <summary className={summary}>
                  {formatDateTime(a.startedAt)} ·{' '}
                  {a.approval ? 'Revision ' + a.approval.revision : 'Approval unavailable'} · {a.id}
                </summary>
                <Requirements attempt={a} data={data} projectId={projectId} />
              </details>
            ))}
          </details>
        )}
        <GenerationIssues data={data} />
        <details>
          <summary className={summary}>Record IDs</summary>
          <p>Journey · {journeyId}</p>
          <p>Execution cycle · {data.current.id}</p>
          <p>Analysis · {data.current.approval?.artifactRevisionId ?? 'Unavailable'}</p>
          <p>Approval · {data.current.approval?.decision?.id ?? 'Unavailable'}</p>
          <p>Closure · {data.receipt.closureId}</p>
          <p>Report revision · {data.receipt.reportRevision.revisionId}</p>
        </details>
      </div>
    </div>
  )
}

/** Accepting a risk is a person's decision about a result. It never changes the result above it. */
function AcceptedRisks({ data }: { data: Data }) {
  const { riskAcceptance } = data.receipt
  const items = openItemTexts(data.receipt.unresolvedItems)
  if (!riskAcceptance && !items.length) return null
  return (
    <details className="rounded-xl border border-warning-border/60 bg-card p-4">
      <summary className={summary}>
        {riskAcceptance ? 'Closed with risks accepted' : 'Closed with open items'}
        {items.length > 0 && ' · ' + items.length + (items.length === 1 ? ' open item' : ' open items')}
      </summary>
      {riskAcceptance && <p className="mt-2">Reason given · {riskAcceptance.rationale}</p>}
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
        {items.map(text => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </details>
  )
}

export async function JourneyFinalReport({ journeyId, projectId }: { journeyId: string; projectId: string }) {
  const data = await readJourneyFinalReport({ journeyId, targetProjectId: projectId })
  const timeline = withProjectScope('/quality-journeys/' + encodeURIComponent(journeyId), projectId) + '&view=timeline'
  return (
    <article className="mx-auto w-full max-w-5xl space-y-5 pb-12 text-sm [overflow-wrap:anywhere]">
      <nav className="flex flex-wrap justify-between gap-3 text-xs">
        <Link className={link} href={withProjectScope('/reports', projectId)}>
          Reports
        </Link>
        <Link className={link} href={timeline}>
          View Journey timeline <ArrowUpRight className="inline size-3" />
        </Link>
      </nav>
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
          <h1 className="text-2xl font-semibold tracking-tight">Journey Report</h1>
          <p className="line-clamp-2 font-medium text-muted-foreground [overflow-wrap:anywhere]">
            {data?.title || data?.brief?.objective || journeyId}
          </p>
        </div>
        {data && (
          <p className="text-xs text-muted-foreground">
            Closed <time dateTime={data.receipt.closedAt}>{formatDateTime(data.receipt.closedAt)}</time>
          </p>
        )}
      </header>
      {data ? (
        <ReportBody {...{ data, journeyId, projectId }} />
      ) : (
        <p role="alert">The final report could not be verified. Review the Journey timeline.</p>
      )}
    </article>
  )
}

function ReportBody({ data, journeyId, projectId }: ReportProps) {
  const items = checkedItems(data.current)
  const followUps = Array.from(new Set(data.current.recommendations))
  return (
    <>
      <ResultOverview items={items} unit="requirement" next={nextAction(items)} meta={testMeta(data)} />
      <FailedChecks failures={failedChecks(data.current)} />
      <UnconfirmedChecks items={items} />
      <AcceptedRisks data={data} />
      <section aria-label="Requirements and tests" className="space-y-3">
        <h3 className="text-base font-semibold">What was checked</h3>
        <div className="overflow-hidden rounded-xl border bg-card">
          <Requirements attempt={data.current} data={data} projectId={projectId} />
        </div>
      </section>
      <div className="divide-y overflow-hidden rounded-xl border bg-card">
        {followUps.length > 0 && (
          <ReportSection title="Suggested follow-up">
            <ul className="list-disc space-y-1 py-4 pl-10 pr-4">
              {followUps.map(text => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          </ReportSection>
        )}
        <ReportSection title="Execution history">
          <ExecutionHistory data={data} projectId={projectId} />
        </ReportSection>
        <ReportSection title="Changed files">
          <RuntimeFiles data={data} projectId={projectId} />
        </ReportSection>
        <ReportSection title="Brief and approvals">
          <JourneyContext {...{ data, journeyId, projectId }} />
        </ReportSection>
      </div>
    </>
  )
}
