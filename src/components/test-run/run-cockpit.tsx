'use client'

import { Activity, CircleCheck, CircleDot, CircleX, Clock3, ListChecks, ScrollText } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { StatusBadge } from '@/components/ui/status-badge'
import type { RunCaseState, RunProgress, RunStepState } from '@/lib/test-run/run-progress'
import { cn } from '@/lib/utils'

import { RunPermissionRequestCard } from './run-permission-request'
import { useRunProgress } from './use-run-progress'

const testStates = {
  PASSED: { label: 'Passed', tone: 'success', color: 'bg-success' },
  FAILED: { label: 'Failed', tone: 'danger', color: 'bg-danger' },
  RUNNING: { label: 'Running', tone: 'info', color: 'bg-info' },
  QUEUED: { label: 'Queued', tone: 'neutral', color: 'bg-muted' },
  CANCELLED: { label: 'Cancelled', tone: 'warning', color: 'bg-warning' },
  NO_RESULT: { label: 'No result', tone: 'neutral', color: 'bg-input' },
} as const

const stepStates = {
  PASSED: { label: 'Passed', tone: 'success', icon: CircleCheck, color: 'bg-success' },
  FAILED: { label: 'Failed', tone: 'danger', icon: CircleX, color: 'bg-danger' },
  SKIPPED: { label: 'Skipped', tone: 'neutral', icon: CircleDot, color: 'bg-input' },
  PENDING: { label: 'Pending', tone: 'warning', icon: Clock3, color: 'bg-warning' },
  UNDEFINED: { label: 'Undefined', tone: 'warning', icon: CircleDot, color: 'bg-warning' },
  RUNNING: { label: 'Running', tone: 'info', icon: Activity, color: 'bg-info' },
} as const satisfies Record<RunStepState, { label: string; tone: string; icon: typeof CircleDot; color: string }>

const caseOrder: RunCaseState[] = ['PASSED', 'FAILED', 'RUNNING', 'QUEUED', 'CANCELLED', 'NO_RESULT']

const needsPermission = { label: 'Needs permission', tone: 'warning' } as const

function runOutcome(progress: RunProgress) {
  switch (progress.status) {
    case 'QUEUED':
      return { label: 'Queued', tone: 'neutral' } as const
    case 'RUNNING':
      return { label: 'Running', tone: 'info' } as const
    case 'CANCELLING':
      return { label: 'Stopping', tone: 'warning' } as const
    case 'CANCELLED':
      return { label: 'Cancelled', tone: 'warning' } as const
    case 'COMPLETED':
      if (progress.result === 'PASSED' || progress.result === 'FAILED') return testStates[progress.result]
      if (progress.result === 'BLOCKED') return { label: 'Blocked', tone: 'warning' } as const
      return { label: 'Finished · no verified result', tone: 'neutral' } as const
  }
}

function TestProgressBar({ cases }: { cases: RunProgress['cases'] }) {
  const counts = caseOrder.map(state => ({
    ...testStates[state],
    state,
    count: cases.filter(item => item.state === state).length,
  }))
  const finished = cases.filter(item => item.state !== 'RUNNING' && item.state !== 'QUEUED').length

  return (
    <section aria-label="Test progress" className="space-y-2 rounded-xl border border-border bg-background p-3 sm:p-4">
      <p className="text-sm font-medium">
        {finished} of {cases.length} tests finished
      </p>
      {cases.length > 0 ? (
        <>
          <div
            aria-label="Completed tests"
            aria-valuemin={0}
            aria-valuemax={cases.length}
            aria-valuenow={finished}
            aria-valuetext={`${finished} of ${cases.length} tests finished`}
            className="flex h-2.5 overflow-hidden rounded-full bg-muted"
            role="progressbar"
          >
            {counts
              .filter(item => item.count > 0)
              .map(item => (
                <span
                  className={cn('h-full', item.state !== 'RUNNING' && item.state !== 'QUEUED' && item.color)}
                  key={item.label}
                  style={{ flex: item.count }}
                />
              ))}
          </div>
          <ul aria-label="Test outcomes" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {counts
              .filter(item => item.count > 0)
              .map(item => (
                <li className="flex items-center gap-1.5" key={item.label}>
                  <span
                    aria-hidden="true"
                    className={cn('size-2 rounded-full border border-foreground/20', item.color)}
                  />
                  <span>
                    <b className="font-semibold text-foreground">{item.count}</b> {item.label.toLowerCase()}
                  </span>
                </li>
              ))}
          </ul>
        </>
      ) : null}
    </section>
  )
}

