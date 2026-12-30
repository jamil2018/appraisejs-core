'use client'

import { Fragment, useCallback, useState, type ReactNode } from 'react'
import styles from './journey-stage-timeline.module.css'
import { cn } from '@/lib/utils'

import {
  agentStageForLifecycle,
  agentStageForRole,
  journeyAgentStages,
  type JourneyAgentStage,
  type JourneyAgentMessage,
  type JourneyStageActivity,
} from '@/lib/quality-journey/agent-stages'

import { liveStepMessages } from './journey-task-messages'
import type { RunProgress } from '@/lib/test-run/run-progress'
import { StageRunContext, StageMessages, StageSignalContext, type StageSignal, type StageTask } from './stage-messages'
import { useJourneyStatusObservationContext } from './journey-status-observation'

// These stages open pages in the browser before an agent gets its assignment.
const browserOpenings: Partial<Record<JourneyAgentStage, string>> = {
  SCENARIO_DESIGN: 'The criteria are approved. Next I’m finding out what can be tested on the pages.',
  AUTOMATION: 'The scenarios are approved. I’m checking them against the pages first.',
}

function browserOpening(stage: JourneyAgentStage): JourneyAgentMessage[] {
  const content = browserOpenings[stage]
  return content ? [{ id: 'opening-' + stage, ordinal: 0, stage, content }] : []
}

function StageConnector() {
  return (
    <span
      aria-hidden="true"
      className={cn(styles.line, 'absolute -bottom-5 left-1 top-5 w-px -translate-x-1/2 bg-muted-foreground/40')}
    />
  )
}

