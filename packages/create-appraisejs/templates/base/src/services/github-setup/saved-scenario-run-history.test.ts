import { beforeEach, describe, expect, it, vi } from 'vitest'

import { hashRuntimeCapsuleBytes, hashRuntimeCapsuleValue as hash } from '@/lib/runtime-capsule/contracts'
import { readSavedScenarioRunHistory } from './saved-scenario-run-history'

const mocks = vi.hoisted(() => ({
  scenario: vi.fn(),
  prepared: vi.fn(),
  runs: vi.fn(),
  source: vi.fn(),
  report: vi.fn(),
  retainedApproval: vi.fn(),
}))
vi.mock('@/config/db-config', () => ({
  default: {
    qualityJourneyScenarioRevision: { findFirst: mocks.scenario },
    qualityJourneyPreparedRuntimeCapsule: { findMany: mocks.prepared },
    testRun: { findMany: mocks.runs },
  },
}))
vi.mock('@/services/report/journey-assertion-lineage', () => ({ readHistoricalRunApproval: mocks.retainedApproval }))
vi.mock('@/services/test-run/test-run-artifact-access-service', () => ({
  TestRunArtifactAccessService: class {
    readBytes = mocks.report
    readNativeSource = mocks.source
  },
}))

const scope = { targetProjectId: 'project', scenarioRevisionId: 'approved-revision' }
const contentHash = hash('approved intent')
const environmentSnapshotHash = hash('environment')
const source = {
  target: 'playwright',
  reportPath: 'reports/cucumber.json',
  scenarioRevisionId: scope.scenarioRevisionId,
  scenarioContentHash: contentHash,
  sourceHash: hash('managed script'),
  planHash: hash('managed plan'),
  steps: [{ id: 'managed-step', approvedStepId: 'approved-step', expected: 'Expected title' }],
}
const commandHash = hash('command receipt')
const step = { stepId: 'managed-step', status: 'PASSED' }
const native = {
  version: 1,
  ...source,
  runId: 'run',
  testRunId: 'test-run',
  attemptId: 'attempt',
  receiptHash: commandHash,
  stepMapping: [{ stepId: step.stepId, approvedStepId: 'approved-step' }],
  report: { version: 1, target: source.target, planHash: source.planHash, status: 'PASSED', steps: [step] },
}
const path = 'reports/cucumber.json'

function records(
  nativeIdentity = native,
  projectedStatuses = nativeIdentity.report.steps.map(step => step.status.toLowerCase()),
) {
  const bytes = Buffer.from(
    JSON.stringify([
      {
        appraiseNative: nativeIdentity,
        elements: [{ steps: projectedStatuses.map(status => ({ result: { status } })) }],
      },
    ]),
  )
  const cycle = {
    id: 'execution-cycle',
    journeyId: 'journey',
    targetProjectId: scope.targetProjectId,
    cycleId: 'cycle',
    preparedCapsulesHash: hash('prepared capsules'),
    environmentSnapshotHash,
    environmentId: 'environment',
  }
  const capsule = {
    id: 'capsule',
    targetProjectId: scope.targetProjectId,
    capsuleHash: hash('capsule'),
    manifestHash: hash('manifest'),
    integrityState: 'ready',
  }
  const evidence = {
    schemaVersion: 'appraise.quality-journey/v1',
    journeyId: cycle.journeyId,
    targetProjectId: scope.targetProjectId,
    cycleId: cycle.cycleId,
    executionCycleId: cycle.id,
    preparedCapsuleId: 'prepared',
    preparedCapsulesHash: cycle.preparedCapsulesHash,
    environmentSnapshotHash,
    testRunId: native.testRunId,
    runId: native.runId,
    runtimeCapsuleId: capsule.id,
    runtimeCapsuleHash: capsule.capsuleHash,
    manifestHash: capsule.manifestHash,
    attemptId: native.attemptId,
    status: 'COMPLETED',
    result: nativeIdentity.report.status,
    evidenceHealth: 'valid',
    missingArtifacts: [],
    artifacts: [{ kind: 'report', contentHash: hashRuntimeCapsuleBytes(bytes), size: bytes.length }],
  }
  const receipt = {
    id: 'seal',
    testRunId: native.testRunId,
    executionCycleId: cycle.id,
    receiptHash: hash(evidence),
    runtimeBytesHash: hash(evidence.artifacts),
    evidenceJson: JSON.stringify(evidence),
  }
  const run = {
    id: native.testRunId,
    runId: native.runId,
    status: evidence.status,
    result: evidence.result,
    evidenceHealth: 'valid',
    environmentId: cycle.environmentId,
    environmentSnapshotHash,
    reportPath: '/absolute/managed/runtime/output/reports/cucumber.json',
    runtimeCapsule: capsule,
    runtimeCapsuleExecutionAttempt: {
      id: native.attemptId,
      state: nativeIdentity.report.status === 'PASSED' ? 'COMPLETED' : 'FAILED',
      testRunId: native.testRunId,
      capsuleId: capsule.id,
      receiptHash: commandHash,
    },
    qualityJourneyExecutionBinding: { runId: native.runId, preparedCapsuleId: 'prepared', executionCycle: cycle },
    qualityJourneyExecutionEvidence: receipt,
    reports: [{ id: 'report', targetProjectId: scope.targetProjectId, reportPath: path }],
  }
  return { run, bytes, receipt }
}

