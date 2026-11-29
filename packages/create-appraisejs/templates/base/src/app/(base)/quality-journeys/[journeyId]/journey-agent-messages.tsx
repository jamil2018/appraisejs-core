'use client'

import type { ManagedWorkerProgressKind } from '@/lib/quality-journey/managed-progress'
import { useJourneyStatusObservationContext } from './journey-status-observation'

const messages: Record<ManagedWorkerProgressKind, string> = {
  ASSIGNMENT_PREPARED: 'Appraise prepared the agent’s assignment.',
  INSPECTING: 'Appraise is inspecting the connected app.',
  DISPATCHING: 'Appraise is handing the assignment to the agent.',
  TURN_STARTED: 'The agent started working.',
  RESPONSE_STARTED: 'The agent is sending a response.',
  CHECKING_RESPONSE: 'Appraise is checking the agent’s response.',
  RESULT_RECORDED: 'Appraise saved the result.',
}

export function JourneyAgentMessages() {
  const { snapshot, isOutdated } = useJourneyStatusObservationContext()
  const progress = snapshot?.agentProgress
  if (!progress?.events.length) return null

  return (
    <li data-role="APPRAISE" className="min-w-0 space-y-1.5">
      <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        {progress.active && !isOutdated && (
          <span aria-hidden="true" className="size-1.5 rounded-full bg-info motion-safe:animate-pulse" />
        )}
        {progress.messages?.length ? 'Agent' : 'Agent progress'}
      </p>
      <div role="log" aria-label="Agent messages" aria-relevant="additions">
        {progress.messages?.map(message => (
          <p
            key={`${progress.attemptId}:${message}`}
            className="mb-2 whitespace-pre-wrap break-words text-sm leading-relaxed motion-safe:duration-200 motion-safe:animate-in motion-safe:fade-in"
          >
            {message}
          </p>
        ))}
      </div>
      <div role="log" aria-label="Agent progress" aria-relevant="additions">
        <ol className="space-y-1 text-xs leading-relaxed text-muted-foreground">
          {progress.events.map(event => (
            <li
              key={`${progress.attemptId}:${event}`}
              className="motion-safe:duration-200 motion-safe:animate-in motion-safe:fade-in"
            >
              {messages[event]}
            </li>
          ))}
        </ol>
      </div>
    </li>
  )
}
