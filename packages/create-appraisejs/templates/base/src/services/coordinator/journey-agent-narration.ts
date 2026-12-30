import type { PrismaClient } from '@prisma/client'
import { journeyOpening } from '@/lib/quality-journey/agent-narration'
import { appendJourneyAgentMessage } from '@/services/conversation/journey-conversation-thread-storage'

type Attempt = { journeyId: string; targetProjectId: string; attemptId: string }

// Narration describes work that is already recorded. It must never stop or change that work.
async function narrate(write: () => Promise<void>) {
  try {
    await write()
  } catch {
    console.error('Could not save a Journey agent message.')
  }
}

/** Call once the assignment is durably dispatched, so the opening is true whatever happens next. */
export function announceJourneyWork(scope: Attempt, client: PrismaClient) {
  return narrate(async () => {
    const attempt = await client.qualityJourneyWorkAttempt.findFirst({
      where: {
        id: scope.attemptId,
        workItem: { journeyId: scope.journeyId, targetProjectId: scope.targetProjectId },
      },
      select: { workItem: { select: { role: true } } },
    })
    if (!attempt) return
    const { role } = attempt.workItem
    const previous = await client.qualityJourneyWorkAttempt.findFirst({
      where: {
        id: { not: scope.attemptId },
        managedWorkerPoolDispatch: true,
        workItem: { journeyId: scope.journeyId, targetProjectId: scope.targetProjectId, role },
      },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      select: { status: true },
    })
    const opening = journeyOpening(role, !previous ? 'first' : previous.status === 'COMPLETED' ? 'revision' : 'again')
    if (opening) await appendJourneyAgentMessage(scope, opening, client)
  })
}

/** Call only after Appraise accepted the result that the outcome describes. */
export function announceJourneyOutcome(scope: Attempt, describe: () => string, client: PrismaClient) {
  return narrate(() => appendJourneyAgentMessage(scope, describe(), client))
}
