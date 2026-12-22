import { Activity } from 'lucide-react'
import Link from 'next/link'
import { withProjectScope } from '@/lib/project-scope'
import type { readJourneyFinalReport } from '@/services/coordinator/journey-final-report'
import { elapsed } from '@/services/coordinator/journey-run-history'
import { StatusBadge } from '@/components/ui/status-badge'

type Data = NonNullable<Awaited<ReturnType<typeof readJourneyFinalReport>>>
type Entry = Data['summary']['history'][number]
type RecordRow = Entry['records'][number]
const link = 'app-focus rounded-sm text-info hover:underline underline-offset-4'
const toggle = 'app-focus cursor-pointer text-muted-foreground rounded-sm'
function count(n: number, word: string) {
  return n + ' ' + word + (n === 1 ? '' : 's')
}
function duration(ms: number | null) {
  if (ms === null) return 'unavailable'
  if (ms < 1000) return ms + ' ms'
  return (ms >= 60000 ? Math.floor(ms / 60000) + ' min ' : '') + ((ms % 60000) / 1000).toFixed(2) + ' s'
}
function label(s: string) {
  return s.slice(0, 1) + s.slice(1).toLowerCase().replaceAll('_', ' ')
}
function invocations(s: Data['summary']) {
  if (!s.started) return s.count ? count(s.count, 'run record') + ' · No confirmed starts' : 'Run starts unavailable'
  return (
    count(s.started, 'run') +
    ' started' +
    (s.count > s.started ? ' · ' + (s.count - s.started) + ' without a recorded start' : '')
  )
}
function failedScenarios(entry: Entry, testRunId: string) {
  const failures = new Map<string, { title: string; expected: Set<string>; observation?: string }>()
  for (const req of entry.cycle.requirements) {
    for (const scenario of req.scenarios) {
      if (scenario.run?.testRunId !== testRunId || scenario.outcome !== 'FAILED') continue
      const group = failures.get(scenario.id) ?? {
        title: scenario.title,
        expected: new Set<string>(),
        observation: scenario.finding?.postmortem?.observation,
      }
      for (const text of scenario.failedExpectations) group.expected.add(text)
      failures.set(scenario.id, group)
    }
  }
  return failures
}
function FailureComparison({ entry, testRunId }: { entry: Entry; testRunId: string }) {
  const failures = failedScenarios(entry, testRunId)
  if (!failures.size) return <p>Failed check comparison unavailable.</p>
  return Array.from(failures, ([id, { title, expected, observation }]) => (
    <div
      key={id}
      className="space-y-2 rounded-lg border border-danger-border bg-danger-surface/40 p-3 text-xs leading-5"
    >
      {failures.size > 1 && <p className="font-medium">{title}</p>}
      {Array.from(expected, text => (
        <p key={text} className="whitespace-pre-wrap">
          Approved expectation · {text}
        </p>
      ))}
      {!expected.size && <p>Approved expectation for the failed check unavailable.</p>}
      {observation ? (
        <p className="whitespace-pre-wrap">
          Review observation · <span>{observation}</span>
        </p>
      ) : (
        <p>Review observation unavailable.</p>
      )}
    </div>
  ))
}

function milliseconds(row: RecordRow) {
  const a = row.testRun.runtimeCapsuleExecutionAttempt
  return elapsed(a?.startedAt, a?.completedAt)
}

function verified(runs: Entry['cycle']['runs']) {
  return runs.length > 0 && runs.every(r => r.outcome !== 'UNVERIFIED')
}
function resultFor(row: RecordRow, runs: Entry['cycle']['runs']) {
  const { status, result, runtimeCapsuleExecutionAttempt: a } = row.testRun
  if (status === 'CANCELLED' || a?.state === 'CANCELLED') return 'Cancelled'
  if (!a?.startedAt) return status === 'QUEUED' ? 'Queued' : 'Start unconfirmed'
  if (!verified(runs)) return 'Unverified'
  return label(result === 'PENDING' ? status : result)
}

function RunStart({ row }: { row: RecordRow }) {
  const r = row.testRun
  const start = r.runtimeCapsuleExecutionAttempt?.startedAt
  return (
    <p className="text-xs tabular-nums text-muted-foreground">
      {label(r.browserEngine)} ·{' '}
      {start ? <time dateTime={start.toISOString()}>{start.toUTCString()}</time> : 'Start unconfirmed'}
    </p>
  )
}

