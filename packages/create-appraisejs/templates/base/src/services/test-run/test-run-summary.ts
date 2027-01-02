import { readVerifiedAttemptPreflight } from '@/lib/runtime-capsule/command-receipt-contract'
import type { Environment, TestRun, Prisma } from '@prisma/client'
import { restoreJourneyExecutionEnvironment } from '@/lib/quality-journey/execution-environment'
import { hasNativeFixtureRunOwnership } from '@/services/engine-native/native-test-run-stop'
import { processManager } from '@/lib/test-run/process-manager'
import { wasRefusedAtStart } from './test-run-helpers'
import { verifiedStopObservation } from './runtime-capsule-stop-service'

export const unverifiedTermination = 'Owned process termination is unverified; reconcile before retry.'

export const runAttemptSelection = {
  select: {
    id: true,
    state: true,
    failure: true,
    stopReceiptJson: true,
    stopReceiptHash: true,
    startedAt: true,
    preflightCheckedAt: true,
    preflightResultJson: true,
    preflightResultHash: true,
  },
} as const

export const nativeRunReceiptSelection = {
  select: {
    id: true,
    engine: true,
    artifactHash: true,
    fixtureOrigin: true,
    status: true,
    startedAt: true,
    completedAt: true,
    ownedProcessGroupId: true,
    cancellationRequestedAt: true,
    cancelledAt: true,
  },
} as const

export const journeyRunBindingSelection = {
  select: { status: true, executionCycle: { select: { status: true } } },
} as const

// Persisted states remain usable after restart, while process ownership is a current observation.
export function hasUnknownJourneyExecutionOwnership(
  cycleStatus: string,
  bindingStatus: string,
  run: { status: string; runId: string; runtimeCapsuleExecutionAttempt?: { failure: string | null } | null },
) {
  const active =
    ['RESERVED', 'RUNNING', 'CANCELLING'].includes(cycleStatus) &&
    !['COMPLETED', 'CANCELLED'].includes(run.status) &&
    (['LAUNCHING', 'RUNNING'].includes(bindingStatus) || run.status === 'RUNNING')
  return (
    bindingStatus === 'OWNERSHIP_LOST' ||
    (active &&
      (run.runtimeCapsuleExecutionAttempt?.failure === unverifiedTermination ||
        (!processManager.get(run.runId) && !hasNativeFixtureRunOwnership(run.runId))))
  )
}

type SummarySource = TestRun & {
  qualityJourneyExecutionBinding?: Prisma.QualityJourneyExecutionTestRunGetPayload<
    typeof journeyRunBindingSelection
  > | null
  environment: Environment
  engineNativeQualification?: Prisma.EngineNativeQualificationReceiptGetPayload<typeof nativeRunReceiptSelection> | null
  runtimeCapsuleExecutionAttempt: Prisma.RuntimeCapsuleExecutionAttemptGetPayload<typeof runAttemptSelection> | null
}

function historicalTarget(run: SummarySource) {
  if (run.engineNativeQualification)
    return 'Native ' + run.engineNativeQualification.engine + ' · ' + run.engineNativeQualification.fixtureOrigin
  if (!run.environmentSnapshotJson && run.intent !== 'QUALITY_JOURNEY') {
    return run.environment?.name ? `Environment record · ${run.environment.name}` : 'Historical target unavailable'
  }
  try {
    const environment = restoreJourneyExecutionEnvironment(run)
    return `${environment.name} · ${new URL(environment.baseUrl).origin}`
  } catch {
    return 'Historical target unavailable'
  }
}

export function withRunSummary<T extends SummarySource>(run: T) {
  const {
    runtimeCapsuleExecutionAttempt: attempt,
    qualityJourneyExecutionBinding: binding,
    engineNativeQualification: native,
    ...record
  } = run
  return {
    ...record,
    runSummary: {
      target: historicalTarget(run),
      ...(native ? { nativeSource: { engine: native.engine, artifactHash: native.artifactHash } } : {}),
      ...(run.intent === 'QUALITY_JOURNEY' &&
        binding &&
        hasUnknownJourneyExecutionOwnership(binding.executionCycle.status, binding.status, run) && {
          ownershipUnconfirmed: true as const,
        }),
      attempt: native
        ? {
            id: native.id,
            state: native.cancelledAt
              ? 'CANCELLED'
              : native.cancellationRequestedAt && native.status === 'RUNNING'
                ? 'CANCELLING'
                : native.status,
          }
        : attempt
          ? { id: attempt.id, state: attempt.state }
          : null,
      neverStarted:
        (!!native?.cancelledAt && native.ownedProcessGroupId === null) ||
        wasRefusedAtStart(run) ||
        (attempt?.state === 'CANCELLED' && verifiedStopObservation(attempt, run.id, run.runId) === 'never_started') ||
        (attempt?.state === 'FAILED' &&
          !attempt.startedAt &&
          readVerifiedAttemptPreflight(attempt)?.status === 'blocked'),
    },
  }
}
