'use client'

import { useState } from 'react'
import { ArrowUpRight, ChevronDown } from 'lucide-react'
import { NativeSelect } from '@/components/ui/native-select'
import { withProjectScope } from '@/lib/project-scope'
import type {
  ConversationJourneyEvidenceRun as Run,
  ConversationJourneyEvidenceStep as Step,
} from '@/services/conversation/conversation-journey-evidence'
import { stepLabel } from './journey-task-messages'
import { outcomes, unverifiedReasons } from './journey-outcomes'
import {
  reviewedItems,
  runsFor,
  testItems,
  type RequirementGap,
  type ResultState,
  type ReviewedRequirement,
} from './journey-result-summary'
import { FailedChecks, ResultMark, ResultOverview, resultStates, stepState, UnconfirmedChecks } from './journey-verdict'

const link = 'app-focus rounded-sm text-xs text-info underline-offset-4 hover:underline'
/** A short list is faster to read than to filter. */
const filterFrom = 6

function duration(ms: number) {
  if (ms === 0) return '0 ms'
  if (ms < 1) return '<1 ms'
  return ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : Math.round(ms) + ' ms'
}

function TestDetails({
  run,
  position,
  scope,
  limited,
}: {
  run: Run
  position: number
  scope: Props['scope']
  limited: boolean
}) {
  const verified = run.outcome !== 'UNVERIFIED'
  const steps = verified ? run.steps : []
  const longest = Math.max(0, ...steps.map(step => step.durationMs ?? 0))
  const failed = steps.find(step => step.status === 'FAILED')
  return (
    <details className="group/test min-w-0 border-b border-border/60 last:border-0">
      <summary className="app-focus flex cursor-pointer list-none items-center gap-2 rounded-sm py-3 [&::-webkit-details-marker]:hidden">
        <ChevronDown
          aria-hidden
          className="size-4 shrink-0 -rotate-90 text-muted-foreground group-open/test:rotate-0"
        />
        <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">
          {run.title || 'Test run ' + position}
        </span>
        {limited && run.outcome === 'PASSED' ? (
          <ResultMark state="UNVERIFIED" label="Coverage unverified" />
        ) : (
          <ResultMark state={run.outcome} />
        )}
      </summary>
      <div className="space-y-3 pb-3 sm:pl-6">
        {run.reason && <p className="text-[13px] text-muted-foreground">{unverifiedReasons[run.reason]}</p>}
        {failed?.errorMessage && (
          <p className="line-clamp-3 border-l-2 border-danger pl-2 text-[13px] text-danger [overflow-wrap:anywhere]">
            {failed.errorMessage}
          </p>
        )}
        {steps.length > 0 && (
          <ol aria-label="Checks and durations" className="space-y-2.5">
            {steps.map(step => {
              const state = stepState(step)
              const { icon: Icon, color } = resultStates[state]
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
  gaps?: RequirementGap[]
  /** Set once the results have been compared with the approved requirements. */
  requirements?: ReviewedRequirement[]
  runs: Run[]
  scope: { journeyId: string; projectId: string }
  browser?: string
  inspectionOnly?: boolean
  runCount?: number
  /** The report can be approved right below. */
  closable?: boolean
  risks: string[]
  recommendations: string[]
}

function runMeta(runs: Run[], browser?: string) {
  const steps: Step[] = runs.flatMap(run => (run.outcome === 'UNVERIFIED' ? [] : run.steps))
  const timed = steps.length > 0 && steps.every(step => step.durationMs !== undefined)
  return [
    runs.length + (runs.length === 1 ? ' test' : ' tests'),
    browser,
    timed && duration(steps.reduce((sum, step) => sum + (step.durationMs ?? 0), 0)),
  ]
    .filter(Boolean)
    .join(' · ')
}

function nextAction(states: ResultState[], closable?: boolean) {
  if (states.includes('FAILED')) return
  if (states.every(state => state === 'PASSED')) return closable ? 'Approve the report below to finish.' : undefined
  return 'Check the items below before you rely on this result.'
}

export function JourneyResultsReport({
  runs,
  gaps = [],
  requirements = [],
  scope,
  browser,
  risks,
  recommendations,
  inspectionOnly,
  runCount,
  closable,
}: Props) {
  const recordedRuns = new Set(runs.map(run => run.testRunId)).size
  const reviewed = requirements.length > 0
  const tests = testItems(runs, gaps)
  const items = reviewed ? reviewedItems(requirements, runs, gaps) : tests
  const failures = runs.flatMap((run, i) =>
    run.outcome === 'FAILED' ? [{ id: tests[i].id, title: tests[i].title, run }] : [],
  )
  return (
    <article
      id="run-results"
      tabIndex={-1}
      aria-label="Result and evidence"
      className="app-focus min-w-0 scroll-mt-4 space-y-5 rounded-lg px-1 py-2 text-sm text-foreground"
    >
      <ResultOverview
        items={items}
        unit={reviewed ? 'requirement' : 'test'}
        pending={!reviewed}
        next={
          reviewed
            ? nextAction(
                items.map(item => item.state),
                closable,
              )
            : undefined
        }
        meta={runMeta(runs, browser)}
      />
      {runCount && runCount > recordedRuns ? (
        <p className="text-xs text-warning">
          Showing {recordedRuns} of {runCount} recorded test runs.
        </p>
      ) : null}
      <FailedChecks failures={failures} />
      <UnconfirmedChecks items={items} />
      <NotCovered
        limits={
          inspectionOnly
            ? ['This run only checked page navigation and visible content. It didn’t try any interactions.', ...risks]
            : risks
        }
        recommendations={recommendations}
      />
      <Tests runs={runs} gaps={gaps} scope={scope} />
    </article>
  )
}

function Tests({ runs, gaps, scope }: { runs: Run[]; gaps: RequirementGap[]; scope: Props['scope'] }) {
  const [filter, setFilter] = useState('all')
  const visible = runs.filter(run => filter === 'all' || run.outcome === filter)
  const limited = new Set(gaps.flatMap(gap => runsFor(gap, runs)))
  return (
    <section aria-label="Tests run">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold">What was tested</h3>
        {runs.length >= filterFrom && (
          <NativeSelect
            className="h-8 text-xs"
            aria-label="Filter tests by outcome"
            value={filter}
            onChange={e => setFilter(e.target.value)}
          >
            <option value="all">All tests ({runs.length})</option>
            {Object.entries(outcomes).map(([state, { label }]) => {
              const total = runs.filter(run => run.outcome === state).length
              return (
                total > 0 && (
                  <option key={state} value={state}>
                    {label} ({total})
                  </option>
                )
              )
            })}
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
          limited={limited.has(run)}
          run={run}
          scope={scope}
        />
      ))}
    </section>
  )
}

function NotCovered({ limits, recommendations }: { limits: string[]; recommendations: string[] }) {
  if (!limits.length && !recommendations.length) return null
  const [first, ...others] = limits
  const more = others.length > 0 || recommendations.length > 0
  return (
    <aside
      aria-label="Coverage limitations"
      className="space-y-2 rounded-xl border bg-card p-4 text-sm [overflow-wrap:anywhere]"
    >
      {first && (
        <>
          <h3 className="font-medium">Not covered</h3>
          <p className="text-muted-foreground">{first}</p>
        </>
      )}
      {more && (
        <details className="space-y-2">
          <summary className="app-focus w-fit cursor-pointer rounded-sm text-xs font-medium">
            {first ? 'More details and next steps' : 'Suggested next steps'}
          </summary>
          {others.map((text, i) => (
            <p key={i}>{text}</p>
          ))}
          {first && recommendations.length > 0 && <h4 className="font-medium">Suggested next steps</h4>}
          {recommendations.map((text, i) => (
            <p key={i}>{text}</p>
          ))}
        </details>
      )}
    </aside>
  )
}
