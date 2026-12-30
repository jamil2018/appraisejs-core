import type { ReactNode } from 'react'
import { ArrowUpRight, CircleAlert, CircleCheck, CircleDashed, CircleDot, CircleMinus, CircleX } from 'lucide-react'

import { FailureSummary } from '@/components/test-run/failure-summary'
import type {
  ConversationJourneyEvidenceRun as Run,
  ConversationJourneyEvidenceStep as Step,
} from '@/services/conversation/conversation-journey-evidence'

import { readResult, type CheckedItem, type ResultState, type ResultUnit } from './journey-result-summary'
import { stepLabel } from './journey-task-messages'

export const resultStates = {
  PASSED: { label: 'Passed', color: 'text-success', icon: CircleCheck },
  FAILED: { label: 'Failed', color: 'text-danger', icon: CircleX },
  PARTLY_RUN: { label: 'Partly run', color: 'text-warning', icon: CircleDot },
  UNVERIFIED: { label: 'Unverified', color: 'text-warning', icon: CircleAlert },
  SKIPPED: { label: 'Skipped', color: 'text-muted-foreground', icon: CircleMinus },
  NOT_RUN: { label: 'Not run', color: 'text-muted-foreground', icon: CircleDashed },
} as const satisfies Record<ResultState, { label: string; color: string; icon: unknown }>
const order = Object.keys(resultStates) as ResultState[]

const tones = {
  success: { icon: CircleCheck, color: 'text-success', panel: 'border-success-border/60 bg-success-surface/40' },
  danger: { icon: CircleX, color: 'text-danger', panel: 'border-danger-border/60 bg-danger-surface/40' },
  warning: { icon: CircleAlert, color: 'text-warning', panel: 'border-warning-border/60 bg-warning-surface/40' },
}
const link = 'app-focus rounded-sm text-info underline-offset-4 hover:underline'

/** Icon and word together, so a state never depends on color alone. */
export function ResultMark({ state, label }: { state: ResultState; label?: string }) {
  const { icon: Icon, color, label: name } = resultStates[state]
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-medium">
      <Icon aria-hidden className={'size-4 shrink-0 ' + color} />
      {label ?? name}
    </span>
  )
}

