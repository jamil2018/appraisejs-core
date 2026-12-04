import { beforeEach, describe, expect, it, vi } from 'vitest'

import { hashRuntimeCapsuleValue } from '@/lib/runtime-capsule/contracts'
import { readHistoricalRunApproval, readReportJourneyAssertion } from './journey-assertion-lineage'

const { findReport, findRun, findPrepared, readBytes } = vi.hoisted(() => ({
  findRun: vi.fn(),
  findReport: vi.fn(),
  findPrepared: vi.fn(),
  readBytes: vi.fn(),
}))

vi.mock('@/config/db-config', () => ({
  default: {
    report: { findFirst: findReport },
    testRun: { findFirst: findRun },
    qualityJourneyPreparedRuntimeCapsule: { findFirst: findPrepared },
  },
}))
vi.mock('@/services/test-run/test-run-artifact-access-service', () => ({
  TestRunArtifactAccessService: class {
    readBytes = readBytes
  },
}))

const scope = { targetProjectId: 'project-a', reportId: 'report-r1', reportStepId: 'failing-step-r1' }
const checksum = (value: string) => hashRuntimeCapsuleValue(value)

function retainedRun() {
  const cycle = {
    id: 'execution-r1',
    cycleId: 'cycle-r1',
    journeyId: 'journey-a',
    targetProjectId: scope.targetProjectId,
    preparedCapsulesHash: checksum('prepared-selection'),
    environmentSnapshotHash: checksum('environment'),
  }
  const capsule = {
    id: 'runtime-capsule-r1',
    capsuleHash: checksum('runtime-capsule'),
    manifestHash: checksum('runtime-manifest'),
  }
  return {
    id: 'test-run-r1',
    runId: 'run-r1',
    status: 'COMPLETED',
    result: 'FAILED',
    evidenceHealth: 'valid',
    runtimeCapsule: capsule,
    runtimeCapsuleExecutionAttempt: { id: 'attempt-r1', testRunId: 'test-run-r1', capsuleId: capsule.id },
    qualityJourneyExecutionBinding: { preparedCapsuleId: 'prepared-r1', executionCycle: cycle },
  }
}

function receiptFor(run: ReturnType<typeof retainedRun>, attemptId: string) {
  const binding = run.qualityJourneyExecutionBinding
  const cycle = binding.executionCycle
  const evidence = {
    schemaVersion: 'appraise.quality-journey/v1',
    journeyId: cycle.journeyId,
    cycleId: cycle.cycleId,
    targetProjectId: cycle.targetProjectId,
    executionCycleId: cycle.id,
    preparedCapsuleId: binding.preparedCapsuleId,
    preparedCapsulesHash: cycle.preparedCapsulesHash,
    environmentSnapshotHash: cycle.environmentSnapshotHash,
    testRunId: run.id,
    runId: run.runId,
    runtimeCapsuleId: run.runtimeCapsule.id,
    runtimeCapsuleHash: run.runtimeCapsule.capsuleHash,
    manifestHash: run.runtimeCapsule.manifestHash,
    attemptId,
    status: run.status,
    result: run.result,
    evidenceHealth: run.evidenceHealth,
    missingArtifacts: [],
    artifacts: [{ kind: 'report', contentHash: checksum('report'), size: 100 }],
  }
  return {
    id: 'evidence-r1',
    testRunId: run.id,
    executionCycleId: cycle.id,
    runtimeBytesHash: hashRuntimeCapsuleValue(evidence.artifacts),
    receiptHash: hashRuntimeCapsuleValue(evidence),
    evidenceJson: JSON.stringify(evidence),
  }
}

beforeEach(() => vi.resetAllMocks())

describe('historical report assertion evidence', () => {
  it('requires the report, step and run to belong to the requested project', async () => {
    findReport.mockResolvedValue(null)
    expect(await readReportJourneyAssertion(scope)).toBeNull()
    expect(findReport).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: scope.reportId,
          targetProjectId: scope.targetProjectId,
          testRun: { targetProjectId: scope.targetProjectId },
        },
        include: expect.objectContaining({
          testCases: expect.objectContaining({
            where: { reportScenario: { steps: { some: { id: scope.reportStepId } } } },
          }),
        }),
      }),
    )
    expect(readBytes).not.toHaveBeenCalled()
  })

  it('leaves approval unverified when the exact run has no sealed receipt', async () => {
    findReport.mockResolvedValue({ testRun: { ...retainedRun(), qualityJourneyExecutionEvidence: null } })
    expect(await readReportJourneyAssertion(scope)).toBeNull()
    expect(findPrepared).not.toHaveBeenCalled()
    expect(readBytes).not.toHaveBeenCalled()
  })

  it('refuses a validly hashed receipt for a different attempt of the same run', async () => {
    const run = retainedRun()
    const receipt = receiptFor(run, 'attempt-r2')
    findReport.mockResolvedValue({ testRun: { ...run, qualityJourneyExecutionEvidence: receipt } })
    expect(await readReportJourneyAssertion(scope)).toBeNull()
    expect(readBytes).not.toHaveBeenCalled()
    expect(findPrepared).not.toHaveBeenCalled()
  })

  it('refuses retained receipt bytes that no longer match the saved seal', async () => {
    const run = retainedRun()
    const receipt = receiptFor(run, 'attempt-r1')
    const evidenceJson = receipt.evidenceJson.replace('journey-a', 'journey-b')
    findReport.mockResolvedValue({ testRun: { ...run, qualityJourneyExecutionEvidence: { ...receipt, evidenceJson } } })
    expect(await readReportJourneyAssertion(scope)).toBeNull()
    expect(readBytes).not.toHaveBeenCalled()
  })
})

describe('historical approved rerun scope', () => {
  it.each(['missing', 'other-attempt', 'damaged'])('keeps rerun unavailable for a %s receipt', async source => {
    const run = retainedRun()
    const receipt = receiptFor(run, source === 'other-attempt' ? 'attempt-r2' : 'attempt-r1')
    findRun.mockResolvedValue({
      ...run,
      qualityJourneyExecutionEvidence:
        source === 'missing'
          ? null
          : { ...receipt, ...(source === 'damaged' ? { receiptHash: checksum('damaged') } : {}) },
    })
    await expect(
      readHistoricalRunApproval({ targetProjectId: scope.targetProjectId, testRunId: run.id }),
    ).resolves.toBeNull()
    expect(findRun).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: run.id, targetProjectId: scope.targetProjectId, intent: 'QUALITY_JOURNEY' },
      }),
    )
    expect(findPrepared).not.toHaveBeenCalled()
    expect(readBytes).not.toHaveBeenCalled()
  })
})
