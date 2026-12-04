import { hashRuntimeCapsuleBytes, hashRuntimeCapsuleValue } from '@/lib/runtime-capsule/contracts'
import { describe, expect, it } from 'vitest'
import { verifyReportBytes } from './journey-report-seal'

const bytes = Buffer.from('[{"name":"Original expected result"}]')
const digest = (char: string) => 'sha256:' + char.repeat(64)
const evidence = {
  schemaVersion: 'appraise.quality-journey/v1',
  targetProjectId: 'project',
  journeyId: 'journey',
  cycleId: 'cycle-ordinal',
  executionCycleId: 'cycle',
  preparedCapsuleId: 'prepared',
  preparedCapsulesHash: digest('1'),
  environmentSnapshotHash: digest('2'),
  testRunId: 'run-db',
  runId: 'run-public',
  runtimeCapsuleId: 'capsule',
  runtimeCapsuleHash: digest('3'),
  manifestHash: digest('4'),
  attemptId: 'attempt',
  status: 'COMPLETED',
  result: 'FAILED',
  evidenceHealth: 'valid',
  missingArtifacts: [],
  artifacts: [{ kind: 'report', contentHash: hashRuntimeCapsuleBytes(bytes), size: bytes.length }],
}
const bound = {
  id: 'run-db',
  runId: 'run-public',
  targetProjectId: 'project',
  status: 'COMPLETED',
  result: 'FAILED',
  evidenceHealth: 'valid',
  runtimeCapsule: { id: 'capsule', capsuleHash: digest('3'), manifestHash: digest('4') },
  runtimeCapsuleExecutionAttempt: { id: 'attempt', testRunId: 'run-db', capsuleId: 'capsule' },
  qualityJourneyExecutionBinding: {
    preparedCapsuleId: 'prepared',
    executionCycle: {
      id: 'cycle',
      cycleId: 'cycle-ordinal',
      targetProjectId: 'project',
      journeyId: 'journey',
      preparedCapsulesHash: digest('1'),
      environmentSnapshotHash: digest('2'),
    },
  },
  qualityJourneyExecutionEvidence: {
    testRunId: 'run-db',
    executionCycleId: 'cycle',
    evidenceJson: JSON.stringify(evidence),
    receiptHash: hashRuntimeCapsuleValue(evidence),
    runtimeBytesHash: hashRuntimeCapsuleValue(evidence.artifacts),
  },
} as unknown as Parameters<typeof verifyReportBytes>[0]

describe('current report bytes against exact retained evidence', () => {
  it('accepts the original report and refuses same-length parseable replacement bytes', () => {
    const replacement = Buffer.from(bytes.toString().replace('Original', 'Replaced'))
    expect(replacement).toHaveLength(bytes.length)
    expect(verifyReportBytes(bound, bytes)).toBe('verified')
    expect(verifyReportBytes(bound, replacement)).toBe('mismatch')
    expect(bound.result).toBe('FAILED')
  })
  it('does not promote an unsealed historical report', () => {
    expect(verifyReportBytes({ ...bound, qualityJourneyExecutionEvidence: null }, bytes)).toBe('unsealed')
  })
  it('refuses even unchanged bytes if the seal is for another run or attempt', () => {
    expect(verifyReportBytes({ ...bound, runId: 'different' }, bytes)).toBe('mismatch')
    expect(
      verifyReportBytes(
        {
          ...bound,
          runtimeCapsuleExecutionAttempt: { ...bound.runtimeCapsuleExecutionAttempt!, id: 'different' },
        },
        bytes,
      ),
    ).toBe('mismatch')
    expect(
      verifyReportBytes(
        {
          ...bound,
          qualityJourneyExecutionEvidence: { ...bound.qualityJourneyExecutionEvidence!, evidenceJson: '{' },
        },
        bytes,
      ),
    ).toBe('mismatch')
  })
})