function Ring({ items }: { items: readonly CheckedItem[] }) {
  const counts = order.map(state => items.filter(item => item.state === state).length)
  const gap = counts.filter(Boolean).length > 1 ? 2 : 0
  const share = (n: number) => (100 * n) / items.length
  return (
    <div className="relative size-28 shrink-0">
      <svg viewBox="0 0 100 100" className="size-full -rotate-90" fill="none" aria-hidden>
        <circle cx="50" cy="50" r="43" stroke="currentColor" strokeWidth="9" className="text-muted" />
        {order.map((state, i) => {
          if (!counts[i]) return null
          const before = counts.slice(0, i).reduce((sum, n) => sum + n, 0)
          const length = share(counts[i]) - gap
          return (
            <circle
              key={state}
              cx="50"
              cy="50"
              r="43"
              pathLength={100}
              stroke="currentColor"
              strokeWidth="9"
              className={resultStates[state].color + (state === 'NOT_RUN' ? ' opacity-40' : '')}
              strokeDasharray={length + ' ' + (100 - length)}
              strokeDashoffset={-share(before)}
            />
          )
        })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <strong className="text-2xl font-semibold tabular-nums leading-7">
          {counts[0]}/{items.length}
        </strong>
        <span className="text-xs text-muted-foreground">passed</span>
      </div>
    </div>
  )
}

/** The whole result in one look: how many passed, what did not, and what to do when nothing failed. */
export function ResultOverview({
  items,
  unit,
  pending,
  next,
  meta,
}: {
  items: readonly CheckedItem[]
  unit: ResultUnit
  /** The tests ran, but nobody has compared them with the requirements yet. */
  pending?: boolean
  next?: string
  meta?: ReactNode
}) {
  const { headline, tone, passed } = readResult(items, unit)
  // Tests alone never settle a requirement, so a pending pass is not shown as a finished one.
  const {
    icon: Icon,
    color,
    panel,
  } = pending && tone === 'success' ? { ...tones.success, panel: 'border-border bg-card' } : tones[tone]
  return (
    <section
      aria-label="Result"
      className={'flex flex-wrap items-center gap-x-6 gap-y-4 rounded-xl border p-4 sm:p-5 ' + panel}
    >
      {items.length > 0 && <Ring items={items} />}
      <div className="min-w-0 flex-[1_1_14rem] space-y-2">
        <h2 className="flex items-center gap-2 text-xl font-semibold leading-tight tracking-tight">
          <Icon aria-hidden className={'size-6 shrink-0 ' + color} />
          {headline}
        </h2>
        {passed < items.length && (
          <ul aria-label={'Results by ' + unit} className="flex flex-wrap gap-x-4 gap-y-1.5 tabular-nums">
            {order.map(state => {
              const n = items.filter(item => item.state === state).length
              return (
                n > 0 && (
                  <li key={state}>
                    <ResultMark state={state} label={n + ' ' + resultStates[state].label.toLowerCase()} />
                  </li>
                )
              )
            })}
          </ul>
        )}
        {pending && <p className="text-sm">These results have not been checked against your requirements yet.</p>}
        {next && <p className="text-sm">{next}</p>}
        {meta && <p className="text-xs text-muted-foreground">{meta}</p>}
      </div>
    </section>
  )
}

export function stepState(step: Step): ResultState {
  return step.status === 'PENDING' || step.status === 'UNDEFINED' ? 'UNVERIFIED' : step.status
}

/** One block per step, so the place where a test stopped is visible before reading anything. */
export function StepTrack({ steps }: { steps: readonly Step[] }) {
  const failed = steps.findIndex(step => step.status === 'FAILED')
  if (failed < 0) return null
  return (
    <figure className="space-y-1.5">
      <div aria-hidden className="flex h-2 max-w-md gap-0.5">
        {steps.map(step => {
          const state = stepState(step)
          return (
            <span
              key={step.id}
              className={
                'min-w-0 flex-1 rounded-sm bg-current ' +
                resultStates[state].color +
                (state === 'SKIPPED' ? ' opacity-40' : '')
              }
            />
          )
        })}
      </div>
      <figcaption className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
        Stopped at step {failed + 1} of {steps.length} · {stepLabel(steps[failed].label)}
      </figcaption>
    </figure>
  )
}

export type FailedCheck = { id: string; title: string; run?: Run | null; observation?: string }

export function FailedChecks({ failures }: { failures: readonly FailedCheck[] }) {
  if (!failures.length) return null
  return (
    <section aria-label="What failed" className="space-y-3">
      <h3 className="text-base font-semibold">What failed</h3>
      {failures.map(({ id, title, run, observation }) => {
        const steps = run?.steps ?? []
        const step = steps.find(item => item.status === 'FAILED')
        return (
          <article
            key={id}
            aria-label={title}
            className="space-y-2 rounded-xl border border-l-4 border-l-danger bg-card p-4 text-sm [overflow-wrap:anywhere]"
          >
            <h4 className="font-medium">{title}</h4>
            <StepTrack steps={steps} />
            {run?.failure ? (
              <FailureSummary failure={run.failure} />
            ) : (
              <p>{observation ?? 'The recorded reason is not available. Open the failed step to see what happened.'}</p>
            )}
            {step && (
              <p className="flex flex-wrap gap-x-4 gap-y-1">
                <a className={link} href={step.reportHref}>
                  Show me where <ArrowUpRight aria-hidden className="inline size-3.5" />
                </a>
                {step.screenshotHref && (
                  <a className={link} href={step.screenshotHref}>
                    Screenshot
                  </a>
                )}
              </p>
            )}
          </article>
        )
      })}
    </section>
  )
}

const defaultReasons: Partial<Record<ResultState, string>> = {
  NOT_RUN: 'The last run did not include this.',
  PARTLY_RUN: 'The last run covered only some of the tests for this.',
  SKIPPED: 'The test did not get far enough to check this.',
  UNVERIFIED: 'Appraise has no verified result for this.',
}

/** Everything that neither passed nor failed. The same reason is written once. */
export function UnconfirmedChecks({ items }: { items: readonly CheckedItem[] }) {
  const groups = new Map<string, { state: ResultState; reason: string; items: CheckedItem[] }>()
  for (const item of items) {
    if (item.state === 'PASSED' || item.state === 'FAILED') continue
    const reason = item.reason || defaultReasons[item.state]!
    const key = item.state + reason
    const group = groups.get(key) ?? { state: item.state, reason, items: [] }
    group.items.push(item)
    groups.set(key, group)
  }
  if (!groups.size) return null
  return (
    <section aria-label="Not confirmed" className="space-y-3">
      <h3 className="text-base font-semibold">Not confirmed</h3>
      {Array.from(groups, ([key, group]) => (
        <div
          key={key}
          className={
            'space-y-2 rounded-xl border border-l-4 bg-card p-4 text-sm [overflow-wrap:anywhere] ' +
            (group.state === 'UNVERIFIED' || group.state === 'PARTLY_RUN'
              ? 'border-l-warning'
              : 'border-l-muted-foreground')
          }
        >
          <ResultMark state={group.state} />
          {group.items.every(item => item.unnamed) ? (
            <p className="font-medium">{group.items.length === 1 ? '1 test' : group.items.length + ' tests'}</p>
          ) : (
            <ul className="space-y-1 font-medium">
              {group.items.map(item => (
                <li key={item.id}>{item.title}</li>
              ))}
            </ul>
          )}
          <p className="text-muted-foreground">{group.reason}</p>
        </div>
      ))}
    </section>
  )
}
