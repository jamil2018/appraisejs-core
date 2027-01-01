import type { PrismaClient } from '@prisma/client'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { hashRuntimeCapsuleValue, hashRuntimeCapsuleBytes } from '@/lib/runtime-capsule/contracts'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { nativePolicyScope } from '@/lib/engine-native/result'
import { verifyNativeQualificationReceipt } from './qualification-history'
import { summarizeRunEvidence } from '@/services/test-run/run-evidence-summary-service'

/** Stable, privacy-bounded native evidence packet.
 * Raw native report bytes remain retained in SQLite and are independently hashed;
 * triage receives exact case and step status/provenance, never arbitrary runner payloads. */
export async function readNativeJourneyEvidence(client: PrismaClient, testRunId: string, executionCycleId: string) {
  const owner = await client.qualityJourneyExecutionTestRun.findUniqueOrThrow({
    where: { testRunId },
    include: { executionCycle: true, testRun: { include: { engineNativeQualification: true, testCases: true } } },
  })
  const cycle = owner.executionCycle,
    run = owner.testRun,
    receipt = run.engineNativeQualification
  if (
    cycle.id !== executionCycleId ||
    run.intent !== 'QUALITY_JOURNEY' ||
    run.runId !== owner.runId ||
    run.targetProjectId !== cycle.targetProjectId ||
    run.environmentSnapshotHash !== cycle.environmentSnapshotHash ||
    run.environmentSnapshotJson !== cycle.environmentSnapshotJson ||
    !['COMPLETED', 'CANCELLED'].includes(run.status)
  )
    throw Error('Native Journey evidence scope is not the terminal owning cycle.')
  const frozen = JSON.parse(cycle.preparedCapsulesJson)
  if (hashRuntimeCapsuleValue(frozen) !== cycle.preparedCapsulesHash)
    throw Error('Native Journey evidence frozen selection changed.')
  const selected = frozen.find((s: { preparedCapsuleId: string }) => s.preparedCapsuleId === owner.preparedCapsuleId)
  const retainedHash = selected?.retainedNativeSource?.artifactHash
  const engine = selected?.nativeTarget
  if (
    !retainedHash ||
    !['playwright', 'selenium'].includes(engine) ||
    run.testCases.length !== 1 ||
    run.testCases[0].testCaseId !== selected.testCaseId
  )
    throw Error('Native Journey evidence does not match selected retained artifact membership.')
  const artifact = await new EngineNativeArtifactRepository(client).readHistorical({
    projectId: cycle.targetProjectId,
    engine,
    artifactHash: retainedHash,
  })
  if (!receipt && (run.status !== 'CANCELLED' || owner.status !== 'CANCELLED'))
    throw Error('Native Journey run has no terminal receipt.')
  if (
    receipt &&
    (receipt.journeyExecutionCycleId !== cycle.id ||
      receipt.targetProjectId !== cycle.targetProjectId ||
      receipt.artifactHash !== retainedHash ||
      receipt.engine !== engine ||
      receipt.policyScope !== (selected.retainedNativeSource.policyScope ?? nativePolicyScope(engine)) ||
      (receipt.tlsTrustHash ?? null) !== (selected.retainedNativeSource.tlsTrustHash ?? null))
  )
    throw Error('Native Journey receipt belongs to a different execution.')
  let result: ReturnType<typeof verifyNativeQualificationReceipt> | null = null
  const artifacts: { kind: string; contentHash: string; size: number }[] = []
  const bytesByKind = new Map<string, Buffer>()
  const add = (kind: string, bytes: Buffer) => {
    bytesByKind.set(kind, bytes)
    artifacts.push({ kind, contentHash: hashRuntimeCapsuleBytes(bytes), size: bytes.length })
  }
  if (receipt?.status === 'COMPLETED') {
    result = verifyNativeQualificationReceipt(receipt, artifact)
    const summary = await summarizeRunEvidence(run.runId, client)
    if (summary.grade !== 'valid' && run.result !== 'BLOCKED')
      throw Error('Native Journey report graph cannot be verified.')
    add(
      'report',
      Buffer.from(
        canonicalContractJson({
          schemaVersion: 'appraise.native-result/v1',
          engine,
          result: {
            cases: result.cases.map(c => ({
              caseId: c.caseId,
              status: c.status,
              steps: c.steps.map(s => ({
                stepId: s.stepId,
                status: s.status,
                durationMs: s.durationMs ?? null,
                ...(s.status === 'failed'
                  ? { error: 'Native assertion failed.' }
                  : s.status === 'error'
                    ? { error: 'Native execution error.' }
                    : {}),
              })),
            })),
          },
          rawReportHash: receipt.reportHash,
          policyScope: receipt.policyScope,
        }),
      ),
    )
  } else if (run.result === 'PASSED' || run.result === 'FAILED') {
    throw Error('Native Journey evidence cannot prove a test verdict without a completed receipt.')
  }
  if (run.status === 'CANCELLED' && receipt?.ownedProcessGroupId != null) {
    const closure = JSON.parse(receipt.closureJson ?? 'null')
    if (
      !receipt.cancelledAt ||
      closure?.kind !== 'group_exit_observed' ||
      closure.groupId !== receipt.ownedProcessGroupId ||
      !['CLOSE_ACKNOWLEDGED', 'NEVER_LAUNCHED'].includes(closure.runtimeBrowserCleanup)
    )
      throw Error('Native cancellation closure is not proved.')
  }
  add(
    'log',
    Buffer.from(
      canonicalContractJson({
        engine,
        artifactHash: retainedHash,
        status: run.status,
        result: run.result,
        startedAt: run.startedAt.toISOString(),
        completedAt: run.completedAt?.toISOString() ?? null,
        cancelled: run.status === 'CANCELLED',
        receiptStatus: receipt?.status ?? 'NEVER_STARTED',
      }),
    ),
  )
  const missingArtifacts = result ? [] : ['report']
  if (run.result === 'PASSED' && (missingArtifacts.length || run.evidenceHealth !== 'valid'))
    throw Error('Passing native Journey run lacks verified evidence.')
  const evidence = {
    schemaVersion: 'appraise.quality-journey/v1',
    journeyId: cycle.journeyId,
    targetProjectId: cycle.targetProjectId,
    executionCycleId: cycle.id,
    cycleId: cycle.cycleId,
    preparedCapsuleId: owner.preparedCapsuleId,
    preparedCapsulesHash: cycle.preparedCapsulesHash,
    testRunId: run.id,
    runId: run.runId,
    runtimeCapsuleId: null,
    runtimeCapsuleHash: null,
    manifestHash: null,
    attemptId: receipt?.id ?? null,
    nativeEngine: engine,
    nativeArtifactHash: retainedHash,
    nativeReceiptHash: receipt?.receiptHash ?? null,
    nativeRawReportHash: receipt?.reportHash ?? null,
    nativeExecutableHash: artifact.artifact.executableHash,
    nativePolicyScope: receipt?.policyScope ?? null,
    ...(receipt?.tlsTrustHash ? { nativeTlsTrustHash: receipt.tlsTrustHash } : {}),
    environmentSnapshotHash: run.environmentSnapshotHash,
    status: run.status,
    result: run.result,
    evidenceHealth: run.evidenceHealth,
    artifacts,
    missingArtifacts,
  }
  const receiptHash = hashRuntimeCapsuleValue(evidence)
  return {
    bytesByKind,
    evidence,
    receipt: {
      id: 'qjeer_' + receiptHash.slice(7, 31),
      executionCycleId: cycle.id,
      testRunId: run.id,
      runtimeBytesHash: hashRuntimeCapsuleValue(artifacts),
      receiptHash,
      evidenceJson: canonicalContractJson(evidence),
    },
  }
}
