'use client'

import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

import {
  agentStageForLifecycle,
  agentStageForRole,
  journeyAgentStages,
  type JourneyAgentStage,
  type JourneyAgentMessage,
  type JourneyStageActivity,
} from '@/lib/quality-journey/agent-stages'

import { journeyAgentProgressText } from './journey-agent-messages'
import { useJourneyStatusObservationContext } from './journey-status-observation'

const activityText: Record<JourneyStageActivity['kind'], string> = {
  entered: 'Stage entered.',
  started: 'The agent started working.',
  paused: 'Journey paused.',
  resumed: 'Journey resumed.',
  failed: 'An agent attempt failed.',
}

function StageMessages({ messages }: { messages: JourneyAgentMessage[] }) {
  return (
    <ol aria-label="Saved agent messages" className="space-y-2">
      {messages.map(message => (
        <li key={message.id} className="min-w-0 whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]">
          {message.content}
        </li>
      ))}
    </ol>
  )
}

export function JourneyStageTimeline({
  activity,
  currentWork,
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
  unifiedDesign?: boolean
  followLive: boolean
  isPartialHistory: boolean
  lastSavedOrdinal: number
  messages: JourneyAgentMessage[]
  stage: string
  status: string
}) {
  const observation = useJourneyStatusObservationContext()
  const snapshot = followLive ? observation.snapshot : null
  // Keep assignment identities intact while presenting one design session.
  const groupFor = (id?: JourneyAgentStage) => (unifiedDesign && id === 'DISCOVERY' ? 'SCENARIO_DESIGN' : id)
  const liveStage = snapshot?.lifecycle.stage ?? stage
  const currentStage = followLive ? groupFor(agentStageForLifecycle(liveStage)) : undefined
  const currentStatus = snapshot?.lifecycle.status ?? status
  const saved = new Map(messages.map(message => [message.id, message]))
  for (const message of snapshot?.agentMessages ?? []) {
    if (message.stage && message.ordinal > lastSavedOrdinal && !saved.has(message.id)) saved.set(message.id, message)
  }
  const progress = snapshot?.agentProgress
  const attempt = snapshot?.activity

  const renderedStage = groupFor(agentStageForLifecycle(stage))
  const currentAttemptStage = attempt ? groupFor(agentStageForRole(attempt.role)) : undefined
  const visibleStages = journeyAgentStages.filter(
    group =>
      activity.some(event => groupFor(event.stage) === group.id) ||
      [...saved.values()].some(message => groupFor(message.stage) === group.id) ||
      (groupFor(progress?.stage) === group.id && Boolean(progress?.events.length)) ||
      (currentAttemptStage === group.id && Boolean(attempt?.running || attempt?.needsRecovery)) ||
      (renderedStage === group.id && stage !== 'ANALYSIS' && !isPartialHistory),
  )
  const nestedContent = visibleStages.some(group => group.id === renderedStage)

  return (
    <section aria-label="Journey timeline" className="min-w-0 space-y-3">
      {!isPartialHistory && (
        <p className="text-sm text-muted-foreground">Your brief is saved. Review the proposed checks as they appear.</p>
      )}
      {visibleStages.length > 0 && <h2 className="sr-only">Journey timeline</h2>}
      <ol aria-label="Agent stages" className="space-y-4">
        {visibleStages.map((group, index) => {
          const current = currentStage === group.id
          const label =
            unifiedDesign && group.id === 'SCENARIO_DESIGN'
              ? current && liveStage === 'SCENARIO_REVIEW'
                ? 'Scenario review'
                : 'Scenario design'
              : group.label
          const items = [...saved.values()]
            .filter(message => groupFor(message.stage) === group.id)
            .sort((a, b) => a.ordinal - b.ordinal)
          const events = activity.filter(event => groupFor(event.stage) === group.id)
          const stageAttempt = attempt && currentAttemptStage === group.id ? attempt : null
          const latestProgress = groupFor(progress?.stage) === group.id ? progress?.events.at(-1) : undefined
          const showProgress = progress?.active || latestProgress === 'RESULT_RECORDED'
          const statusText =
            current && currentStatus === 'PAUSED'
              ? 'Paused'
              : current && stageAttempt?.needsRecovery
                ? 'Needs attention'
                : current && stageAttempt?.running && !observation.isOutdated
                  ? 'Working…'
                  : current
                    ? currentStatus === 'CLOSED'
                      ? 'Complete'
                      : 'Current stage'
                    : undefined

          return (
            <li key={group.id} className="relative min-w-0 pl-5 sm:pl-7">
              {index < visibleStages.length - 1 && (
                <span aria-hidden="true" className="absolute inset-y-4 left-[3px] w-px translate-y-3 bg-border" />
              )}
              <span
                aria-hidden="true"
                className={cn(
                  'absolute left-0 top-4 size-2 rounded-full bg-muted-foreground',
                  current && 'bg-info',
                  statusText === 'Needs attention' && 'bg-warning',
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
                  {label}{' '}
                  <span className="ml-2 inline-block text-xs font-normal text-muted-foreground">
                    {statusText ??
                      (items.length
                        ? `${items.length} ${isPartialHistory ? 'on this page' : 'saved'}`
                        : isPartialHistory
                          ? 'None on this page'
                          : events.length
                            ? activityText[events.at(-1)!.kind]
                            : 'Waiting for activity')}
                  </span>
                </summary>
                <div className="min-w-0 space-y-2 border-t border-border/60 px-3 py-2.5">
                  {current &&
                    currentStatus === 'ACTIVE' &&
                    showProgress &&
                    latestProgress &&
                    !observation.isOutdated && (
                      <p role="status" className="text-xs text-muted-foreground">
                        {journeyAgentProgressText[latestProgress]}
                      </p>
                    )}
                  {items.length ? (
                    <>
                      {items.length > 2 && (
                        <details className="space-y-2">
                          <summary className="app-focus cursor-pointer rounded-sm text-xs text-muted-foreground">
                            Earlier stage messages ({items.length - 2})
                          </summary>
                          <StageMessages messages={items.slice(0, -2)} />
                        </details>
                      )}
                      <StageMessages messages={items.slice(-2)} />
                    </>
                  ) : null}
                  {events.length > 0 && (
                    <details className="space-y-1">
                      <summary className="app-focus cursor-pointer rounded-sm text-xs text-muted-foreground">
                        Stage activity
                      </summary>
                      <ol aria-label="Recorded stage activity" className="space-y-1 text-xs text-muted-foreground">
                        {events.map(event => (
                          <li key={event.id}>{activityText[event.kind]}</li>
                        ))}
                      </ol>
                    </details>
                  )}
                  {renderedStage === group.id ? currentWork : null}
                </div>
              </details>
            </li>
          )
        })}
      </ol>
      {!nestedContent ? currentWork : null}
    </section>
  )
}
