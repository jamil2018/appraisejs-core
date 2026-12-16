import {
  agentStageForLifecycle,
  agentStageForRole,
  type JourneyAgentStage,
  type JourneyStageActivity,
} from '@/lib/quality-journey/agent-stages'

type Event = {
  id: string
  eventType: string
  commandId: string | null
  predecessorStateHash: string
  successorStateHash: string
  payloadJson: string
  createdAt: Date
}

type Attempt = {
  id: string
  workItemId: string
  managedWorkerPoolDispatch: boolean
  status: string
  dispatchStartedAt?: Date | null
  startedAt: Date
  completedAt: Date | null
}

function successorStage(event: Event): string | undefined {
  if (!event.commandId || !event.eventType.startsWith('COMMAND_')) return
  try {
    const payload = JSON.parse(event.payloadJson)
    if (payload?.successorStateHash === event.successorStateHash && typeof payload.successorStage === 'string')
      return payload.successorStage
  } catch {
    // An unreadable payload cannot establish a stage.
  }
}

/** Event rows are supplied in durable sequence order from the scoped Journey. */
export function projectJourneyStageActivity(
  events: Event[],
  attempts: Attempt[],
  workItems: Array<{ id: string; role: string }>,
): JourneyStageActivity[] {
  const activities: JourneyStageActivity[] = []
  const stateStages = new Map<string, JourneyAgentStage | undefined>()
  for (const event of events) {
    const stageAfter = successorStage(event)
    if (stageAfter) {
      const stage = agentStageForLifecycle(stageAfter)
      const previous = stateStages.get(event.predecessorStateHash)
      stateStages.set(event.successorStateHash, stage)
      if (stage && stage !== previous)
        activities.push({ id: event.id, stage, kind: 'entered', at: event.createdAt.getTime() })
      continue
    }
    if (event.eventType === 'WORK_COMPLETED' && stateStages.has(event.predecessorStateHash)) {
      // Work completion updates work IDs and the state hash without changing the lifecycle stage.
      stateStages.set(event.successorStateHash, stateStages.get(event.predecessorStateHash))
    }
    if (event.predecessorStateHash !== event.successorStateHash) continue
    const stage = stateStages.get(event.successorStateHash)
    if (stage && (event.eventType === 'OPERATIONAL_PAUSE' || event.eventType === 'OPERATIONAL_RESUME')) {
      const kind = event.eventType === 'OPERATIONAL_PAUSE' ? 'paused' : 'resumed'
      activities.push({ id: event.id, stage, kind, at: event.createdAt.getTime() })
    }
  }

  const roles = new Map(workItems.map(item => [item.id, item.role]))
  for (const attempt of attempts) {
    if (!attempt.managedWorkerPoolDispatch) continue
    const role = roles.get(attempt.workItemId)
    const stage = agentStageForRole(role ?? '')
    if (!stage) continue
    if (attempt.dispatchStartedAt)
      activities.push({ id: attempt.id + ':started', stage, kind: 'started', at: attempt.dispatchStartedAt.getTime() })
    if (attempt.status === 'COMPLETED' && attempt.completedAt)
      activities.push({ id: attempt.id, stage, role, kind: 'completed', at: attempt.completedAt.getTime() })
    if (attempt.status === 'FAILED')
      activities.push({
        id: attempt.id,
        stage,
        kind: 'failed',
        at: (attempt.completedAt ?? attempt.startedAt).getTime(),
      })
  }
  return activities.sort((a, b) => a.at - b.at)
}
