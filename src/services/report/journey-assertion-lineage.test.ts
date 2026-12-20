import { beforeEach, describe, expect, it, vi } from 'vitest'

import * as contracts from '@/lib/runtime-capsule/contracts'
import * as matching from '@/lib/test-run/matching'
import { groupedRunId } from '@/lib/quality-journey/execution-groups'
import { hashRuntimeCapsuleBytes, hashRuntimeCapsuleValue } from '@/lib/runtime-capsule/contracts'
import {
  readHistoricalRunApproval,
  readReportJourneyAssertion,
  verifiedPinnedOperationGroups,
} from './journey-assertion-lineage'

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

describe('passing release design groups', () => {
  const approved = [{ stepId: 'open' }, { stepId: 'check' }]
  const groups = [
    ['navigate', 'reload'],
    ['wait', 'visible', 'text'],
  ]
  const steps = [
    ...groups[0].map(id => ({ stepId: 'open', operation: { id, version: '1' } })),
    ...groups[1].map(id => ({ stepId: 'check', operation: { id, version: '1' } })),
  ]
  const frozen = steps.map(step => step.stepId)

  it('accepts exact consecutive operations for each approved step', () => {
    expect(verifiedPinnedOperationGroups(approved, groups, steps, frozen)).toBe(true)
  })

  it('refuses missing, reordered, substituted or cross-boundary operations', () => {
    expect(verifiedPinnedOperationGroups(approved, [], steps, frozen)).toBe(false)
    expect(verifiedPinnedOperationGroups([{ stepId: 'open' }, { stepId: 'open' }], groups, steps, frozen)).toBe(false)
    expect(
      verifiedPinnedOperationGroups(approved, [['navigate'], ['text']], [steps[0], steps[4]], ['open', 'check']),
    ).toBe(false)
    expect(verifiedPinnedOperationGroups(approved, groups, steps.slice(0, -1), frozen.slice(0, -1))).toBe(false)
    expect(verifiedPinnedOperationGroups(approved, groups, [steps[1], steps[0], ...steps.slice(2)], frozen)).toBe(false)
    expect(
      verifiedPinnedOperationGroups(approved, groups, [{ ...steps[0], stepId: 'check' }, ...steps.slice(1)], frozen),
    ).toBe(false)
    expect(verifiedPinnedOperationGroups(approved, groups, steps, ['check', ...frozen.slice(1)])).toBe(false)
    expect(
      verifiedPinnedOperationGroups(
        approved,
        groups,
        [{ ...steps[0], operation: { id: 'navigate', version: '2' } }, ...steps.slice(1)],
        frozen,
      ),
    ).toBe(false)
  })
})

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

it('resolves a passing case inside a failed run by frozen tags and refuses an ambiguous request', async () => {
  const run = retainedRun()
  const binding = run.qualityJourneyExecutionBinding
  const cycle = binding.executionCycle
  const definition = { id: 'check', version: '1' }
  const members = ['a', 'b'].map(id => ({
    preparedCapsuleId: 'prepared-' + id,
    scenarioRevisionId: 'revision-' + id,
    testCaseId: id,
    suiteId: 'suite',
    resourceHashes: [],
    capsuleHash: checksum(id),
    manifestHash: checksum(id),
    manifestJson: '{}',
    materializationId: 'materialization-' + id,
    scenarioContentHash: checksum(id),
  }))
  const selection = members.map(({ testCaseId }) => ({
    suite: { id: 'suite' },
    testCase: {
      id: testCaseId,
      steps: [{ order: 1, gherkinStep: 'Given ' + testCaseId, invocation: { step: definition } }],
    },
  }))
  const elements = members.map(({ testCaseId }) => ({
    tags: ['@appraise_validation_v', '@ts_suite', '@tc_' + testCaseId].map(name => ({ name })),
    steps: [{ keyword: 'Given', name: testCaseId, result: { status: testCaseId === 'b' ? 'passed' : 'failed' } }],
  }))
  const bytes = Buffer.from(JSON.stringify([{ elements, tags: [] }]))
  binding.preparedCapsuleId = members[0].preparedCapsuleId
  run.id = groupedRunId(cycle.id, members)
  run.runtimeCapsuleExecutionAttempt.testRunId = run.id
  Object.assign(cycle, {
    status: 'COMPLETED',
    preparedCapsulesJson: JSON.stringify(members),
    preparedCapsulesHash: hashRuntimeCapsuleValue(members),
  })
  const receipt = receiptFor(run, 'attempt-r1')
  const evidence = {
    ...JSON.parse(receipt.evidenceJson),
    artifacts: [{ kind: 'report', contentHash: hashRuntimeCapsuleBytes(bytes), size: bytes.length }],
    scenarios: members.map(({ testCaseId, scenarioRevisionId, preparedCapsuleId }) => ({
      testCaseId,
      scenarioRevisionId,
      preparedCapsuleId,
      result: testCaseId === 'b' ? 'PASSED' : 'FAILED',
    })),
  }
  findRun.mockResolvedValue({
    ...run,
    qualityJourneyExecutionEvidence: {
      ...receipt,
      evidenceJson: JSON.stringify(evidence),
      runtimeBytesHash: hashRuntimeCapsuleValue(evidence.artifacts),
      receiptHash: hashRuntimeCapsuleValue(evidence),
    },
  })
  readBytes.mockResolvedValue({ bytes })
  const expectedCases = members.map(({ testCaseId }) => ({
    validationId: 'v',
    suiteId: 'suite',
    caseId: testCaseId,
    scenarioId: testCaseId,
    link: { id: 'link-' + testCaseId, testRunId: run.id, testSuiteId: 'suite', testCaseId },
  }))
  using validate = vi
    .spyOn(matching, 'validateFrozenJourneySelection')
    .mockReturnValue({ ok: true, selection: { expectedCases } })
  using manifest = vi.spyOn(contracts, 'parseCanonicalRuntimeCapsuleManifest').mockReturnValue({
    source: { kind: 'AUTHORED_TEST_SNAPSHOT', snapshot: { journey: { members }, selection: selection.toReversed() } },
    commandReceipt: { hash: checksum('command') },
  } as unknown as contracts.RuntimeCapsuleManifest)
  const request = { testRunId: run.id, targetProjectId: scope.targetProjectId }
  await expect(readHistoricalRunApproval(request)).resolves.toBeNull()
  await expect(
    readHistoricalRunApproval({ ...request, scenarioRevisionId: 'revision-b', requiredResult: 'FAILED' }),
  ).resolves.toBeNull()
  expect(readBytes).not.toHaveBeenCalled()
  findPrepared.mockResolvedValue(null)
  await expect(
    readHistoricalRunApproval({ ...request, scenarioRevisionId: 'revision-b', requiredResult: 'PASSED' }),
  ).resolves.toBeNull()
  expect(findPrepared).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ where: { id: 'prepared-b', targetProjectId: scope.targetProjectId } }),
  )
  expect(validate).toHaveBeenCalled()
  expect(manifest).toHaveBeenCalled()
})
