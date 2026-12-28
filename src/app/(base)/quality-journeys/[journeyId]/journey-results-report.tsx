'use client'

import { useState } from 'react'
import {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleMinus,
  CircleX,
  ArrowUpRight,
  Clock3,
  Monitor,
} from 'lucide-react'
import { FailureSummary } from '@/components/test-run/failure-summary'
import { StatusBadge } from '@/components/ui/status-badge'
import { NativeSelect } from '@/components/ui/native-select'
import { selectEvidenceStep } from '@/lib/conversation/journey-evidence'
import { withProjectScope } from '@/lib/project-scope'
import type {
  ConversationJourneyEvidenceRun as Run,
  ConversationJourneyEvidenceStep as Step,
} from '@/services/conversation/conversation-journey-evidence'
import { stepLabel } from './journey-task-messages'
import { outcomes, unverifiedReasons } from './journey-outcomes'

type Outcome = Run['outcome']
const states: Outcome[] = ['PASSED', 'FAILED', 'SKIPPED', 'UNVERIFIED']
const appearance = {
  PASSED: { color: 'text-success', icon: CircleCheck },
  FAILED: { color: 'text-danger', icon: CircleX },
  SKIPPED: { color: 'text-muted-foreground', icon: CircleMinus },
  UNVERIFIED: { color: 'text-warning', icon: CircleAlert },
}
const link = 'app-focus rounded-sm text-xs text-info underline-offset-4 hover:underline'
function counts(values: Outcome[]) {
  return states.map(state => ({ state, total: values.filter(value => value === state).length }))
}

function stepOutcome(step: Step): Outcome {
  return step.status === 'PENDING' || step.status === 'UNDEFINED' ? 'UNVERIFIED' : step.status
}
function duration(ms: number) {
  if (ms === 0) return '0 ms'
  if (ms < 1) return '<1 ms'
  return ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : Math.round(ms) + ' ms'
}

function Outcomes({ runs }: { runs: Run[] }) {
  const tests = counts(runs.map(run => run.outcome))
  const steps = runs.flatMap(run => (run.outcome === 'UNVERIFIED' ? [] : run.steps))
  const byStep = counts(steps.map(stepOutcome))
  const timed = steps.length > 0 && steps.every(step => step.durationMs !== undefined)
  const legend = ({ state, total }: (typeof tests)[number]) => (
    <li key={state} className="flex items-center gap-1.5 whitespace-nowrap">
      <span aria-hidden className={'size-2 rounded-full bg-current ' + appearance[state].color} />
      <span>
        {total} {outcomes[state].label.toLowerCase()}
      </span>
    </li>
  )
  return (
    <div className="grid gap-5 border-y border-border/70 py-4 sm:grid-cols-2">
      <figure aria-label="Test outcomes" className="flex items-center gap-5">
        <div className="relative size-24 shrink-0">
          <svg viewBox="0 0 100 100" className="size-full -rotate-90" fill="none" aria-hidden>
            {tests.map(
              ({ state, total }, i) =>
                total > 0 && (
                  <circle
                    key={state}
                    cx="50"
                    cy="50"
                    r="43"
                    pathLength={runs.length}
                    stroke="currentColor"
                    strokeWidth="10"
                    className={appearance[state].color}
                    strokeDasharray={total + ' ' + (runs.length - total)}
                    strokeDashoffset={-tests.slice(0, i).reduce((n, t) => n + t.total, 0)}
                  />
                ),
            )}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <strong className="text-2xl font-semibold tabular-nums">{runs.length}</strong>
            <span className="text-xs text-muted-foreground">{runs.length === 1 ? 'test' : 'tests'}</span>
          </div>
        </div>
        <ul className="grid gap-1.5 text-xs tabular-nums">{tests.map(legend)}</ul>
      </figure>
      <figure
        aria-label="Step outcomes"
        className="flex min-w-0 flex-col justify-center gap-2 sm:border-l sm:border-border/70 sm:pl-5"
      >
        <figcaption className="flex flex-wrap items-center justify-between gap-1">
          <span className="font-medium">
            {steps.length ? steps.length + (steps.length === 1 ? ' step' : ' steps') : 'No verified steps'}
          </span>
          {timed && (
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <Clock3 aria-hidden className="size-3.5" />
              {duration(steps.reduce((n, s) => n + (s.durationMs ?? 0), 0))} total step time
            </span>
          )}
        </figcaption>
        {steps.length > 0 ? (
          <>
            <div aria-hidden className="flex h-2.5 gap-0.5 overflow-hidden rounded-sm">
              {byStep.map(
                ({ state, total }) =>
                  total > 0 && (
                    <span key={state} style={{ flex: total }} className={'bg-current ' + appearance[state].color} />
                  ),
              )}
            </div>
            <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs tabular-nums">
              {byStep.filter(row => row.total > 0).map(legend)}
            </ul>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">Step outcomes need a verified report.</p>
        )}
        {steps.length > 0 && runs.some(run => run.outcome === 'UNVERIFIED') && (
          <p className="text-xs text-muted-foreground">Excludes unverified runs.</p>
        )}
      </figure>
    </div>
  )
}

