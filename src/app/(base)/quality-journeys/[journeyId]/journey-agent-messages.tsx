'use client'

import type { ManagedWorkerProgressKind } from '@/lib/quality-journey/managed-progress'
import { useJourneyStatusObservationContext } from './journey-status-observation'

export const journeyAgentProgressText: Record<ManagedWorkerProgressKind, string> = {
  ASSIGNMENT_PREPARED: 'Appraise prepared the agent’s assignment.',
  INSPECTING: 'Appraise is inspecting the connected app.',
  DISPATCHING: 'Appraise is handing the assignment to the agent.',
  VERIFYING_ACCOUNT: 'Appraise is checking the selected account.',
  RUNTIME_STARTING: 'Appraise is starting the agent.',
  RUNTIME_REUSED: 'Appraise is reusing the verified provider setup.',
  SENDING_REQUEST: 'Appraise is sending the assignment.',
  REQUEST_SENT: 'Appraise sent the assignment and is waiting for a response.',
  TURN_STARTED: 'The agent started working.',
  RESPONSE_STARTED: 'The agent is sending a response.',
  CHECKING_RESPONSE: 'Appraise is checking the agent’s response.',
  RESULT_RECORDED: 'Appraise saved the result.',
}

const roleStage: Record<string, string> = {
  REQUIREMENT_ANALYZER: 'Requirements',
  SCOUT: 'Inspection',
  RESOURCE_EXPLORER: 'Inspection',
  TEST_SCENARIO_DESIGNER: 'Scenarios',
  AUTOMATOR: 'Preparation',
  TRIAGER: 'Results',
}

export function JourneyAgentMessages({
  lastSavedOrdinal = 0,
  unifiedDesign,
}: {
  lastSavedOrdinal?: number
  unifiedDesign?: boolean
}) {
  const { snapshot, isOutdated } = useJourneyStatusObservationContext()
  const progress = snapshot?.agentProgress?.stage ? undefined : snapshot?.agentProgress
  const live = snapshot?.agentMessages?.filter(message => !message.stage && message.ordinal > lastSavedOrdinal)
  const commentary = live ?? progress?.messages?.map(text => ({ id: `${progress.attemptId}:${text}`, content: text }))
  if (!progress?.events.length && !commentary?.length) return null
  const currentActivity = snapshot?.activity
  const stage = currentActivity && progress?.attemptId === currentActivity.id ? roleStage[currentActivity.role] : null

  return (
    <li data-role="APPRAISE" className="min-w-0 space-y-1.5 border-l border-border pl-3">
      <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        {progress?.active && !isOutdated && (
          <span aria-hidden="true" className="size-1.5 rounded-full bg-info motion-safe:animate-pulse" />
        )}
        {unifiedDesign && (stage === 'Inspection' || stage === 'Scenarios')
          ? 'Scenario design'
          : (stage ?? (commentary?.length ? 'Agent messages' : 'Agent progress'))}
      </p>
      <div role="log" aria-label="Agent messages" aria-relevant="additions">
        {commentary?.map(message => (
          <p
            key={message.id}
            className="mb-2 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-muted-foreground motion-safe:duration-200 motion-safe:animate-in motion-safe:fade-in"
          >
            {message.content}
          </p>
        ))}
      </div>
      <div role="log" aria-label="Agent progress" aria-relevant="additions">
        <ol className="space-y-1 text-xs leading-relaxed text-muted-foreground">
          {progress?.events.map(event => (
            <li
              key={`${progress.attemptId}:${event}`}
              className="motion-safe:duration-200 motion-safe:animate-in motion-safe:fade-in"
            >
              {journeyAgentProgressText[event]}
            </li>
          ))}
        </ol>
      </div>
    </li>
  )
}
