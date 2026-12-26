import prisma from '@/config/db-config'
import { processManager } from '@/lib/test-run/process-manager'
import { readRunPermission } from '@/lib/test-run/run-progress'
import { ServiceError } from '@/services/shared/errors'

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
    select: { runId: true, status: true },
  })
  if (!run) throw new ServiceError('Test run not found.', 'NOT_FOUND', 404)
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
