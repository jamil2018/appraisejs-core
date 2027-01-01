import { isNativeJourneyPermissionScope } from '@/lib/engine-native/managed-policy-scope'
import prisma from '@/config/db-config'
import { isNativeCredentialLoginScope } from '@/lib/engine-native/credential-login-scope'
import { processManager } from '@/lib/test-run/process-manager'
import { readRunPermission } from '@/lib/test-run/run-progress'
import { readJourneyAutonomy } from '@/lib/quality-journey/autonomy'
import { appendJourneyNote } from '@/services/conversation/journey-conversation-thread-storage'
import { ServiceError } from '@/services/shared/errors'
import { answerNativeRunPermission } from '@/services/engine-native/native-run-permission-service'

export type RunPermissionAnswer = 'ALLOWED' | 'REFUSED'

// An answer belongs to the live process. Its lasting record is the runner's own output, saved with the run's log.
// Server actions and route handlers load separate copies of this module, so the store is global.
const shared = globalThis as { appraiseRunPermissionAnswers?: WeakMap<object, Map<string, RunPermissionAnswer>> }
const answers = (shared.appraiseRunPermissionAnswers ??= new WeakMap())

export function answeredRunPermission(runId: string, requestId: string) {
  const running = processManager.get(runId)
  return running && answers.get(running)?.get(requestId)
}

/** Give a person's answer to the exact request their running test is waiting on. The first answer stands. */
export async function answerRunPermission(input: {
  runId: string
  targetProjectId: string
  requestId: string
  answer: RunPermissionAnswer
}) {
  const run = await prisma.testRun.findFirst({
    where: { targetProjectId: input.targetProjectId, OR: [{ runId: input.runId }, { id: input.runId }] },
    select: { runId: true, status: true, engineNativeQualification: { select: { policyScope: true } } },
  })
  if (!run) throw new ServiceError('Test run not found.', 'NOT_FOUND', 404)
  if (run.engineNativeQualification) {
    if (
      run.status !== 'RUNNING' ||
      (!isNativeJourneyPermissionScope(run.engineNativeQualification.policyScope) &&
        !isNativeCredentialLoginScope(run.engineNativeQualification.policyScope))
    )
      throw new ServiceError('This native test is not waiting on a qualified request.', 'CONFLICT', 409)
    return answerNativeRunPermission(prisma, { ...input, runId: run.runId })
  }
  const running = processManager.get(run.runId)
  const given = answeredRunPermission(run.runId, input.requestId)
  if (given === input.answer) return
  if (given) throw new ServiceError('This request was already answered.', 'CONFLICT', 409)
  const waiting = running && readRunPermission(running.output.stdout)
  const { stdin } = running?.process ?? {}
  if (run.status !== 'RUNNING' || !running?.isRunning || !stdin?.writable || waiting?.requestId !== input.requestId)
    throw new ServiceError('This test is no longer waiting for an answer.', 'CONFLICT', 409)
  const recorded = answers.get(running) ?? new Map<string, RunPermissionAnswer>()
  answers.set(running, recorded.set(input.requestId, input.answer))
  stdin.write(`appraise.permission.v1 ${input.requestId} ${input.answer}\n`)
}

/**
 * Full autonomy: a person decided for this Journey that its tests may change data without asking. The setting is read
 * for each request, so turning it down applies to the next one. Every change sent this way is noted in the Journey.
 */
export async function allowUnderFullAutonomy(runId: string) {
  const binding = await prisma.qualityJourneyExecutionTestRun.findFirst({
    where: { runId },
    select: {
      executionCycle: { select: { journey: { select: { id: true, targetProjectId: true, autonomy: true } } } },
      testRun: { select: { engineNativeQualification: { select: { id: true } } } },
    },
  })
  // First native mutation qualification requires each explicit UI answer.
  if (binding?.testRun?.engineNativeQualification) return
  const journey = binding?.executionCycle.journey
  const request = readRunPermission(processManager.get(runId)?.output.stdout ?? [])
  if (!journey || !request || readJourneyAutonomy(journey.autonomy) !== 'FULL') return
  const { requestId, method, url, control } = request
  if (answeredRunPermission(runId, requestId)) return
  const { targetProjectId } = journey
  await answerRunPermission({ runId, targetProjectId, requestId, answer: 'ALLOWED' })
  await appendJourneyNote(
    { journeyId: journey.id, targetProjectId },
    {
      key: `${runId}:${requestId}`,
      content: `Sent without asking you: ${method} ${new URL(url).pathname}, after the test used “${control}”. Autonomy is set to “Full autonomy”.`,
    },
  )
}

/** Apply a person's new full autonomy setting to tests of this Journey that are already waiting. */
export async function allowWaitingRuns(scope: { journeyId: string; targetProjectId: string }) {
  const waiting = await prisma.qualityJourneyExecutionTestRun.findMany({
    where: { executionCycle: scope, testRun: { status: 'RUNNING' } },
    select: { runId: true },
  })
  for (const { runId } of waiting) await allowUnderFullAutonomy(runId)
}
