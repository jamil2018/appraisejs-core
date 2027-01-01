import { parseCucumberReportText } from '@/lib/test-run/report-parser'
import { reconcileFrozenJourneyReport, validateFrozenJourneySelection } from '@/lib/test-run/matching'
import { groupedRunId, preparedRunMembers, matchesRunCases } from '@/lib/quality-journey/execution-groups'
import { assertExecutionStageReady } from './journey-stage-gate'
import { assertQualityJourneyRecoverable } from './quality-journey-terminal'
import { notifyAppManagedRuntimeTerminal } from './app-managed-runtime-wake'
import path from 'node:path'
import type { Prisma, PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import {
  hashRuntimeCapsuleBytes,
  hashRuntimeCapsuleValue,
  parseCanonicalRuntimeCapsuleManifest,
} from '@/lib/runtime-capsule'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { processManager } from '@/lib/test-run/process-manager'
import { RuntimeCapsuleTestRunService } from '@/services/test-run/runtime-capsule-test-run-service'
import { TestRunArtifactAccessService } from '@/services/test-run/test-run-artifact-access-service'
import { ServiceError } from '@/services/shared/errors'
import {
  publishInternalRuntimeCycleResultInTransaction,
  submitDurableQualityJourneyCommandInTransaction,
} from './quality-journey-service'
import { validateRetainedExecutionUseForTestRunInTransaction } from './quality-journey-shared-resource-use-service'

type RuntimeInput = { executionCycleId: string }
const defaultAppraiseRoot = () => path.join(/* turbopackIgnore: true */ process.cwd(), '.appraise')
const terminal = (status: string) => ['COMPLETED', 'CANCELLED'].includes(status)
const terminalBindingStatus = (run: { status: string; result: string }) =>
  run.status === 'CANCELLED' ? 'CANCELLED' : run.result === 'PASSED' ? 'COMPLETED' : 'FAILED'
const conflict = (message: string) => new ServiceError(message, 'CONFLICT', 409)

type LaunchBinding = Prisma.QualityJourneyExecutionTestRunGetPayload<{ include: { testRun: true } }>
async function launchReservedRun(
  client: PrismaClient,
  input: RuntimeInput,
  binding: LaunchBinding,
  appraiseRoot: string,
) {
  if (terminal(binding.testRun.status)) return
  if (binding.status !== 'RESERVED') return
  const claimed = await client.$transaction(async tx => {
    const cycle = await tx.qualityJourneyExecutionCycle.findUniqueOrThrow({ where: { id: input.executionCycleId } })
    const current = await tx.qualityJourneyExecutionTestRun.findUniqueOrThrow({
      where: { id: binding.id },
      include: { testRun: true },
    })
    if (
      current.executionCycleId !== cycle.id ||
      current.testRunId !== binding.testRunId ||
      current.preparedCapsuleId !== binding.preparedCapsuleId ||
      current.runId !== binding.runId ||
      current.testRun.id !== current.testRunId ||
      current.testRun.runId !== current.runId ||
      current.testRun.intent !== 'QUALITY_JOURNEY' ||
      current.testRun.targetProjectId !== cycle.targetProjectId
    )
      throw new ServiceError('Journey launch scope changed.', 'CONFLICT', 409, {
        protocol: 'M06_FROZEN_RUN_SELECTION_V1',
        reason: 'FROZEN_EXECUTION_IDENTITY_MISMATCH',
      })
    if (current.status !== 'RESERVED' || terminal(current.testRun.status)) return null
    const journey = await tx.qualityJourney.findUniqueOrThrow({ where: { id: cycle.journeyId } })
    if (journey.status !== 'ACTIVE' || !['RESERVED', 'RUNNING'].includes(cycle.status)) return null
    await assertExecutionStageReady(cycle, cycle, tx)
    const source = await validateRetainedExecutionUseForTestRunInTransaction(tx, current.testRunId)
    if (
      source.executionIdentity.executionCycleId !== cycle.id ||
      source.executionIdentity.executionBindingId !== current.id ||
      source.executionIdentity.preparedCapsuleId !== current.preparedCapsuleId ||
      source.executionIdentity.testRunDbId !== current.testRunId ||
      source.executionIdentity.runId !== current.runId
    )
      throw conflict('Journey launch identity differs from the retained execution owner.')
    const changed = await tx.qualityJourneyExecutionTestRun.updateMany({
      where: {
        id: current.id,
        executionCycleId: cycle.id,
        testRunId: current.testRunId,
        runId: current.runId,
        status: 'RESERVED',
      },
      data: { status: 'LAUNCHING' },
    })
    return changed.count === 1 ? source.executionIdentity : null
  })
  if (!claimed) return
  try {
    const planned = await client.qualityJourneyExecutionCycle.findUniqueOrThrow({
      where: { id: input.executionCycleId },
      select: { preparedCapsulesJson: true },
    })
    if (
      JSON.parse(planned.preparedCapsulesJson).some(
        (s: { preparedCapsuleId: string; retainedNativeSource?: unknown }) =>
          s.preparedCapsuleId === binding.preparedCapsuleId && s.retainedNativeSource,
      )
    ) {
      const { startReservedNativeJourneyFixture } = await import('@/services/engine-native/native-journey-run')
      await startReservedNativeJourneyFixture({
        client,
        testRunId: claimed.testRunDbId,
        executionCycleId: input.executionCycleId,
        managedRoot: path.join(appraiseRoot, 'engine-native-qualification'),
        onTerminal: () => reconcileQualityJourneyExecutionRuntime(input, client, appraiseRoot),
      })
    } else
      await new RuntimeCapsuleTestRunService(client, appraiseRoot).startJourneyPrepared({
        testRunDbId: claimed.testRunDbId,
        expectedExecutionIdentity: claimed,
        onTerminal: () => reconcileQualityJourneyExecutionRuntime(input, client, appraiseRoot),
      })
    await client.qualityJourneyExecutionTestRun.updateMany({
      where: { id: binding.id, status: 'LAUNCHING' },
      data: { status: 'RUNNING' },
    })
  } catch (error) {
    const run = await client.testRun.findUniqueOrThrow({ where: { id: binding.testRunId } })
    await client.qualityJourneyExecutionTestRun.update({
      where: { id: binding.id },
      data: { status: terminal(run.status) ? 'FAILED' : 'OWNERSHIP_LOST' },
    })
    if (!terminal(run.status)) throw error
  }
}

/** A durable launch claim precedes all process side effects. An interrupted
 * claim remains visible and is never interpreted as permission to respawn. */
export async function startQualityJourneyExecutionRuntime(
  input: RuntimeInput,
  client: PrismaClient = prisma,
  appraiseRoot = defaultAppraiseRoot(),
) {
  const cycle = await client.qualityJourneyExecutionCycle.findUniqueOrThrow({
    where: { id: input.executionCycleId },
    include: { testRuns: { include: { testRun: true } } },
  })
  if (!['RESERVED', 'RUNNING'].includes(cycle.status)) return
  for (const binding of cycle.testRuns) {
    await launchReservedRun(client, input, binding, appraiseRoot)
  }
  await client.$transaction(async tx => {
    const journey = await tx.qualityJourney.findUniqueOrThrow({ where: { id: cycle.journeyId } })
    if (journey.status !== 'ACTIVE') return
    await tx.qualityJourneyExecutionCycle.updateMany({
      where: { id: cycle.id, status: 'RESERVED' },
      data: { status: 'RUNNING' },
    })
  })
  await reconcileQualityJourneyExecutionRuntime(input, client, appraiseRoot)
}

export async function cancelQualityJourneyExecutionRuntime(
  input: { executionCycleId: string; testRunIds?: string[]; reason: string },
  client: PrismaClient = prisma,
) {
  const cycle = await client.qualityJourneyExecutionCycle.findUniqueOrThrow({
    where: { id: input.executionCycleId },
    include: { testRuns: { include: { testRun: true } } },
  })
  const selected = input.testRunIds ?? cycle.testRuns.map(item => item.testRunId)
  if (selected.some(id => !cycle.testRuns.some(run => run.testRunId === id)))
    throw conflict('Cancellation includes a run outside this cycle.')
  for (const binding of cycle.testRuns.filter(item => selected.includes(item.testRunId))) {
    if (terminal(binding.testRun.status)) continue
    const native = JSON.parse(cycle.preparedCapsulesJson).find(
      (s: { preparedCapsuleId: string; retainedNativeSource?: unknown }) =>
        s.preparedCapsuleId === binding.preparedCapsuleId && s.retainedNativeSource,
    )
    if (native) {
      const { requestNativeFixtureRunCancellation } = await import('@/services/engine-native/native-test-run-stop')
      if (binding.status === 'RESERVED') {
        const stopped = await client.$transaction(async tx => {
          const claim = await tx.qualityJourneyExecutionTestRun.updateMany({
            where: { id: binding.id, status: 'RESERVED' },
            data: { status: 'CANCELLED' },
          })
          if (claim.count !== 1) return false
          const current = await tx.testRun.updateMany({
            where: { id: binding.testRunId, status: 'QUEUED' },
            data: { status: 'CANCELLED', result: 'CANCELLED', completedAt: new Date() },
          })
          if (current.count !== 1) throw conflict('Native Journey cancellation launch state changed.')
          await tx.testRunTestCase.updateMany({
            where: { testRunId: binding.testRunId, status: 'PENDING' },
            data: { status: 'CANCELLED', result: 'UNTESTED' },
          })
          return true
        })
        if (!stopped) throw conflict('Native Journey execution launch ownership changed.')
      } else {
        if (!(await requestNativeFixtureRunCancellation(client, binding.testRunId, cycle.id)))
          throw conflict('Native Journey launch admission is not yet available; retry cancellation after admission.')
      }
      continue
    }
    if (binding.status !== 'RESERVED' && !processManager.get(binding.runId)) {
      await client.qualityJourneyExecutionTestRun.update({
        where: { id: binding.id },
        data: { status: 'OWNERSHIP_LOST' },
      })
      throw conflict('Execution process ownership is unavailable; duplicate launch and false cancellation are blocked.')
    }
    if (binding.status === 'RESERVED') {
      const reserved = await client.qualityJourneyExecutionTestRun.updateMany({
        where: { id: binding.id, status: 'RESERVED' },
        data: { status: 'CANCELLED' },
      })
      if (reserved.count !== 1) throw conflict('Execution launch ownership changed during cancellation.')
    }
    await new RuntimeCapsuleTestRunService(client).cancel(binding.testRunId, cycle.id)
  }
  await reconcileQualityJourneyExecutionRuntime(input, client)
}

type EvidenceCycle = Prisma.QualityJourneyExecutionCycleGetPayload<{
  include: {
    testRuns: {
      include: {
        testRun: {
          include: {
            runtimeCapsule: true
            runtimeCapsuleExecutionAttempt: true
            testCases: true
            reports: {
              include: {
                testCases: { select: { reportScenarioId: true; testCaseId: true; testRunTestCaseId: true } }
                features: { include: { scenarios: { include: { steps: true; hooks: true } } } }
              }
            }
          }
        }
      }
    }
  }
}>
type EvidenceBinding = EvidenceCycle['testRuns'][number]
function verifyEvidencePreparedMembership(cycle: EvidenceCycle, binding: EvidenceBinding) {
  const sources = JSON.parse(cycle.preparedCapsulesJson) as Array<{
    preparedCapsuleId: string
    testCaseId: string
    suiteId: string
    scenarioRevisionId: string
  }>
  const members = preparedRunMembers(sources, binding.preparedCapsuleId, binding.testRunId)
  if (
    hashRuntimeCapsuleValue(sources) !== cycle.preparedCapsulesHash ||
    !members.length ||
    (members.length > 1 &&
      (groupedRunId(cycle.id, members) !== binding.testRunId || !matchesRunCases(members, binding.testRun.testCases)))
  )
    throw conflict('Runtime evidence prepared capsule is outside its frozen execution scope.')
  return members
}

// Seal every scenario against its own report link. The run verdict is an
// aggregate and cannot establish that any particular case passed or failed.
function readGroupResults(cycle: EvidenceCycle, binding: EvidenceBinding, reportText?: string) {
  const results = new Map<string, string>()
  if (!reportText) return results
  const run = binding.testRun
  const frozen = validateFrozenJourneySelection({
    ...run,
    qualityJourneyExecutionBinding: { ...binding, executionCycle: cycle },
  })
  if (!frozen.ok) return results
  const parsed = parseCucumberReportText(reportText)
  const actual = parsed.features.flatMap(f =>
    f.scenarios.map(s => ({ scenarioTags: s.tags.map(t => t.name), scenario: s })),
  )
  const reconciled = reconcileFrozenJourneyReport(frozen.selection, actual)
  if (!reconciled.ok) return results
  for (const [index, { link }] of reconciled.matches.entries()) {
    const scenario = actual[index].scenario
    const statuses = [...scenario.steps, ...scenario.hooks].map(step => step.status.toUpperCase())
    const saved = run.reports.flatMap(report =>
      report.testCases
        .filter(t => t.testCaseId === link.testCaseId && t.testRunTestCaseId === link.id)
        .flatMap(t => report.features.flatMap(f => f.scenarios.filter(s => s.id === t.reportScenarioId))),
    )
    if (saved.length !== 1 || saved[0].cucumberId !== scenario.cucumberId) continue
    const result = statuses.includes('FAILED')
      ? 'FAILED'
      : !scenario.steps.length
        ? 'UNKNOWN'
        : statuses.every(s => s === 'PASSED')
          ? 'PASSED'
          : statuses.includes('SKIPPED')
            ? 'SKIPPED'
            : 'UNKNOWN'
    results.set(link.testCaseId, result)
  }
  return results
}

export function groupedEvidence(cycle: EvidenceCycle, binding: EvidenceBinding, reportText?: string) {
  const members = verifyEvidencePreparedMembership(cycle, binding)
  if (members.length === 1) return {}
  const run = binding.testRun
  let results: Map<string, string>
  try {
    results = readGroupResults(cycle, binding, reportText)
  } catch {
    results = new Map()
  }
  const scenarios = members.map(({ preparedCapsuleId, scenarioRevisionId, testCaseId }) => ({
    preparedCapsuleId,
    scenarioRevisionId,
    testCaseId,
    result: results.get(testCaseId) ?? 'UNKNOWN',
  }))
  // A process failure after the final step cannot establish a clean run.
  if (run.result === 'FAILED' && scenarios.every(s => s.result === 'PASSED')) {
    for (const scenario of scenarios) scenario.result = 'UNKNOWN'
  }
  if (run.result === 'PASSED' && scenarios.some(s => s.result !== 'PASSED'))
    throw conflict('A passing run needs a passing report for every scenario.')
  return { scenarios }
}

function verifiedEvidenceCapsule(cycle: EvidenceCycle, binding: EvidenceBinding) {
  const run = binding.testRun
  if (
    run.intent !== 'QUALITY_JOURNEY' ||
    run.id !== binding.testRunId ||
    run.runId !== binding.runId ||
    (run.runtimeCapsuleExecutionAttempt && !run.runtimeCapsule)
  )
    throw conflict('Runtime evidence requires an exact Journey-owned TestRun and capsule attempt.')
  if (
    run.targetProjectId !== cycle.targetProjectId ||
    run.environmentSnapshotHash !== cycle.environmentSnapshotHash ||
    run.environmentSnapshotJson !== cycle.environmentSnapshotJson
  )
    throw conflict('Runtime evidence environment or target differs from its execution reservation.')
  const capsule = run.runtimeCapsule
  if (capsule) verifyManifestBinding(cycle, binding, capsule)
  return capsule
}

function verifyManifestBinding(
  cycle: EvidenceCycle,
  binding: EvidenceBinding,
  capsule: NonNullable<EvidenceBinding['testRun']['runtimeCapsule']>,
) {
  const manifest = parseCanonicalRuntimeCapsuleManifest(capsule.manifestJson)
  if (
    !manifest ||
    manifest.projectId !== cycle.targetProjectId ||
    manifest.runId !== binding.runId ||
    capsule.testRunId !== binding.testRunId ||
    hashRuntimeCapsuleValue(manifest) !== capsule.manifestHash
  )
    throw conflict('Execution capsule evidence identity is invalid.')
  verifyManifestJourneySource(manifest, cycle.id, binding.preparedCapsuleId)
}

function verifyManifestJourneySource(
  manifest: ReturnType<typeof parseCanonicalRuntimeCapsuleManifest>,
  executionCycleId: string,
  preparedCapsuleId: string,
) {
  const source =
    manifest?.source.kind === 'AUTHORED_TEST_SNAPSHOT'
      ? (manifest.source.snapshot as { journey?: { executionCycleId?: string; preparedCapsuleId?: string } })
      : null
  if (source?.journey?.executionCycleId !== executionCycleId || source.journey.preparedCapsuleId !== preparedCapsuleId)
    throw conflict('Runtime capsule does not bind this exact Journey execution.')
}

async function readEvidenceArtifacts(
  access: TestRunArtifactAccessService,
  targetProjectId: string,
  run: EvidenceBinding['testRun'],
) {
  const artifacts: Array<{
    kind: string
    testCaseId?: string
    reportStepId?: string
    contentHash: string
    size: number
  }> = []
  let reportText: string | undefined
  const missing: string[] = []
  const screenshots = run.reports.flatMap(report => {
    const casesByScenario = new Map(report.testCases.map(item => [item.reportScenarioId, item.testCaseId]))
    return report.features.flatMap(feature =>
      feature.scenarios.flatMap(scenario =>
        scenario.steps
          .filter(step => step.screenshotPath)
          .map(step => {
            const testCaseId = casesByScenario.get(scenario.id)
            if (!testCaseId) throw conflict('Runtime screenshot has no Journey test scenario membership.')
            return {
              kind: 'screenshot' as const,
              testCaseId,
              reportStepId: step.id,
              storedPath: step.screenshotPath,
            }
          }),
      ),
    )
  })
  const traceCases = run.testCases.filter(item => item.tracePath)
  const traceWithheld =
    traceCases.length > 0 &&
    run.runtimeCapsule &&
    (await access.readTraceWithheldReason({
      runId: run.runId,
      expectedTargetProjectId: targetProjectId,
      expectedTestRunId: run.id,
    }))
  const requests = [
    { kind: 'report' as const, storedPath: run.reportPath },
    { kind: 'log' as const, storedPath: run.logPath },
    ...(traceWithheld ? [] : traceCases).map(item => ({
      kind: 'trace' as const,
      testCaseId: item.testCaseId,
      storedPath: item.tracePath,
    })),
    ...screenshots,
  ]
  for (const request of requests) {
    if (!request.storedPath || !run.runtimeCapsule) {
      missing.push(request.kind)
      continue
    }
    const { bytes } = await access.readBytes({
      ...request,
      runId: run.runId,
      expectedTargetProjectId: targetProjectId,
    })
    if (request.kind === 'report' && run.id.startsWith('qjgtr_')) reportText = Buffer.from(bytes).toString('utf8')
    artifacts.push({
      kind: request.kind,
      ...('testCaseId' in request ? { testCaseId: request.testCaseId } : {}),
      ...('reportStepId' in request ? { reportStepId: request.reportStepId } : {}),
      contentHash: hashRuntimeCapsuleBytes(bytes),
      size: bytes.length,
    })
  }
  return { artifacts, missing, reportText }
}

function capsuleEvidenceIdentity(capsule: EvidenceBinding['testRun']['runtimeCapsule']) {
  return {
    runtimeCapsuleId: capsule?.id ?? null,
    runtimeCapsuleHash: capsule?.capsuleHash ?? null,
    manifestHash: capsule?.manifestHash ?? null,
  }
}

async function collectRunEvidence(
  access: TestRunArtifactAccessService,
  cycle: EvidenceCycle,
  binding: EvidenceBinding,
) {
  const run = binding.testRun
  const capsule = verifiedEvidenceCapsule(cycle, binding)
  const { artifacts, missing, reportText } = await readEvidenceArtifacts(access, cycle.targetProjectId, run)
  if (run.result === 'PASSED' && (missing.length || run.evidenceHealth !== 'valid'))
    throw conflict('A successful execution requires complete valid runtime evidence.')
  const evidence = {
    schemaVersion: 'appraise.quality-journey/v1',
    journeyId: cycle.journeyId,
    targetProjectId: cycle.targetProjectId,
    executionCycleId: cycle.id,
    cycleId: cycle.cycleId,
    preparedCapsuleId: binding.preparedCapsuleId,
    preparedCapsulesHash: cycle.preparedCapsulesHash,
    testRunId: run.id,
    runId: run.runId,
    ...capsuleEvidenceIdentity(capsule),
    ...groupedEvidence(cycle, binding, reportText),
    environmentSnapshotHash: run.environmentSnapshotHash,
    status: run.status,
    result: run.result,
    evidenceHealth: run.evidenceHealth,
    attemptId: run.runtimeCapsuleExecutionAttempt?.id ?? null,
    artifacts,
    missingArtifacts: missing,
  }
  const receiptHash = hashRuntimeCapsuleValue(evidence)
  return {
    id: `qjeer_${receiptHash.slice(7, 31)}`,
    executionCycleId: cycle.id,
    testRunId: run.id,
    runtimeBytesHash: hashRuntimeCapsuleValue(artifacts),
    receiptHash,
    evidenceJson: canonicalContractJson(evidence),
  }
}

async function collectEvidence(client: PrismaClient, executionCycleId: string, appraiseRoot: string) {
  const cycle = await client.qualityJourneyExecutionCycle.findUniqueOrThrow({
    where: { id: executionCycleId },
    include: {
      testRuns: {
        include: {
          testRun: {
            include: {
              runtimeCapsule: true,
              runtimeCapsuleExecutionAttempt: true,
              testCases: true,
              reports: {
                include: {
                  testCases: { select: { reportScenarioId: true, testCaseId: true, testRunTestCaseId: true } },
                  features: { include: { scenarios: { include: { steps: true, hooks: true } } } },
                },
              },
            },
          },
        },
      },
    },
  })
  if (!cycle.testRuns.length || cycle.testRuns.some(binding => !terminal(binding.testRun.status))) return null
  // A cancellation request is nonterminal until owned stop is observed.
  // Final output collection and process cleanup must precede evidence sealing.
  const { hasNativeFixtureRunControl, hasNativeFixtureRunOwnership } =
    await import('@/services/engine-native/native-test-run-stop')
  if (
    cycle.testRuns.some(
      binding =>
        processManager.get(binding.runId) ||
        hasNativeFixtureRunControl(binding.testRunId) ||
        hasNativeFixtureRunOwnership(binding.runId),
    )
  )
    return null
  const selection = cycle.testRuns.flatMap(binding => verifyEvidencePreparedMembership(cycle, binding))
  if (
    selection.length !== JSON.parse(cycle.preparedCapsulesJson).length ||
    new Set(selection.map(s => s.preparedCapsuleId)).size !== selection.length
  )
    throw conflict('Runtime evidence must cover every prepared capsule exactly once.')
  const access = new TestRunArtifactAccessService(client, appraiseRoot)
  const receipts = []
  for (const binding of cycle.testRuns) {
    const selected = JSON.parse(cycle.preparedCapsulesJson).find(
      (s: { preparedCapsuleId: string; retainedNativeSource?: unknown }) =>
        s.preparedCapsuleId === binding.preparedCapsuleId,
    )
    if (selected?.retainedNativeSource) {
      const { readNativeJourneyEvidence } = await import('@/services/engine-native/native-journey-evidence')
      receipts.push((await readNativeJourneyEvidence(client, binding.testRunId, cycle.id)).receipt)
    } else receipts.push(await collectRunEvidence(access, cycle, binding))
  }
  return { cycle, receipts }
}

/** Replays only already sealed terminal evidence inside the caller's admission transaction. */
export async function reconcileSealedQualityJourneyExecutionRuntimeInTransaction(
  executionCycleId: string,
  tx: Prisma.TransactionClient,
): Promise<boolean> {
  const sealed = await tx.qualityJourneyExecutionCycle.findUniqueOrThrow({
    where: { id: executionCycleId },
    include: { testRuns: { include: { testRun: true } }, evidenceReceipts: true },
  })
  if (
    !['COMPLETED', 'CANCELLED'].includes(sealed.status) ||
    sealed.testRuns.length !== sealed.evidenceReceipts.length ||
    sealed.testRuns.some(
      binding =>
        !terminal(binding.testRun.status) ||
        !sealed.evidenceReceipts.some(receipt => receipt.testRunId === binding.testRunId),
    )
  )
    return false
  const state = await tx.qualityJourney.findUniqueOrThrow({ where: { id: sealed.journeyId } })
  assertQualityJourneyRecoverable(state)
  await publishTerminalCycleResult(
    state,
    sealed,
    sealed.evidenceReceipts.map(receipt => receipt.id),
    tx,
  )
  for (const binding of sealed.testRuns)
    await tx.qualityJourneyExecutionTestRun.updateMany({
      where: { id: binding.id, status: { in: ['LAUNCHING', 'RUNNING'] } },
      data: { status: terminalBindingStatus(binding.testRun) },
    })
  return true
}

/** Only verified terminal output bytes can become an immutable evidence receipt. */
export async function reconcileQualityJourneyExecutionRuntime(
  input: RuntimeInput,
  client: PrismaClient = prisma,
  appraiseRoot = defaultAppraiseRoot(),
) {
  const existing = await client.qualityJourneyExecutionEvidenceReceipt.count({
    where: { executionCycleId: input.executionCycleId },
  })
  if (existing) {
    await client.$transaction(tx =>
      reconcileSealedQualityJourneyExecutionRuntimeInTransaction(input.executionCycleId, tx),
    )
    return
  }
  const result = await collectEvidence(client, input.executionCycleId, appraiseRoot)
  if (!result) return
  const continuation = await client.$transaction(async tx => {
    if (await tx.qualityJourneyExecutionEvidenceReceipt.count({ where: { executionCycleId: result.cycle.id } }))
      return null
    const state = await tx.qualityJourney.findUniqueOrThrow({ where: { id: result.cycle.journeyId } })
    assertQualityJourneyRecoverable(state)
    for (const receipt of result.receipts) await tx.qualityJourneyExecutionEvidenceReceipt.create({ data: receipt })
    await tx.qualityJourneyExecutionCycle.update({
      where: { id: result.cycle.id },
      data: {
        status: result.cycle.testRuns.every(item => item.testRun.status === 'CANCELLED') ? 'CANCELLED' : 'COMPLETED',
        completedAt: new Date(),
      },
    })
    await publishTerminalCycleResult(
      state,
      result.cycle,
      result.receipts.map(item => item.id),
      tx,
    )
    for (const binding of result.cycle.testRuns)
      await tx.qualityJourneyExecutionTestRun.updateMany({
        where: { id: binding.id, status: { in: ['LAUNCHING', 'RUNNING'] } },
        data: { status: terminalBindingStatus(binding.testRun) },
      })
    const current = await tx.qualityJourney.findUniqueOrThrow({ where: { id: result.cycle.journeyId } })
    return current.status === 'ACTIVE' && current.stage === 'TRIAGE'
      ? { journeyId: current.id, targetProjectId: current.targetProjectId, expectedStateHash: current.stateHash }
      : null
  })
  if (continuation) {
    // Only the transaction that first seals evidence wakes work. Replays never repeat this callback.
    try {
      notifyAppManagedRuntimeTerminal(continuation, client)
    } catch {
      console.error('Managed Journey terminal wake could not be registered')
    }
  }
}

async function publishTerminalCycleResult(
  state: {
    id: string
    targetProjectId: string
    status: string
    stage: string
    activeCycleId: string
    stateHash: string
    hostingMode: string
  },
  cycle: { id: string; cycleId: string; testRuns: Array<{ testRunId: string }> },
  receiptIds: string[],
  tx: Prisma.TransactionClient,
) {
  if (state.status === 'ACTIVE' && state.stage === 'EXECUTION' && state.activeCycleId === cycle.cycleId) {
    const published =
      state.hostingMode === 'APP_SERVER_LOCAL_V1'
        ? await publishInternalRuntimeCycleResultInTransaction(cycle.id, tx)
        : await submitDurableQualityJourneyCommandInTransaction(
            {
              schemaVersion: 'appraise.quality-journey/v1',
              command: 'PUBLISH_RUN_RESULT',
              commandId: `qjc_result_${cycle.id.slice(-24)}`,
              journeyId: state.id,
              targetProjectId: state.targetProjectId,
              actor: 'MANAGED_RUNTIME',
              expectedStateHash: state.stateHash,
              idempotencyKey: `execution-result:${cycle.id}`,
              inputArtifactRefs: [],
              payload: {
                testRunIds: cycle.testRuns.map(item => item.testRunId).sort(),
                evidenceReceiptIds: [...receiptIds].sort(),
              },
            },
            tx,
            true,
            false,
          )
    if (published.outcome !== 'COMMITTED') throw conflict('Runtime result publication did not commit.')
  }
}