export function JourneyStageTimeline({
  activity,
  currentWork,
  discussion,
  externalFocus,
  stageStatus,
  taskMessages,
  stageContent,
  hasReport,
  runningTestIds,
  question,
  designNeedsAttention,
  working,
  unifiedDesign,
  followLive,
  isPartialHistory,
  lastSavedOrdinal,
  messages,
  stage,
  status,
}: {
  activity: JourneyStageActivity[]
  currentWork?: ReactNode
  discussion?: ReactNode
  externalFocus?: boolean
  stageStatus?: ReactNode
  hasReport?: boolean
  stageContent?: Partial<Record<JourneyAgentStage, ReactNode>>
  taskMessages?: Partial<Record<JourneyAgentStage, StageTask[]>>
  runningTestIds?: string[]
  question?: boolean
  designNeedsAttention?: boolean
  working?: boolean
  unifiedDesign?: boolean
  followLive: boolean
  isPartialHistory: boolean
  lastSavedOrdinal: number
  messages: JourneyAgentMessage[]
  stage: string
  status: string
}) {
  const observation = useJourneyStatusObservationContext()
  const [signal, setSignal] = useState<StageSignal>()
  const [liveRun, setLiveRun] = useState<{ id: string; steps: ReturnType<typeof liveStepMessages> }>()
  const reportProgress = useCallback((id: string, progress: RunProgress | null) => {
    setLiveRun(progress ? { id, steps: liveStepMessages(progress) } : undefined)
  }, [])
  const snapshot = followLive ? observation.snapshot : null
  // Keep assignment identities intact while presenting one design session.
  const groupFor = (id?: JourneyAgentStage) => (unifiedDesign && id === 'DISCOVERY' ? 'SCENARIO_DESIGN' : id)
  const liveStage = snapshot?.lifecycle.stage ?? stage
  const currentStage = followLive ? groupFor(agentStageForLifecycle(liveStage)) : undefined
  const currentStatus = snapshot?.lifecycle.status ?? status
  const liveSteps =
    currentStage === 'EXECUTION' &&
    currentStatus === 'ACTIVE' &&
    liveRun &&
    runningTestIds?.includes(liveRun.id) &&
    !observation.isOutdated
      ? liveRun.steps
      : undefined
  const saved = new Map(messages.map(message => [message.id, message]))
  for (const message of snapshot?.agentMessages ?? []) {
    if (message.stage && message.ordinal > lastSavedOrdinal && !saved.has(message.id)) saved.set(message.id, message)
  }
  const progress = snapshot?.agentProgress
  const attempt = snapshot?.activity

  const progressStage = groupFor(
    progress?.stage ??
      agentStageForRole(progress?.role ?? '') ??
      (progress?.active ? agentStageForLifecycle(liveStage) : undefined),
  )
  const renderedStage = groupFor(agentStageForLifecycle(stage))
  const currentAttemptStage = attempt ? groupFor(agentStageForRole(attempt.role)) : undefined
  const hasQuestion = Boolean(
    snapshot?.attention?.unresolvedQuestionCount ||
    (currentStage === renderedStage && (question || signal === 'question')),
  )
  const hasActivity = Boolean(
    !observation.isOutdated && currentStage === renderedStage && (working || Array.isArray(signal)),
  )
  const visibleStages = journeyAgentStages.filter(
    group =>
      (currentStage === group.id && (stageStatus || hasQuestion || hasActivity)) ||
      activity.some(event => groupFor(event.stage) === group.id) ||
      (group.id === 'ANALYSIS' && Boolean(snapshot?.browsedPages)) ||
      Boolean(stageContent?.[group.id] || taskMessages?.[group.id]?.length) ||
      [...saved.values()].some(message => groupFor(message.stage) === group.id) ||
      (progressStage === group.id && Boolean(progress?.events.length)) ||
      (currentAttemptStage === group.id && Boolean(attempt?.running || attempt?.needsRecovery)) ||
      (renderedStage === group.id && stage !== 'ANALYSIS' && !isPartialHistory),
  )
  const discussionStage = visibleStages.findIndex(group => group.id === (currentStage ?? renderedStage))
  const nestedContent = visibleStages.some(group => group.id === renderedStage)

  return (
    <section aria-label="Journey timeline" className="min-w-0 space-y-3">
      {visibleStages.length > 0 && <h2 className="sr-only">Journey timeline</h2>}
      <ol aria-label="Agent stages">
        {visibleStages.map((group, index) => {
          const current = currentStage === group.id
          const label =
            unifiedDesign && group.id === 'SCENARIO_DESIGN'
              ? current && liveStage === 'SCENARIO_REVIEW'
                ? 'Scenario review'
                : 'Scenario design'
              : group.label
          const tasks = taskMessages?.[group.id]
          const steps = group.id === 'EXECUTION' ? liveSteps : undefined
          const items = [...saved.values()]
            .filter(message => groupFor(message.stage) === group.id)
            .sort((a, b) => a.ordinal - b.ordinal)
          const events = activity.filter(event => groupFor(event.stage) === group.id)
          const stageAttempt = attempt && currentAttemptStage === group.id ? attempt : null
          const stageProgress = progressStage === group.id ? progress : undefined
          const runningId = stageAttempt?.running
            ? stageAttempt.id
            : stageProgress?.active
              ? stageProgress.attemptId
              : undefined
          const needsAttention =
            current && (stageAttempt?.needsRecovery || (currentStage === renderedStage && designNeedsAttention))
          const statusText =
            current && currentStatus === 'PAUSED' ? 'Paused' : needsAttention ? 'Needs attention' : undefined
          const active = current && currentStatus === 'ACTIVE' && !needsAttention
          const workingNow = active && !observation.isOutdated && (hasActivity || runningId)
          const completed =
            currentStage &&
            (journeyAgentStages.findIndex(row => row.id === currentStage) > journeyAgentStages.indexOf(group) ||
              (current && currentStatus === 'CLOSED'))
          const state = completed
            ? 'complete'
            : active && hasQuestion && !Array.isArray(signal)
              ? 'question'
              : workingNow
                ? 'working'
                : current
                  ? 'current'
                  : 'idle'
          return (
            <Fragment key={group.id}>
              {discussion && index === discussionStage && (
                <li className="relative list-none pb-4 ps-5 sm:ps-7">
                  {index > 0 && <StageConnector />}
                  {discussion}
                </li>
              )}
              <li data-state={state} className={cn(styles.stage, 'relative min-w-0 pb-4 pl-5 last:pb-0 sm:px-7')}>
                {index < visibleStages.length - 1 && <StageConnector />}
                <span
                  aria-hidden="true"
                  className={cn(
                    styles.dot,
                    'absolute left-0 top-4 size-2 rounded-full bg-current text-muted-foreground',
                    current && 'text-info',
                    completed && 'text-success',
                    (state === 'question' || statusText === 'Needs attention') && 'text-warning',
                  )}
                />
                <details
                  open={current || (renderedStage === group.id && currentStage === undefined)}
                  className="rounded-lg border border-border/60 bg-card/35"
                >
                  <summary
                    aria-current={current ? 'step' : undefined}
                    className="app-focus cursor-pointer rounded-md px-3 py-2 text-sm font-medium"
                  >
                    {label}
                    {statusText && (
                      <span className="ml-2 inline-block text-xs font-normal text-muted-foreground"> {statusText}</span>
                    )}
                  </summary>
                  <section
                    id={current && !externalFocus ? 'current-work' : undefined}
                    aria-label={current && !externalFocus ? 'Current journey focus' : undefined}
                    className="min-w-0 space-y-2 border-t border-border/60 px-3 py-2.5"
                  >
                    {group.id === 'TRIAGE' && hasReport && !runningId && !items.length ? (
                      current ? (
                        stageStatus
                      ) : null
                    ) : (
                      <StageMessages
                        messages={unifiedDesign ? [...browserOpening(group.id), ...items] : items}
                        tasks={steps?.completed.length ? steps.completed : tasks}
                        events={events}
                        progress={stageProgress}
                        runningId={runningId}
                        browsedPages={group.id === 'ANALYSIS' ? snapshot?.browsedPages : undefined}
                        work={
                          steps?.current
                            ? ['run', steps.current]
                            : current && hasActivity && Array.isArray(signal)
                              ? signal
                              : undefined
                        }
                      >
                        {current ? stageStatus : null}
                      </StageMessages>
                    )}
                    {stageContent?.[group.id]}
                    {renderedStage === group.id ? (
                      <StageRunContext.Provider
                        value={
                          current && group.id === 'EXECUTION' && runningTestIds?.length
                            ? {
                                report: reportProgress,
                                shownRunId: steps?.current || steps?.completed.length ? liveRun?.id : undefined,
                              }
                            : null
                        }
                      >
                        <StageSignalContext.Provider value={setSignal}>{currentWork}</StageSignalContext.Provider>
                      </StageRunContext.Provider>
                    ) : null}
                  </section>
                </details>
              </li>
            </Fragment>
          )
        })}
        {discussion && discussionStage < 0 && <li className="list-none pb-4 ps-5 sm:ps-7">{discussion}</li>}
      </ol>
      {!currentStage && (stageStatus || currentWork) ? (
        <section
          id={externalFocus ? undefined : 'current-work'}
          aria-label={externalFocus ? undefined : 'Current journey focus'}
        >
          {stageStatus}
          {!nestedContent ? currentWork : null}
        </section>
      ) : !nestedContent ? (
        currentWork
      ) : null}
    </section>
  )
}
