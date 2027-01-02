import { TestRunIntent, TestRunResult, TestRunStatus, type PrismaClient } from '@prisma/client'

import prisma from '@/config/db-config'
import { processGroupHasLiveMembers } from '@/lib/process/owned-process-stop'
import { processManager } from '@/lib/test-run/process-manager'

export const interruptedRunFailure =
  'The app stopped while this run was in progress, so the run was marked interrupted. Start it again to retry.'

/** When this server process started. Rows last touched before it cannot belong to a launch in flight here. */
const processStartedAt = new Date(Date.now() - Math.round(process.uptime() * 1000))

type OrphanCandidate = {
  id: string
  testRunId: string
  state: string
  ownedProcessGroupId: number | null
  updatedAt: Date
  version: number
  testRun: { runId: string; status: TestRunStatus; intent: TestRunIntent }
}

/**
 * An attempt is orphaned only when this app holds no supervisor for it and nothing it launched is still alive.
 * With a recorded process group that is proven by the group being empty. Without one (rows written before the
 * group was recorded, or Windows), the row must predate this server process, so no launch here can own it.
 */
async function isOrphaned(candidate: OrphanCandidate): Promise<boolean> {
  // Journey runs keep their own OWNERSHIP_LOST handling, which refuses duplicate launches.
  if (candidate.testRun.intent !== TestRunIntent.INDEPENDENT) return false
  if (processManager.get(candidate.testRun.runId)) return false
  if (candidate.ownedProcessGroupId !== null) return !(await processGroupHasLiveMembers(candidate.ownedProcessGroupId))
  return candidate.updatedAt < processStartedAt
}

const candidateSelect = {
  id: true,
  testRunId: true,
  state: true,
  ownedProcessGroupId: true,
  updatedAt: true,
  version: true,
  testRun: { select: { runId: true, status: true, intent: true } },
} as const

async function interrupt(client: PrismaClient, candidate: OrphanCandidate): Promise<boolean> {
  const completedAt = new Date()
  const recovered = await client.$transaction(async tx => {
    const attempt = await tx.runtimeCapsuleExecutionAttempt.updateMany({
      where: { id: candidate.id, state: { in: ['STARTING', 'RUNNING'] }, version: candidate.version },
      data: { state: 'INTERRUPTED', completedAt, failure: interruptedRunFailure, version: { increment: 1 } },
    })
    if (attempt.count !== 1) return false
    const cancelling = await tx.testRun.updateMany({
      where: { id: candidate.testRunId, status: TestRunStatus.CANCELLING },
      data: { status: TestRunStatus.CANCELLED, result: TestRunResult.CANCELLED, completedAt },
    })
    if (cancelling.count === 0)
      await tx.testRun.updateMany({
        where: { id: candidate.testRunId, status: { in: [TestRunStatus.QUEUED, TestRunStatus.RUNNING] } },
        data: {
          status: TestRunStatus.COMPLETED,
          result: TestRunResult.FAILED,
          evidenceHealth: 'infrastructure_failure',
          completedAt,
        },
      })
    await tx.testRunTestCase.updateMany({
      where: { testRunId: candidate.testRunId, status: { in: ['PENDING', 'RUNNING'] } },
      data: { status: 'CANCELLED' },
    })
    return true
  })
  return recovered
}

/** Recovers one run whose execution attempt lost its owner. Returns true when the run is now terminal. */
export async function recoverOrphanedCapsuleAttempt(client: PrismaClient, testRunId: string): Promise<boolean> {
  const candidate = await client.runtimeCapsuleExecutionAttempt.findUnique({
    where: { testRunId },
    select: candidateSelect,
  })
  if (!candidate || !['STARTING', 'RUNNING'].includes(candidate.state)) return false
  if (!(await isOrphaned(candidate))) return false
  return interrupt(client, candidate)
}

/** Startup sweep: runs left mid-flight by a crash or restart become terminal and can be started again. */
export async function recoverOrphanedCapsuleRuns(client: PrismaClient = prisma): Promise<number> {
  const candidates = await client.runtimeCapsuleExecutionAttempt.findMany({
    where: { state: { in: ['STARTING', 'RUNNING'] }, testRun: { intent: TestRunIntent.INDEPENDENT } },
    select: candidateSelect,
  })
  let recovered = 0
  for (const candidate of candidates) {
    try {
      if ((await isOrphaned(candidate)) && (await interrupt(client, candidate))) recovered += 1
    } catch (error) {
      console.error(`[OrphanedRunRecovery] Could not recover test run ${candidate.testRunId}:`, error)
    }
  }
  if (recovered) console.log(`[OrphanedRunRecovery] Marked ${recovered} interrupted test run(s) as stopped.`)
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1') {
    const { recoverInterruptedNativeFixtureRun } = await import('@/services/engine-native/native-test-run-stop')
    const native = await client.engineNativeQualificationReceipt.findMany({
      where: {
        testRunId: { not: null },
        status: 'RUNNING',
        startedAt: { lt: processStartedAt },
        ownedProcessGroupId: { not: null },
      },
      select: { testRunId: true },
    })
    for (const candidate of native) {
      if (
        candidate.testRunId &&
        (await recoverInterruptedNativeFixtureRun(client, candidate.testRunId, processStartedAt))
      )
        recovered++
    }
  }
  return recovered
}