function TestDetails({
  run,
  position,
  scope,
  startOpen,
  limited,
}: {
  run: Run
  position: number
  scope: Props['scope']
  startOpen: boolean
  limited: boolean
}) {
  const verified = run.outcome !== 'UNVERIFIED'
  const steps = verified ? run.steps : []
  const longest = Math.max(0, ...steps.map(step => step.durationMs ?? 0))
  const failed = steps.find(step => step.status === 'FAILED')
  return (
    <details open={startOpen} className="group/test min-w-0 border-b border-border/60 last:border-0">
      <summary className="app-focus flex cursor-pointer list-none items-center gap-2 rounded-sm py-3 [&::-webkit-details-marker]:hidden">
        <ChevronDown
          aria-hidden
          className="size-4 shrink-0 -rotate-90 text-muted-foreground group-open/test:rotate-0"
        />
        <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">
          {run.title || 'Test run ' + position}
        </span>
        {limited && run.outcome === 'PASSED' ? (
          <StatusBadge label="Coverage unverified" tone="warning" />
        ) : (
          <StatusBadge {...outcomes[run.outcome]} />
        )}
      </summary>
      <div className="space-y-3 pb-3 sm:pl-6">
        {run.reason && <p className="text-[13px] text-muted-foreground">{unverifiedReasons[run.reason]}</p>}
        {run.failure && <FailureSummary failure={run.failure} />}
        {failed?.errorMessage && (
          <p className="line-clamp-3 border-l-2 border-danger pl-2 text-[13px] text-danger [overflow-wrap:anywhere]">
            {failed.errorMessage}
          </p>
        )}
        {steps.length > 0 && (
          <ol aria-label="Checks and durations" className="space-y-2.5">
            {steps.map(step => {
              const state = stepOutcome(step)
              const { icon: Icon, color } = appearance[state]
              return (
                <li key={step.id} className="flex min-w-0 items-center gap-2 text-[13px]">
                  <Icon className={'size-4 shrink-0 ' + color} aria-hidden />
                  <a
                    className="app-focus min-w-0 flex-1 rounded-sm underline-offset-4 [overflow-wrap:anywhere] hover:text-info hover:underline"
                    href={step.reportHref}
                  >
                    {step.status === 'PASSED' && <span className="sr-only">Passed · </span>}
                    {stepLabel(step.label)}
                    {step.status !== 'PASSED' && (
                      <span className={'ml-1 text-xs ' + color}> · {step.status.toLowerCase()}</span>
                    )}
                  </a>
                  {step.screenshotHref && (
                    <a className={link} href={step.screenshotHref}>
                      Screenshot
                    </a>
                  )}
                  {step.durationMs !== undefined && (
                    <>
                      <span aria-hidden className="hidden h-1.5 w-24 overflow-hidden rounded-full bg-muted sm:block">
                        <span
                          className="block h-full rounded-full bg-info/80"
                          style={{ width: (longest ? (100 * step.durationMs) / longest : 0) + '%' }}
                        />
                      </span>
                      <span className="w-14 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                        {duration(step.durationMs)}
                      </span>
                    </>
                  )}
                </li>
              )
            })}
          </ol>
        )}
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {verified && run.reportHref && (
            <a className={link} href={run.reportHref}>
              Full report <ArrowUpRight className="inline size-3.5" aria-hidden />
            </a>
          )}
          <a
            className={link}
            href={withProjectScope('/test-runs/' + encodeURIComponent(run.testRunId), scope.projectId)}
          >
            Test run details
          </a>
          {run.status === 'COMPLETED' && (
            <a
              className={link}
              href={withProjectScope(
                '/quality-journeys/' +
                  encodeURIComponent(scope.journeyId) +
                  '/release-review/' +
                  encodeURIComponent(run.testRunId) +
                  (run.scenarioRevisionId ? '?scenarioRevisionId=' + encodeURIComponent(run.scenarioRevisionId) : ''),
                scope.projectId,
              )}
            >
              Release sign-off preview
            </a>
          )}
        </div>
      </div>
    </details>
  )
}