function ActiveTests({ cases, onSelect }: { cases: RunProgress['cases']; onSelect: (id: string) => void }) {
  const active = cases.filter(item => item.state === 'RUNNING')
  if (!active.length) return null
  return (
    <section aria-label="Active tests" className="rounded-xl border border-info-border/45 bg-info-surface p-3 sm:p-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <Activity aria-hidden="true" className="size-4 text-info" />
        {active.length === 1 ? 'Running now' : `${active.length} tests running`}
      </h3>
      <ul className="mt-2 grid gap-2 sm:grid-cols-2">
        {active.slice(0, 4).map(item => (
          <li className="min-w-0" key={item.id}>
            <button
              className="app-focus block w-full break-words rounded-md text-left text-sm hover:underline"
              onClick={() => onSelect(item.id)}
              type="button"
            >
              <span className="block font-medium">{item.title}</span>
              <span className="block text-xs text-muted-foreground" aria-live="polite">
                {item.currentStep ?? 'Preparing or finishing this test'}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {active.length > 4 && (
        <p className="mt-2 text-xs text-muted-foreground">Choose a test below to inspect the other active tests.</p>
      )}
    </section>
  )
}

type SelectedTest = NonNullable<RunProgress['selected']>

function StepTimeline({
  selected,
  status,
  recorded,
}: {
  selected: SelectedTest
  status: RunProgress['status']
  recorded?: boolean
}) {
  const reported = selected.steps.filter(step => step.state !== 'RUNNING').length
  const terminal = status === 'COMPLETED' || status === 'CANCELLED'

  return (
    <section aria-label="Test steps" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <ListChecks aria-hidden="true" className="size-4 text-muted-foreground" />
          Test steps
        </h3>
        {selected.totalSteps > 0 && (
          <span className="text-xs text-muted-foreground">
            {reported} of {selected.totalSteps} steps reported ·{' '}
            {selected.source === 'report' ? 'Saved report' : recorded ? 'Last recorded' : 'Live'}
          </span>
        )}
      </div>
      {selected.totalSteps > 0 && (
        <>
          <div
            aria-label="Steps reported"
            aria-valuemin={0}
            aria-valuemax={selected.totalSteps}
            aria-valuenow={reported}
            className="flex h-1.5 gap-px overflow-hidden rounded-full bg-muted"
            role="progressbar"
          >
            {selected.steps.map(step => (
              <span
                className={cn('h-full flex-1', step.state !== 'RUNNING' && stepStates[step.state].color)}
                key={step.index}
              />
            ))}
            {selected.totalSteps > selected.steps.length && (
              <span className="bg-muted" style={{ flex: selected.totalSteps - selected.steps.length }} />
            )}
          </div>
          {selected.source === 'report' &&
            selected.steps.length === selected.totalSteps &&
            selected.steps.every(step => step.state === 'SKIPPED') && (
              <p className="text-sm">The report marks every step as skipped.</p>
            )}
          <ol
            aria-label={`Steps for ${selected.title}`}
            className="divide-y divide-border rounded-xl border border-border bg-background"
          >
            {selected.steps.map(step => {
              const meta = stepStates[step.state]
              const Icon = meta.icon
              return (
                <li className="px-3 py-2.5 sm:px-4" key={step.index}>
                  <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2">
                    <Icon
                      aria-hidden="true"
                      className={cn('mt-0.5 size-4', {
                        'text-info': step.state === 'RUNNING',
                        'text-success': step.state === 'PASSED',
                        'text-danger': step.state === 'FAILED',
                        'text-muted-foreground': !['RUNNING', 'PASSED', 'FAILED'].includes(step.state),
                      })}
                    />
                    <p className="break-words text-sm">
                      <span className="mr-2 font-mono text-xs text-muted-foreground">{step.index + 1}</span>
                      {step.label}
                    </p>
                    <StatusBadge
                      tone={meta.tone}
                      label={recorded && step.state === 'RUNNING' ? 'Last active' : meta.label}
                    />
                  </div>
                  {step.error && (
                    <pre className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-md border border-danger-border/50 bg-danger-surface p-2 text-xs text-danger">
                      {step.error}
                    </pre>
                  )}
                </li>
              )
            })}
          </ol>
        </>
      )}
      {!selected.steps.length && (
        <p className="rounded-lg border border-border p-3 text-sm text-muted-foreground">
          {recorded
            ? 'No steps were recorded for this test.'
            : terminal
              ? 'Step evidence is unavailable for this check.'
              : 'Waiting for the runner to report steps for this test.'}
        </p>
      )}
    </section>
  )
}

type RunCockpitProps = {
  runId: string
  projectId: string
  logsHref: string
  actions?: ReactNode
  stepsInStage?: boolean
  ownershipUnconfirmed?: boolean
  pageStatus?: string
  onProgress?: (runId: string, progress: RunProgress | null) => void
}

export function RunCockpit({
  runId,
  projectId,
  logsHref,
  actions,
  onProgress,
  stepsInStage,
  ownershipUnconfirmed,
  pageStatus,
}: RunCockpitProps) {
  const [caseId, setCaseId] = useState<string>()
  const { progress, unavailable, refresh } = useRunProgress(runId, projectId, caseId, pageStatus)
  useEffect(() => {
    onProgress?.(runId, unavailable || ownershipUnconfirmed ? null : progress)
    return () => onProgress?.(runId, null)
  }, [onProgress, runId, progress, unavailable, ownershipUnconfirmed])

  return (
    <section aria-label="Run cockpit" className="min-w-0 space-y-4 rounded-xl border border-border bg-card p-3 sm:p-4">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Activity aria-hidden="true" className="size-4 text-info" />
            Run cockpit
          </h2>
          {progress && <p className="mt-1 break-words text-sm text-muted-foreground">{progress.name}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {ownershipUnconfirmed ? (
            <StatusBadge label="Termination unverified" tone="warning" />
          ) : (
            progress && <StatusBadge {...(progress.permission ? needsPermission : runOutcome(progress))} />
          )}
          {actions}
        </div>
      </header>
      {ownershipUnconfirmed && (
        <p role="status" className="text-sm text-warning">
          Showing the last recorded progress. Appraise cannot confirm whether the runner is still active.
        </p>
      )}
      {unavailable ? (
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground" role="status">
          <p>
            {progress
              ? 'Updates interrupted. Showing the last recorded state.'
              : 'Run progress is temporarily unavailable.'}
          </p>
          <Button size="sm" variant="outline" onClick={refresh}>
            Refresh progress
          </Button>
        </div>
      ) : !progress ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading run progress…
        </p>
      ) : null}
      {progress && (
        <>
          <div aria-live="polite">
            {progress.permission && !ownershipUnconfirmed && (
              <RunPermissionRequestCard
                key={progress.permission.requestId}
                runId={runId}
                testTitle={progress.permissionTest}
                request={progress.permission}
                onAnswered={refresh}
              />
            )}
          </div>
          <TestProgressBar cases={progress.cases} />
          {!ownershipUnconfirmed && (!stepsInStage || progress.cases.length > 1) && (
            <ActiveTests cases={progress.cases} onSelect={setCaseId} />
          )}
          {progress.selected && (
            <div className="space-y-3">
              {progress.cases.length > 1 ? (
                <Select
                  value={caseId ?? progress.selected.id}
                  onValueChange={setCaseId}
                  items={progress.cases.map(item => ({ value: item.id, label: item.title }))}
                >
                  <SelectTrigger aria-label="Choose test scenario" className="max-w-112">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {progress.cases.map(item => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.title} · {testStates[item.state].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <p className="break-words text-sm font-medium">{progress.selected.title}</p>
              )}
              {!stepsInStage && (
                <StepTimeline selected={progress.selected} status={progress.status} recorded={ownershipUnconfirmed} />
              )}
            </div>
          )}
        </>
      )}
      <Link
        href={logsHref}
        onClick={() => {
          if (logsHref !== '#test-run-logs') return
          const logs = document.getElementById('test-run-logs')
          if (logs instanceof HTMLDetailsElement) logs.open = true
        }}
        className="app-focus inline-flex items-center gap-1.5 rounded-sm text-sm font-medium text-info hover:underline"
      >
        <ScrollText aria-hidden="true" className="size-4" />
        View technical logs
      </Link>
    </section>
  )
}
