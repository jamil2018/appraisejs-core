import Link from 'next/link'
import { withProjectScope } from '@/lib/project-scope'
import type { readJourneyFinalReport } from '@/services/coordinator/journey-final-report'
import { elapsed } from '@/services/coordinator/journey-run-history'
import { StatusBadge } from '@/components/ui/status-badge'

type Data = NonNullable<Awaited<ReturnType<typeof readJourneyFinalReport>>>
type Entry = Data['summary']['history'][number]
type RecordRow = Entry['records'][number]
const link = 'app-focus rounded-sm text-info underline underline-offset-4'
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
function mappings(data: Data, g: Data['generated'][number]) {
  return data.summary.history.flatMap(({ cycle }) => {
    if (cycle.cycleId !== g.cycleId) return []
    return cycle.requirements.flatMap(req => {
      const scenario = req.scenarios.find(s => s.id === g.scenarioRevisionId && s.contentHash === g.scenarioContentHash)
      return scenario
        ? [{ title: scenario.title, scope: req.requirementId + ' · revision ' + cycle.approval?.revision }]
        : []
    })
  })
}
function generatedTests(data: Data) {
  return new Map(
    data.generated.flatMap(g => (g.status === 'MATERIALIZED' && g.testCaseId ? [[g.testCaseId, g] as const] : [])),
  )
}
function fileCount(summary: Data['summary']) {
  if (!summary.count || summary.count === summary.missingManifests) return 'Test files unavailable'
  return count(summary.fileVersions, 'test file version') + (summary.missingManifests ? ' (partial)' : '')
}
function breakdown(s: Data['summary']) {
  const names = new Map([
    ['feature', 'feature file'],
    ['binding', 'step binding'],
    ['native-script', 'native script'],
  ])
  return Array.from(new Set(s.roles), role =>
    count(s.roles.filter(r => r === role).length, names.get(role) ?? role),
  ).join(' · ')
}
function runResults(s: Data['summary']) {
  const outcomes = new Map<string, number>()
  for (const { records, cycle } of s.history) {
    for (const row of records) {
      if (!row.testRun.runtimeCapsuleExecutionAttempt?.startedAt) continue
      const runs = cycle.runs.filter(r => r.testRunId === row.testRunId)
      const result =
        runs.length && runs.every(r => r.outcome !== 'UNVERIFIED') ? row.testRun.result.toLowerCase() : 'unverified'
      outcomes.set(result, (outcomes.get(result) ?? 0) + 1)
    }
  }
  return Array.from(outcomes, ([result, n]) => n + ' ' + result).join(', ')
}
function invocations(s: Data['summary']) {
  if (!s.started) return 'Run starts unavailable'
  return (
    count(s.started, 'run') +
    ' started' +
    (s.count > s.started ? ' · ' + (s.count - s.started) + ' without a recorded start' : '')
  )
}
export function JourneyOverview({ data }: { data: Data }) {
  const s = data.summary
  const tests = generatedTests(data)
  const scope = data.current.requirements
  return (
    <div className="space-y-1 border-t pt-3">
      <p>
        {scope.length
          ? count(scope.length, 'approved requirement') + ' in the closing review'
          : 'Approved scope unavailable'}{' '}
        · {tests.size ? count(tests.size, 'generated test') : 'Generated tests unavailable'} · {fileCount(s)}
      </p>
      <p>
        {invocations(s)} {s.started ? '(' + runResults(s) + ')' : ''} · {count(s.history.length, 'execution cycle')} ·{' '}
        {s.started && s.count === s.started ? count(s.retries, 'retry cycle') + ' started' : 'Retries unconfirmed'}
      </p>
      <p className="flex flex-wrap gap-x-5 text-muted-foreground">
        <span>Summed runner time · {duration(s.summedMs)}</span>
        <span>Elapsed · {duration(s.spanMs)}</span>
      </p>
    </div>
  )
}

export function GeneratedTests({ data, projectId }: { data: Data; projectId: string }) {
  const tests = generatedTests(data)

  const failures = data.generated.filter(g => g.status !== 'MATERIALIZED')
  return (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold">Generated tests and files</h2>
      {tests.size === 0 && <p>Generated test records unavailable.</p>}
      {Array.from(tests, ([id, g]) => {
        const matches = mappings(data, g)
        return (
          <p key={id}>
            <Link className={link} href={withProjectScope('/test-cases/' + encodeURIComponent(id), projectId)}>
              {matches[0]?.title ?? id}
            </Link>{' '}
            → {Array.from(new Set(matches.map(m => m.scope))).join(', ') || 'Mapping unavailable'} ·{' '}
            {g.preparedCapsule ? 'Prepared for execution' : 'Preparation unconfirmed'}
          </p>
        )
      })}
      {failures.map((g, i) => (
        <p key={i}>
          Generation · {label(g.status)} · {g.failureKind ?? g.scenarioRevisionId}
        </p>
      ))}
      <p>
        {breakdown(data.summary) || fileCount(data.summary)}{' '}
        {data.summary.fileVersions > 0 && '· Unique by path and content across runs'}
      </p>
      <p className="text-muted-foreground">Repository changes unknown · The file counts cover test runs only.</p>
    </section>
  )
}