function install(fixture = records()) {
  mocks.runs.mockResolvedValue([fixture.run])
  mocks.report.mockResolvedValue({ bytes: fixture.bytes })
  mocks.retainedApproval.mockImplementation(async (_scope, _client, access) => {
    await access.readBytes({ kind: 'report', storedPath: path })
    return {
      scenarioRevisionId: scope.scenarioRevisionId,
      scenarioContentHash: contentHash,
      nativeTarget: 'playwright',
      attemptId: native.attemptId,
      receiptId: fixture.receipt.id,
      receiptHash: fixture.receipt.receiptHash,
    }
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.scenario.mockResolvedValue({ contentHash })
  mocks.prepared.mockResolvedValue([{ id: 'prepared' }])
  mocks.source.mockResolvedValue(source)
  install()
})

describe('managed evidence is eligible only as saved-review scenario history', () => {
  it('links a sealed same-revision result as history without exposing a status or source claim', async () => {
    expect(await readSavedScenarioRunHistory(scope)).toEqual({
      href: '/reports/report?project=project&view=journey-artifact',
      target: 'playwright',
    })
    expect(mocks.source).toHaveBeenCalledWith({
      runId: native.runId,
      expectedTestRunId: native.testRunId,
      expectedTargetProjectId: scope.targetProjectId,
    })
    expect(mocks.prepared).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          materialization: expect.objectContaining({ scenarioContentHash: contentHash }),
        }),
      }),
    )
  })

  it('links a sealed assertion failure only with its matching outcome and observed evidence', async () => {
    const failedReport = {
      ...native,
      report: {
        ...native.report,
        status: 'FAILED',
        steps: [{ ...step, status: 'FAILED', expected: 'Expected title', observed: 'Old title' }],
      },
    }
    install(records(failedReport))
    expect((await readSavedScenarioRunHistory(scope))?.href).toContain('/reports/report?')
    install(records(failedReport, ['passed']))
    expect(await readSavedScenarioRunHistory(scope)).toBeNull()
    install(records({ ...failedReport, report: { ...failedReport.report, steps: [{ ...step, status: 'FAILED' }] } }))
    expect(await readSavedScenarioRunHistory(scope)).toBeNull()
  })

  it('fails closed before reading artifacts for a missing project-scoped approved revision', async () => {
    mocks.scenario.mockResolvedValue(null)
    expect(await readSavedScenarioRunHistory({ ...scope, targetProjectId: 'other' })).toBeNull()
    expect(mocks.runs).not.toHaveBeenCalled()
    expect(mocks.source).not.toHaveBeenCalled()
  })

  it.each([
    ['a different attempt', { ...native, attemptId: 'other-attempt' }],
    ['a different code artifact', { ...native, sourceHash: hash('different code') }],
    ['a different plan artifact', { ...native, planHash: hash('different plan') }],
    ['a different approved revision', { ...native, scenarioRevisionId: 'new-revision' }],
    ['a different approved content hash', { ...native, scenarioContentHash: hash('different intent') }],
    [
      'an inconsistent passing result',
      { ...native, report: { ...native.report, steps: [{ ...step, status: 'SKIPPED' }] } },
    ],
  ])('refuses a sealed report for %s', async (_case, evidence) => {
    install(records(evidence))
    expect(await readSavedScenarioRunHistory(scope)).toBeNull()
  })

  it.each(['no-seal', 'tampered-seal', 'foreign-report', 'unfinished-attempt'] as const)(
    'refuses %s before opening the report',
    async problem => {
      const fixture = records()
      if (problem === 'no-seal') Object.assign(fixture.run, { qualityJourneyExecutionEvidence: null })
      if (problem === 'tampered-seal') fixture.receipt.receiptHash = hash('other receipt')
      if (problem === 'foreign-report') fixture.run.reports[0].targetProjectId = 'other-project'
      if (problem === 'unfinished-attempt') fixture.run.runtimeCapsuleExecutionAttempt.state = 'RUNNING'
      install(fixture)
      expect(await readSavedScenarioRunHistory(scope)).toBeNull()
      expect(mocks.report).not.toHaveBeenCalled()
    },
  )

  it('refuses replaced report bytes even when the attempt and parsed report identities are unchanged', async () => {
    mocks.report.mockResolvedValue({ bytes: Buffer.concat([records().bytes, Buffer.from(' ')]) })
    expect(await readSavedScenarioRunHistory(scope)).toBeNull()
  })
})