function RunLine({
  row,
  entry,
  projectId,
  longest,
}: {
  row: RecordRow
  entry: Entry
  projectId: string
  longest: number
}) {
  const { testRunId, testRun } = row
  const runs = entry.cycle.runs.filter(r => r.testRunId === testRunId)
  const result = resultFor(row, runs)
  const ms = milliseconds(row)
  const title = Array.from(new Set(runs.map(r => r.title).filter(Boolean))).join(' · ')
  const failed = result === 'Failed'
  const passed = result === 'Passed'
  return (
    <li className="min-w-0 space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge label={result} tone={failed ? 'danger' : passed ? 'success' : 'warning'} />
        <span className="min-w-[8rem] flex-1 font-medium">{title || testRunId}</span>
        <span className="text-xs font-medium tabular-nums">Runner time {duration(ms)}</span>
      </div>
      <RunStart row={row} />
      <DurationBar ms={ms} longest={longest} />
      {failed && <FailureComparison entry={entry} testRunId={testRunId} />}
      {!passed && !failed && (
        <p className="text-xs text-muted-foreground">Run status · {label(testRun.status)} · Evidence unverified</p>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs">
        {runs.flatMap(r =>
          r.steps
            .filter(step => step.status === 'FAILED')
            .map(step => (
              <a key={step.id} className={link} href={step.reportHref}>
                {step.label} · failed
              </a>
            )),
        )}
        {testRun.reports.length === 0 && 'Report unavailable'}
        {testRun.reports.map(r => (
          <Link key={r.id} className={link} href={withProjectScope('/reports/' + encodeURIComponent(r.id), projectId)}>
            Open Test Run Report
          </Link>
        ))}
        <Link className={link} href={withProjectScope('/test-runs/' + encodeURIComponent(testRunId), projectId)}>
          Run details
        </Link>
      </div>
    </li>
  )
}

function Cycle({ entry, projectId, longest }: { entry: Entry; projectId: string; longest: number }) {
  const { cycle, number, source, records } = entry
  return (
    <li className="space-y-3 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <h3 className="text-sm font-semibold">
          Cycle {number}
          {source ? ' · Retry of cycle ' + source : ''}
          {cycle.current ? ' · Closing review' : ''}
        </h3>
        <details className="min-w-0 text-muted-foreground">
          <summary className={toggle}>
            {cycle.approval ? 'Approved revision ' + cycle.approval.revision : 'Approval unavailable'}
          </summary>
          <p>
            {label(cycle.status)} · Reserved {cycle.startedAt.toUTCString()}
          </p>
          <p>Cycle ID · {cycle.id}</p>
          {records.map(({ testRun: r, testRunId }) => (
            <p key={testRunId}>
              Run {testRunId} · {label(r.browserEngine)} ·{' '}
              {r.runtimeCapsuleExecutionAttempt?.startedAt?.toUTCString() ?? 'Start unconfirmed'}
            </p>
          ))}
        </details>
      </div>
      {!records.length && <p>{label(cycle.status)} · No run records available.</p>}
      <ol className="space-y-4">
        {records.map(row => (
          <RunLine key={row.testRunId} {...{ row, entry, projectId, longest }} />
        ))}
      </ol>
    </li>
  )
}

export function ExecutionHistory({ data, projectId }: { data: Data; projectId: string }) {
  const s = data.summary
  const longest = Math.max(0, ...s.history.flatMap(e => e.records.map(r => milliseconds(r) ?? 0)))
  return (
    <section aria-label="Execution history" className="min-w-0 overflow-hidden rounded-xl border bg-card">
      <header className="space-y-3 border-b p-4 sm:p-5">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Activity className="size-4 text-info" />
          Execution history
        </h2>
        <p className="font-medium">
          {invocations(s)} · {s.started ? count(s.retries, 'retry cycle') + ' started' : 'Retries unconfirmed'}
        </p>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums text-muted-foreground">
          <span>Summed runner time · {duration(s.summedMs)}</span>
          <span>Elapsed · {duration(s.spanMs)}</span>
        </div>
      </header>
      <ol className="divide-y">
        {s.history.map(entry => (
          <Cycle key={entry.cycle.id} {...{ entry, projectId, longest }} />
        ))}
      </ol>
    </section>
  )
}

function DurationBar({ ms, longest }: { ms: number | null; longest: number }) {
  if (ms === null || longest <= 0) return null
  return (
    <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-muted">
      <div className="h-full rounded-full bg-info" style={{ width: (100 * ms) / longest + '%' }} />
    </div>
  )
}
