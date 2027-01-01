import prisma from '@/config/db-config'
import type { Prisma } from '@prisma/client'
import { ServiceError } from '@/services/shared/errors'
import {
  withRunSummary,
  journeyRunBindingSelection,
  runAttemptSelection,
  nativeRunReceiptSelection,
} from './test-run-summary'

const summarySelection = {
  environment: true,
  runtimeCapsuleExecutionAttempt: runAttemptSelection,
  engineNativeQualification: nativeRunReceiptSelection,
  qualityJourneyExecutionBinding: journeyRunBindingSelection,
} as const

function toStatus(run: Prisma.TestRunGetPayload<{ include: typeof summarySelection }>) {
  const summary = withRunSummary(run)
  return {
    id: run.id,
    runId: run.runId,
    status: run.status,
    result: run.result,
    completedAt: run.completedAt,
    evidenceHealth: run.evidenceHealth,

    runSummary: summary.runSummary,
  }
}

export async function readTestRunStatus(id: string, targetProjectId: string) {
  if (typeof id !== 'string' || !id.trim() || typeof targetProjectId !== 'string' || !targetProjectId.trim())
    throw new ServiceError('Invalid test run selection', 'VALIDATION', 400)
  const run = await prisma.testRun.findFirst({
    where: { id, targetProjectId },
    include: {
      ...summarySelection,
      testCases: { select: { id: true, status: true, result: true, tracePath: true } },
      reports: { select: { id: true }, take: 1 },
    },
  })
  if (!run) throw new ServiceError('Test run not found', 'NOT_FOUND', 404)
  return { ...toStatus(run), testCases: run.testCases, reportAvailable: run.reports.length > 0 }
}

export async function readTestRunStatuses(ids: string[], targetProjectId: string) {
  if (
    !Array.isArray(ids) ||
    typeof targetProjectId !== 'string' ||
    !targetProjectId.trim() ||
    ids.length > 100 ||
    ids.some(id => typeof id !== 'string' || !id.trim())
  )
    throw new ServiceError('Invalid test run selection', 'VALIDATION', 400)
  if (!ids.length) return []
  const runs = await prisma.testRun.findMany({
    where: { id: { in: [...new Set(ids)] }, targetProjectId },
    include: summarySelection,
  })
  return runs.map(toStatus)
}
