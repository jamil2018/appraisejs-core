import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { hashRuntimeCapsuleBytes, hashRuntimeCapsuleValue as hash } from '@/lib/runtime-capsule/contracts'

const identity = z.string().min(1)
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const evidenceSchema = z
  .object({
    schemaVersion: z.literal('appraise.quality-journey/v1'),
    targetProjectId: identity,
    journeyId: identity,
    cycleId: identity,
    executionCycleId: identity,
    preparedCapsuleId: identity,
    preparedCapsulesHash: digest,
    environmentSnapshotHash: digest,
    testRunId: identity,
    runId: identity,
    runtimeCapsuleId: identity,
    runtimeCapsuleHash: digest,
    manifestHash: digest,
    attemptId: identity,
    status: z.literal('COMPLETED'),
    result: z.enum(['PASSED', 'FAILED']),
    evidenceHealth: z.literal('valid'),
    missingArtifacts: z.array(z.string()),
    artifacts: z.array(
      z.object({ kind: identity, contentHash: digest, size: z.number().int().nonnegative() }).passthrough(),
    ),
  })
  .passthrough()

export const journeyReportSealInclude = {
  qualityJourneyExecutionBinding: { include: { executionCycle: true } },
  qualityJourneyExecutionEvidence: true,
  runtimeCapsule: true,
  runtimeCapsuleExecutionAttempt: true,
} as const

type ReportSealRun = Prisma.TestRunGetPayload<{ include: typeof journeyReportSealInclude }>

export function matches<T extends object>(actual: T, expected: Partial<T>) {
  return (Object.keys(expected) as Array<keyof T>).every(key => actual[key] === expected[key])
}

export function readReportSeal(run: ReportSealRun) {
  const binding = run.qualityJourneyExecutionBinding
  const receipt = run.qualityJourneyExecutionEvidence
  const attempt = run.runtimeCapsuleExecutionAttempt
  const capsule = run.runtimeCapsule
  if (!binding || !receipt || !attempt || !capsule) return null
  const cycle = binding.executionCycle
  const evidence = evidenceSchema.parse(JSON.parse(receipt.evidenceJson))
  const report = readReceiptReport(receipt, evidence, run, cycle.id)
  if (!report || !matches(attempt, { testRunId: run.id, capsuleId: capsule.id })) return null
  if (
    !matches(evidence, {
      journeyId: cycle.journeyId,
      cycleId: cycle.cycleId,
      targetProjectId: cycle.targetProjectId,
      executionCycleId: cycle.id,
      preparedCapsuleId: binding.preparedCapsuleId,
      preparedCapsulesHash: cycle.preparedCapsulesHash,
      environmentSnapshotHash: cycle.environmentSnapshotHash,
      testRunId: run.id,
      runId: run.runId,
      runtimeCapsuleId: capsule.id,
      runtimeCapsuleHash: capsule.capsuleHash,
      manifestHash: capsule.manifestHash,
      attemptId: attempt.id,
    })
  )
    return null
  return { capsule, cycle, report, receiptId: receipt.id, receiptHash: receipt.receiptHash, attemptId: attempt.id }
}

function readReceiptReport(
  receipt: NonNullable<ReportSealRun['qualityJourneyExecutionEvidence']>,
  evidence: z.infer<typeof evidenceSchema>,
  run: ReportSealRun,
  executionCycleId: string,
) {
  if (hash(evidence) !== receipt.receiptHash || hash(evidence.artifacts) !== receipt.runtimeBytesHash) return null
  if (!matches(receipt, { testRunId: run.id, executionCycleId })) return null
  if (!matches(run, { status: evidence.status, result: evidence.result, evidenceHealth: evidence.evidenceHealth }))
    return null
  const reports = evidence.artifacts.filter(artifact => artifact.kind === 'report')
  if (reports.length !== 1 || evidence.missingArtifacts.includes('report')) return null
  return reports[0]
}

export function verifyReportBytes(run: ReportSealRun, bytes: Buffer) {
  if (!run.qualityJourneyExecutionEvidence) return 'unsealed' as const
  try {
    const seal = readReportSeal(run)
    return seal && bytes.length === seal.report.size && hashRuntimeCapsuleBytes(bytes) === seal.report.contentHash
      ? ('verified' as const)
      : ('mismatch' as const)
  } catch {
    return 'mismatch' as const
  }
}

export type ReportByteVerification = ReturnType<typeof verifyReportBytes>

export const reportByteVerificationMessage: Record<ReportByteVerification, string> = {
  verified: 'The current report bytes match the sealed run evidence.',
  unsealed: 'The current report matches the saved run selection. No sealed byte digest was recorded.',
  mismatch: 'The current report does not match its sealed evidence. The recorded run result is retained.',
}
