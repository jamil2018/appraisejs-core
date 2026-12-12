import type { Environment, TestRun } from '@prisma/client'
import { describe, expect, it, vi } from 'vitest'
import { freezeJourneyExecutionEnvironment } from '@/lib/quality-journey/execution-environment'
import { CAPSULE_PREFLIGHT_CHECK_ORDER } from '@/lib/runtime-capsule/command-receipt-contract'
import { canonicalRuntimeCapsuleJson, hashRuntimeCapsuleValue } from '@/lib/runtime-capsule/contracts'
import { processManager } from '@/lib/test-run/process-manager'
import { hasUnknownJourneyExecutionOwnership, unverifiedTermination, withRunSummary } from './test-run-summary'

const environment = {
  id: 'env',
  name: 'Checkout',
  baseUrl: 'http://localhost:4077/cart?session=private',
  targetProjectId: 'project',
  apiBaseUrl: null,
  expectedPageTitle: null,
  username: null,
  credentialState: 'NONE',
  passwordEnvironmentVariable: null,
  scopeVersion: 1,
} as Environment
const frozen = freezeJourneyExecutionEnvironment(environment, 'LOCAL_WORKSPACE')
const run = {
  id: 'run',
  runId: 'public-run',
  intent: 'QUALITY_JOURNEY',
  targetProjectId: 'project',
  environmentSnapshotJson: frozen.json,
  environmentSnapshotHash: frozen.hash,
  environmentSnapshotVersion: frozen.version,
} as TestRun
const source = {
  ...run,
  environment: { ...environment, name: 'Later environment', baseUrl: 'http://localhost:9090' },
  runtimeCapsuleExecutionAttempt: null,
}

const emptyPreflight = {
  failure: null,
  startedAt: null,
  receiptHash: `sha256:${'a'.repeat(64)}`,
  preflightCheckedAt: new Date('2026-01-01T00:00:00Z'),
  preflightResultJson: '{}',
  preflightResultHash: '',
}

describe('historical run summary', () => {
  it('uses the original scoped target even when the environment record has changed', () => {
    expect(withRunSummary(source).runSummary).toEqual({
      target: 'Checkout · http://localhost:4077',
      attempt: null,
      neverStarted: false,
    })
    expect(withRunSummary({ ...source, targetProjectId: 'other' }).runSummary.target).toBe(
      'Historical target unavailable',
    )
    expect(withRunSummary({ ...source, environmentSnapshotHash: 'invalid' }).runSummary.target).toBe(
      'Historical target unavailable',
    )
    expect(withRunSummary({ ...source, intent: 'INDEPENDENT', environmentSnapshotJson: null }).runSummary.target).toBe(
      'Environment record · Later environment',
    )
  })

  it('distinguishes a claimed Journey run with unconfirmed ownership from a reservation or terminal run', () => {
    const claimed = {
      ...source,
      status: 'RUNNING' as const,
      qualityJourneyExecutionBinding: { status: 'RUNNING', executionCycle: { status: 'RUNNING' } },
    }
    expect(withRunSummary(claimed).runSummary.ownershipUnconfirmed).toBe(true)
    expect(withRunSummary({ ...claimed, status: 'COMPLETED' }).runSummary.ownershipUnconfirmed).toBeUndefined()
    expect(withRunSummary({ ...claimed, intent: 'INDEPENDENT' }).runSummary.ownershipUnconfirmed).toBeUndefined()
    const reserved = {
      ...claimed,
      status: 'QUEUED' as const,
      qualityJourneyExecutionBinding: { status: 'RESERVED', executionCycle: { status: 'RESERVED' } },
    }
    expect(withRunSummary(reserved).runSummary.ownershipUnconfirmed).toBeUndefined()
    const currentProcess = vi
      .spyOn(processManager, 'get')
      .mockReturnValue({} as NonNullable<ReturnType<typeof processManager.get>>)
    try {
      expect(withRunSummary(claimed).runSummary.ownershipUnconfirmed).toBeUndefined()
      expect(currentProcess).toHaveBeenLastCalledWith(claimed.runId)
      const afterUnverifiedDrain = {
        ...claimed,
        runtimeCapsuleExecutionAttempt: { failure: unverifiedTermination },
      }
      expect(hasUnknownJourneyExecutionOwnership('RUNNING', 'RUNNING', afterUnverifiedDrain)).toBe(true)
      expect(
        hasUnknownJourneyExecutionOwnership('RUNNING', 'RUNNING', { ...afterUnverifiedDrain, status: 'COMPLETED' }),
      ).toBe(false)
    } finally {
      currentProcess.mockRestore()
    }
  })

  it('distinguishes a rejected preflight from a failed attempt lacking evidence', () => {
    const preflight = {
      schemaVersion: '1',
      receiptHash: emptyPreflight.receiptHash,
      status: 'blocked',
      checkedAt: emptyPreflight.preflightCheckedAt.toISOString(),
      checks: CAPSULE_PREFLIGHT_CHECK_ORDER.map((stage, order) => ({
        order,
        stage,
        code: order === 4 ? 'NODE_IDENTITY_DRIFT' : 'CHECK_PASSED',
        status: order === 4 ? 'failed' : order < 4 ? 'passed' : 'skipped',
      })),
      blockers: [{ code: 'NODE_IDENTITY_DRIFT', recoveryAction: 'Review the runtime.' }],
      resolved: {},
    }
    const attempt = {
      ...emptyPreflight,
      id: 'blocked',
      state: 'FAILED' as const,
      stopReceiptJson: null,
      stopReceiptHash: null,
      preflightResultJson: canonicalRuntimeCapsuleJson(preflight),
      preflightResultHash: hashRuntimeCapsuleValue(preflight),
    }
    expect(withRunSummary({ ...source, runtimeCapsuleExecutionAttempt: attempt }).runSummary.neverStarted).toBe(true)
    expect(
      withRunSummary({ ...source, runtimeCapsuleExecutionAttempt: { ...attempt, preflightResultHash: 'other' } })
        .runSummary.neverStarted,
    ).toBe(false)
    expect(
      withRunSummary({ ...source, runtimeCapsuleExecutionAttempt: { ...attempt, startedAt: new Date() } }).runSummary
        .neverStarted,
    ).toBe(false)
  })

  it('only infers nonexecution from a verified cancellation receipt for this exact attempt', () => {
    const receipt = {
      schema: 'appraise.runtime-capsule-stop/local-v1',
      testRunId: run.id,
      runId: run.runId,
      attemptId: 'attempt',
      kind: 'never_started',
      observedAt: '2026-01-01T00:00:00Z',
    }
    const attempt = {
      ...emptyPreflight,
      id: 'attempt',
      state: 'CANCELLED' as const,
      stopReceiptJson: JSON.stringify(receipt),
      stopReceiptHash: hashRuntimeCapsuleValue(receipt),
    }
    const summary = withRunSummary({ ...source, runtimeCapsuleExecutionAttempt: attempt })
    expect(summary.runSummary.neverStarted).toBe(true)
    expect(summary).not.toHaveProperty('runtimeCapsuleExecutionAttempt')
    expect(summary.runSummary.attempt).toEqual({ id: 'attempt', state: 'CANCELLED' })
    expect(
      withRunSummary({ ...source, runtimeCapsuleExecutionAttempt: { ...attempt, id: 'other' } }).runSummary
        .neverStarted,
    ).toBe(false)
    expect(
      withRunSummary({ ...source, runtimeCapsuleExecutionAttempt: { ...attempt, stopReceiptJson: null } }).runSummary
        .neverStarted,
    ).toBe(false)
  })
})
