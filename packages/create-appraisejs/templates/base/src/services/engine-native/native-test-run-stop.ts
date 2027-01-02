import type { PrismaClient } from '@prisma/client'
import { processGroupHasLiveMembers } from '@/lib/process/owned-process-stop'

type CancelControl = { requestCancellation: () => Promise<void> }
const shared = globalThis as typeof globalThis & {
  appraiseNativeFixtureRunControls?: Map<string, CancelControl>
  appraiseNativeFixtureOwners?: Map<string, { testRunId: string | null; runId: string | null }>
}
const controls = (shared.appraiseNativeFixtureRunControls ??= new Map<string, CancelControl>())
const owners = (shared.appraiseNativeFixtureOwners ??= new Map<
  string,
  { testRunId: string | null; runId: string | null }
>())
export function beginNativeFixtureOwnership(receiptId: string, testRunId: string | null, runId: string | null) {
  if (owners.has(receiptId) || (testRunId && [...owners.values()].some(o => o.testRunId === testRunId)))
    throw Error('Native fixture already has a live execution owner.')
  owners.set(receiptId, { testRunId, runId })
}
export const endNativeFixtureOwnership = (receiptId: string) => owners.delete(receiptId)
export const hasNativeFixtureRunOwnership = (runId: string) =>
  [...owners.values()].some(o => o.runId === runId || o.testRunId === runId)

export function registerNativeFixtureRunControl(testRunId: string, control: CancelControl) {
  if (controls.has(testRunId)) throw Error('Native fixture execution is already owned.')
  controls.set(testRunId, control)
}
export const hasNativeFixtureRunControl = (testRunId: string) => controls.has(testRunId)
export function unregisterNativeFixtureRunControl(testRunId: string) {
  controls.delete(testRunId)
}
/** Cancellation is a request, not proof of stopping. Only exact supervised closure commits CANCELLED. */
export async function requestNativeFixtureRunCancellation(
  client: PrismaClient,
  testRunId: string,
  journeyExecutionCycleId?: string,
) {
  const requested = await client.$transaction(async tx => {
    const run = await tx.testRun.findFirst({
      where: { id: testRunId, intent: journeyExecutionCycleId ? 'QUALITY_JOURNEY' : 'INDEPENDENT' },
      include: { engineNativeQualification: true, qualityJourneyExecutionBinding: true },
    })
    const receipt = run?.engineNativeQualification
    if (
      !run ||
      !receipt ||
      (journeyExecutionCycleId &&
        (receipt.journeyExecutionCycleId !== journeyExecutionCycleId ||
          run.qualityJourneyExecutionBinding?.executionCycleId !== journeyExecutionCycleId)) ||
      receipt.status !== 'RUNNING' ||
      !['RUNNING', 'CANCELLING'].includes(run.status)
    )
      return false
    if (run.status === 'RUNNING') {
      const changed = await tx.testRun.updateMany({
        where: { id: run.id, status: 'RUNNING' },
        data: { status: 'CANCELLING' },
      })
      if (changed.count !== 1) return false
    }
    if (!receipt.cancellationRequestedAt)
      await tx.engineNativeQualificationReceipt.updateMany({
        where: { id: receipt.id, status: 'RUNNING', cancellationRequestedAt: null },
        data: { cancellationRequestedAt: new Date() },
      })
    return true
  })
  if (requested) await controls.get(testRunId)?.requestCancellation()
  return requested
}

/** Recovery never signals a restored PID. Empty group without a browser close acknowledgement is
 * infrastructure failure, not successful browser cleanup. No automatic retry/mutation. */
export async function recoverInterruptedNativeFixtureRun(client: PrismaClient, testRunId: string, startedBefore: Date) {
  if (controls.has(testRunId) || hasNativeFixtureRunOwnership(testRunId)) return false
  const row = await client.engineNativeQualificationReceipt.findUnique({
    where: { testRunId },
    include: { testRun: true },
  })
  if (
    !row ||
    row.status !== 'RUNNING' ||
    row.startedAt >= startedBefore ||
    !row.testRun ||
    row.testRun.intent !== 'INDEPENDENT' ||
    !['RUNNING', 'CANCELLING'].includes(row.testRun.status) ||
    row.ownedProcessGroupId === null
  )
    return false
  if (await processGroupHasLiveMembers(row.ownedProcessGroupId)) return false
  return client.$transaction(async tx => {
    const changed = await tx.engineNativeQualificationReceipt.updateMany({
      where: { id: row.id, status: 'RUNNING', ownedProcessGroupId: row.ownedProcessGroupId },
      data: {
        status: 'ERROR',
        completedAt: new Date(),
        errorMessage: 'Native run lost its owner; browser closure was not verified.',
      },
    })
    if (changed.count !== 1) return false
    await tx.testRun.updateMany({
      where: { id: testRunId, status: { in: ['RUNNING', 'CANCELLING'] } },
      data: {
        status: 'COMPLETED',
        result: 'BLOCKED',
        evidenceHealth: 'infrastructure_failure',
        completedAt: new Date(),
      },
    })
    await tx.testRunTestCase.updateMany({
      where: { testRunId, status: { in: ['RUNNING', 'PENDING'] } },
      data: { status: 'COMPLETED', result: 'UNTESTED' },
    })
    return true
  })
}