type Props = {
  gaps?: (import('@/lib/quality-journey/requirement-coverage').CoverageGap & {
    testRunIds: string[]
    scenarioRevisionIds?: string[]
  })[]
  runs: Run[]
  scope: { journeyId: string; projectId: string }
  browser?: string
  inspectionOnly?: boolean
  runCount?: number
  risks: string[]
  recommendations: string[]
}
export function JourneyResultsReport({
  runs,
  gaps = [],
  scope,
  browser,
  risks,
  recommendations,
  inspectionOnly,
  runCount,
}: Props) {
  const [filter, setFilter] = useState('all')
  const recordedRuns = new Set(runs.map(run => run.testRunId)).size
  const visible = runs.filter(run => filter === 'all' || run.outcome === filter)
  const evidence = selectEvidenceStep(visible)
  const limits = inspectionOnly
    ? [
        'This run only checked page navigation and visible content. It didn’t type into fields, submit a form or check the results of an interaction.',
        ...risks,
      ]
    : risks
  return (
    <article
      id="run-results"
      tabIndex={-1}
      aria-label="Result and evidence"
      className="app-focus min-w-0 scroll-mt-4 space-y-4 rounded-lg px-1 py-2 text-sm text-foreground"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold tracking-tight">Test report</h2>
        {browser && (
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Monitor className="size-4" aria-hidden />
            {browser}
          </span>
        )}
      </header>
      {runCount && runCount > recordedRuns ? (
        <p className="text-xs text-warning">
          Showing {recordedRuns} of {runCount} recorded test runs.
        </p>
      ) : null}
      {gaps.length > 0 && (
        <section
          className="space-y-2 rounded-lg border border-warning-border/70 bg-warning-surface/50 p-3"
          aria-label="Missing coverage"
        >
          {gaps.map(g => (
            <div key={g.requirementId}>
              <h3 className="flex items-center gap-2 font-medium text-warning">
                <CircleAlert aria-hidden className="size-4" />
                Requirement unverified
              </h3>
              <p className="mt-1">{g.statement}</p>
              <p className="text-[13px] text-muted-foreground">{g.reason}</p>
            </div>
          ))}
        </section>
      )}
      {gaps.length ? (
        <details>
          <summary className="app-focus w-fit cursor-pointer text-xs text-muted-foreground">
            View recorded check outcomes
          </summary>
          <Outcomes runs={runs} />
        </details>
      ) : (
        <Outcomes runs={runs} />
      )}
      <section aria-label="Tests run">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">What was tested</h3>
          {runs.length > 1 && (
            <NativeSelect
              className="h-8 text-xs"
              aria-label="Filter tests by outcome"
              value={filter}
              onChange={e => setFilter(e.target.value)}
            >
              <option value="all">All tests ({runs.length})</option>
              {counts(runs.map(run => run.outcome)).map(
                ({ state, total }) =>
                  total > 0 && (
                    <option key={state} value={state}>
                      {outcomes[state].label} ({total})
                    </option>
                  ),
              )}
            </NativeSelect>
          )}
        </div>
        <div aria-live="polite" className="sr-only">
          {visible.length} of {runs.length} tests shown
        </div>
        {visible.map(run => (
          <TestDetails
            key={run.scenarioRevisionId ?? run.testRunId}
            position={runs.indexOf(run) + 1}
            limited={gaps.some(
              g =>
                g.testRunIds.includes(run.testRunId) &&
                (!run.scenarioRevisionId ||
                  !g.scenarioRevisionIds?.length ||
                  g.scenarioRevisionIds.includes(run.scenarioRevisionId)),
            )}
            run={run}
            scope={scope}
            startOpen={visible.length === 1 || run.outcome === 'FAILED' || run.outcome === 'UNVERIFIED'}
          />
        ))}
      </section>
      {evidence?.step.status === 'FAILED' && (
        <a className={link} href={evidence.step.reportHref}>
          Show me where
        </a>
      )}
      {limits.length > 0 && (
        <aside
          aria-label="Coverage limitations"
          className="space-y-2 rounded-lg border border-warning-border/70 bg-warning-surface/50 p-3 text-[13px] leading-5 [overflow-wrap:anywhere]"
        >
          <h3 className="flex items-center gap-2 font-medium text-warning">
            <CircleAlert aria-hidden className="size-4" />
            Coverage limitations
          </h3>
          <p>{limits[0]}</p>
          {(limits.length > 1 || recommendations.length > 0) && (
            <details className="space-y-2">
              <summary className="app-focus w-fit cursor-pointer rounded-sm text-xs font-medium">
                More details and next steps
              </summary>
              {limits.slice(1).map((text, i) => (
                <p key={i}>{text}</p>
              ))}
              {recommendations.length > 0 && <h4 className="font-semibold">Recommended next steps</h4>}
              {recommendations.map((text, i) => (
                <p key={i}>{text}</p>
              ))}
            </details>
          )}
        </aside>
      )}
    </article>
  )
}