function RunFiles({ row, entry, projectId }: { row: RecordRow; entry: Entry; projectId: string }) {
  if (!row.files) return <p>Runtime file manifest unavailable.</p>
  return (
    <details>
      <summary className={toggle}>Inspect code · {count(row.files.length, 'runtime test file')}</summary>
      {row.files.map(f => {
        const code = entry.cycle.excerpts.get(row.testRunId + '/' + f.path)
        return (
          <div key={f.path} className="mt-3 space-y-2 text-xs">
            <p>
              {label(f.role)} · {f.size} bytes · <code>{f.path}</code>
            </p>
            {f.role === 'native-script' ? (
              <Link
                className={link}
                href={withProjectScope('/test-runs/' + encodeURIComponent(row.testRunId), projectId) + '#native-source'}
              >
                Review native source
              </Link>
            ) : code ? (
              <>
                <p>
                  {f.role === 'feature'
                    ? 'Verified Gherkin steps'
                    : 'Verified registration headers · Inputs and bodies omitted'}
                </p>
                <pre
                  tabIndex={0}
                  aria-label={label(f.role) + ' code excerpt'}
                  className="max-h-60 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3"
                >
                  <code>{code}</code>
                </pre>
              </>
            ) : (
              <p>Verified code excerpt unavailable.</p>
            )}
          </div>
        )
      })}
    </details>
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
    <div key={id} className="space-y-1 border-l-2 border-danger/40 pl-3">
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

function RunOutcome({ row, entry }: { row: RecordRow; entry: Entry }) {
  const runs = entry.cycle.runs.filter(r => r.testRunId === row.testRunId)
  const titles = Array.from(new Set(runs.map(r => r.title).filter(Boolean)))
  const result = row.testRun.result
  const verified = runs.length > 0 && runs.every(r => r.outcome !== 'UNVERIFIED')
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge
          label={verified ? label(result === 'PENDING' ? row.testRun.status : result) : 'Unverified'}
          tone={result === 'FAILED' ? 'danger' : 'neutral'}
        />
        <span className="font-medium">{titles.join(' · ') || row.testRunId}</span>
        {!verified && <span>Run status · {label(row.testRun.status)} · Evidence unverified</span>}
      </div>
      {result === 'FAILED' && <FailureComparison entry={entry} testRunId={row.testRunId} />}
      {runs.flatMap(r =>
        r.steps
          .filter(step => step.status === 'FAILED')
          .map(step => (
            <p key={step.id}>
              <a className={link} href={step.reportHref}>
                {step.label} · failed
              </a>
            </p>
          )),
      )}
    </>
  )
}

function RunLine({ row, entry, projectId }: { row: RecordRow; entry: Entry; projectId: string }) {
  const { testRunId, testRun } = row
  const attempt = testRun.runtimeCapsuleExecutionAttempt
  return (
    <li className="space-y-2">
      <RunOutcome row={row} entry={entry} />
      <p className="text-muted-foreground">
        {label(testRun.browserEngine)} · {attempt?.startedAt?.toUTCString() ?? 'Start unconfirmed'} · Runner time{' '}
        {duration(elapsed(attempt?.startedAt, attempt?.completedAt))}
      </p>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <Link className={link} href={withProjectScope('/test-runs/' + encodeURIComponent(testRunId), projectId)}>
          Run details
        </Link>
        {testRun.reports.length === 0 && 'Report unavailable'}
        {testRun.reports.map(r => (
          <Link key={r.id} className={link} href={withProjectScope('/reports/' + encodeURIComponent(r.id), projectId)}>
            Open Test Run Report
          </Link>
        ))}
        <RunFiles row={row} entry={entry} projectId={projectId} />
      </div>
    </li>
  )
}
export function ExecutionHistory({ data, projectId }: { data: Data; projectId: string }) {
  return (
    <section aria-label="Execution history" className="space-y-3">
      <h2 className="text-lg font-semibold">Execution history</h2>
      <p className="text-muted-foreground">
        Runner time adds individual durations. Elapsed time spans the first start to the last finish, including gaps.
      </p>
      <ol className="space-y-5">
        {data.summary.history.map(entry => {
          const { cycle, number, source, records } = entry
          return (
            <li key={cycle.id} className="space-y-2 border-l-2 pl-4">
              <h3 className="font-semibold">
                Cycle {number}
                {source ? ' · Retry of cycle ' + source : ''} · {label(cycle.status)}{' '}
                {cycle.current ? '· Closing review' : ''}
              </h3>
              <details>
                <summary className={toggle}>
                  {cycle.approval ? 'Approved revision ' + cycle.approval.revision : 'Approval unavailable'} · Cycle
                  details
                </summary>
                <p>Reserved · {cycle.startedAt.toUTCString()}</p>
                <p>Cycle ID · {cycle.id}</p>
                {records.map(r => (
                  <p key={r.testRunId}>Run · {r.testRunId}</p>
                ))}
              </details>
              {!records.length && <p>No run records available.</p>}
              <ol className="space-y-3 divide-y">
                {records.map(row => (
                  <RunLine key={row.testRunId} row={row} entry={entry} projectId={projectId} />
                ))}
              </ol>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
