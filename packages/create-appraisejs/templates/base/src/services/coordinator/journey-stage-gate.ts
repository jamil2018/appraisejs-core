import { z } from 'zod'
import type { Prisma, PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import {
  evaluateJourneyStage,
  journeyStageDecision,
  type JourneyStageDefinition,
} from '@/lib/quality-journey/stage-definition'
import { hashRuntimeCapsuleBytes } from '@/lib/runtime-capsule'
import { TestRunArtifactAccessService } from '@/services/test-run/test-run-artifact-access-service'
import { ServiceError } from '@/services/shared/errors'
import { assertVerifiedPreparedIntent } from './prepared-approved-intent'
import { matchesInitialPreparedScenarios } from './quality-journey-prepared-selection'
import { readJourneyStageVersion } from './journey-stage-registry'
import { compileQualityJourneyTriageInput, type TriageInput } from './quality-journey-triage-input'

type Db = Prisma.TransactionClient
type Scope = { targetProjectId: string; journeyId: string }
type Point = JourneyStageDefinition['insertionPoint']
type Version = ReturnType<typeof readJourneyStageVersion>
type Input = Parameters<typeof evaluateJourneyStage>[1]

async function pin(scope: Scope, insertionPoint: Point, tx: Db) {
  const row = await tx.journeyStagePin.findFirst({
    where: { targetProjectId: scope.targetProjectId, journeyId: scope.journeyId, insertionPoint },
    select: { stageVersion: true },
  })
  if (!row) return null
  if (row.stageVersion.targetProjectId !== scope.targetProjectId || row.stageVersion.insertionPoint !== insertionPoint)
    throw new ServiceError('The pinned stage does not belong to this Journey scope.', 'CONFLICT')
  return readJourneyStageVersion(row.stageVersion)
}

function evaluation(version: Version, input: Input) {
  const finding = evaluateJourneyStage(version.definition, input)
  return {
    version,
    input,
    finding,
    blocked: journeyStageDecision(version.definition, finding) === 'HOLD',
  }
}

function sealedReport(evidence: TriageInput['runs'][number]['evidence']) {
  if (
    !Array.isArray(evidence.artifacts) ||
    !Array.isArray(evidence.missingArtifacts) ||
    evidence.missingArtifacts.includes('report')
  )
    return null
  const reports = evidence.artifacts.filter(artifact => artifact?.kind === 'report')
  const report = reports[0]
  return reports.length === 1 &&
    /^sha256:[0-9a-f]{64}$/.test(report.contentHash) &&
    Number.isSafeInteger(report.size) &&
    report.size > 0
    ? { contentHash: report.contentHash as string, size: report.size as number }
    : null
}

export async function verifiedReportBytes(tx: Db, projectId: string, run: TriageInput['runs'][number]) {
  const report = sealedReport(run.evidence)
  if (!report || typeof run.evidence.attemptId !== 'string') return false
  const current = await tx.testRun.findFirst({
    where: {
      id: run.testRunId,
      runId: run.runId,
      targetProjectId: projectId,
      intent: 'QUALITY_JOURNEY',
      runtimeCapsuleExecutionAttempt: { id: run.evidence.attemptId },
    },
    select: { status: true, result: true, evidenceHealth: true, reportPath: true },
  })
  if (
    !current?.reportPath ||
    current.status !== run.evidence.status ||
    current.result !== run.evidence.result ||
    current.evidenceHealth !== run.evidence.evidenceHealth
  )
    return false
  try {
    const { bytes } = await new TestRunArtifactAccessService(tx).readBytes({
      runId: run.runId,
      kind: 'report',
      storedPath: current.reportPath,
      expectedTestRunId: run.testRunId,
      expectedTargetProjectId: projectId,
    })
    return bytes.length === report.size && hashRuntimeCapsuleBytes(bytes) === report.contentHash ? bytes : false
  } catch (error) {
    if (
      error instanceof ServiceError ||
      ['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM', 'EIO'].includes((error as NodeJS.ErrnoException)?.code ?? '')
    )
      return false
    throw error
  }
}

async function results(verified: TriageInput, tx: Db, requireBytes: boolean): Promise<Input> {
  const valid =
    verified.runs.length > 0 &&
    verified.runs.every(
      ({ evidence }) =>
        sealedReport(evidence) &&
        evidence.status === 'COMPLETED' &&
        evidence.evidenceHealth === 'valid' &&
        (evidence.result === 'PASSED' || evidence.result === 'FAILED'),
    )
  if (!valid) return { kind: 'RUN_EVIDENCE', result: 'UNAVAILABLE' }
  if (requireBytes) {
    for (const run of verified.runs) {
      if (!(await verifiedReportBytes(tx, verified.targetProjectId, run)))
        return { kind: 'RUN_EVIDENCE', result: 'UNAVAILABLE' }
    }
  }
  return {
    kind: 'RUN_EVIDENCE',
    result: verified.runs.some(run => run.evidence.result === 'FAILED') ? 'FAILED' : 'PASSED',
  }
}

function matchesManifestHash(manifest: string, expected: string) {
  try {
    return hashCanonical(JSON.parse(manifest)) === expected
  } catch {
    return false
  }
}

const frozenCapsule = z.object({
  preparedCapsuleId: z.string(),
  capsuleHash: z.string(),
  manifestHash: z.string(),
  materializationId: z.string(),
  scenarioRevisionId: z.string(),
  scenarioContentHash: z.string(),
})
type Frozen = z.infer<typeof frozenCapsule>
type CurrentJourney = Parameters<typeof matchesInitialPreparedScenarios>[0]
type SelectedPreparation = {
  ids: readonly string[]
  frozen?: readonly Frozen[]
  predecessorExecutionCycleId?: string | null
}
type Preparation = SelectedPreparation | { journey: CurrentJourney }
type SealedSelection = {
  preparedCapsulesJson: string
  preparedCapsulesHash: string
  predecessorExecutionCycleId: string | null
}
function sealedSelection(source: SealedSelection): Preparation {
  try {
    const raw: unknown = JSON.parse(source.preparedCapsulesJson)
    if (hashCanonical(raw) === source.preparedCapsulesHash) {
      const frozen = z.array(frozenCapsule).parse(raw)
      return {
        ids: frozen.map(c => c.preparedCapsuleId),
        frozen,
        predecessorExecutionCycleId: source.predecessorExecutionCycleId,
      }
    }
  } catch {
    /* An unreadable selection cannot meet a required stage. */
  }
  return { ids: [] }
}
async function verifiedSelection(scope: Scope, selection: SelectedPreparation, tx: Db) {
  try {
    await assertVerifiedPreparedIntent(scope, selection, tx)
    return true
  } catch (error) {
    if (!(error instanceof ServiceError && error.code === 'CONFLICT')) throw error
    return false
  }
}

async function readiness(scope: Scope, selection: Preparation, tx: Db): Promise<Input> {
  const rows = await tx.qualityJourneyPreparedRuntimeCapsule.findMany({
    where: {
      journeyId: scope.journeyId,
      targetProjectId: scope.targetProjectId,
      status: 'PREPARED',
      ...('ids' in selection ? { id: { in: [...selection.ids] } } : { cycleId: selection.journey.activeCycleId }),
    },
    select: {
      id: true,
      capsuleHash: true,
      materializationId: true,
      cycleId: true,
      manifestJson: true,
      manifestHash: true,
      materialization: {
        select: {
          targetProjectId: true,
          journeyId: true,
          cycleId: true,
          status: true,
          scenarioContentHash: true,
          decisionHash: true,
          scenarioRevision: { select: { scenarioRevisionId: true, contentHash: true, portfolioRevisionId: true } },
          decision: {
            select: {
              id: true,
              decision: true,
              contentHash: true,
              scenarioRevisionId: true,
              portfolioRevisionId: true,
            },
          },
          portfolioRevision: { select: { id: true, targetProjectId: true, journeyId: true } },
        },
      },
    },
  })
  const prepared =
    rows.length > 0 &&
    (!('ids' in selection) || rows.length === selection.ids.length) &&
    rows.every(row => {
      const material = row.materialization
      const decision = material.decision
      const scenario = material.scenarioRevision
      const portfolio = material.portfolioRevision
      if ('ids' in selection && selection.frozen) {
        const source = selection.frozen.find(item => item.preparedCapsuleId === row.id)
        if (
          !source ||
          source.capsuleHash !== row.capsuleHash ||
          source.manifestHash !== row.manifestHash ||
          source.materializationId !== row.materializationId ||
          source.scenarioRevisionId !== scenario.scenarioRevisionId ||
          source.scenarioContentHash !== scenario.contentHash
        )
          return false
      }
      return (
        material.status === 'MATERIALIZED' &&
        material.targetProjectId === scope.targetProjectId &&
        material.journeyId === scope.journeyId &&
        material.cycleId === row.cycleId &&
        portfolio.targetProjectId === scope.targetProjectId &&
        portfolio.journeyId === scope.journeyId &&
        portfolio.id === scenario.portfolioRevisionId &&
        decision.scenarioRevisionId === scenario.scenarioRevisionId &&
        decision.portfolioRevisionId === scenario.portfolioRevisionId &&
        decision.decision === 'APPROVED' &&
        decision.contentHash === material.decisionHash &&
        scenario.contentHash === material.scenarioContentHash &&
        matchesManifestHash(row.manifestJson, row.manifestHash)
      )
    })
  const authentic =
    prepared && (await verifiedSelection(scope, 'ids' in selection ? selection : { ids: rows.map(row => row.id) }, tx))
  const complete =
    authentic &&
    (!('journey' in selection) ||
      (await matchesInitialPreparedScenarios(
        selection.journey,
        rows.map(row => row.materialization.scenarioRevision.scenarioRevisionId),
        tx,
      )))
  return { kind: 'READINESS', prepared: complete }
}

export async function assertExecutionStageReady(scope: Scope, source: SelectedPreparation | SealedSelection, tx: Db) {
  await assertVerifiedPreparedIntent(scope, source, tx)
  const version = await pin(scope, 'BEFORE_EXECUTION', tx)
  if (version?.definition.behavior.mode !== 'REQUIRE_READY') return
  const result = evaluation(version, await readiness(scope, 'ids' in source ? source : sealedSelection(source), tx))
  if (result.blocked)
    throw new ServiceError(
      'The required stage “' +
        version.definition.title +
        '” needs verified approved preparation for every selected check.',
      'CONFLICT',
    )
}

export async function assertClosureStageReady(scope: Scope, verified: TriageInput, tx: Db) {
  const version = await pin(scope, 'AFTER_RESULTS', tx)
  if (version?.definition.behavior.mode !== 'REQUIRE_READY') return
  if (
    verified.targetProjectId !== scope.targetProjectId ||
    verified.journeyId !== scope.journeyId ||
    evaluation(version, await results(verified, tx, true)).blocked
  )
    throw new ServiceError(
      'The required stage “' +
        version.definition.title +
        '” needs valid passing evidence for every run before closure.',
      'CONFLICT',
    )
}

export async function readJourneyStageGateInTransaction(
  scope: Scope & { executionCycleId?: string },
  point: Point,
  tx: Db,
) {
  const version = await pin(scope, point, tx)
  if (!version) return null
  const journey = await tx.qualityJourney.findFirstOrThrow({
    where: { id: scope.journeyId, targetProjectId: scope.targetProjectId },
    select: { id: true, targetProjectId: true, activeScenarioPortfolioRevisionId: true, activeCycleId: true },
  })
  const cycles = await tx.qualityJourneyExecutionCycle.findMany({
    where: {
      journeyId: scope.journeyId,
      targetProjectId: scope.targetProjectId,
      ...(scope.executionCycleId ? { id: scope.executionCycleId } : { cycleId: journey.activeCycleId }),
    },
    select: { id: true, preparedCapsulesJson: true, preparedCapsulesHash: true, predecessorExecutionCycleId: true },
    take: 2,
  })
  if (point === 'BEFORE_EXECUTION') {
    const selection =
      cycles.length === 1
        ? sealedSelection(cycles[0])
        : cycles.length || scope.executionCycleId
          ? { ids: [] }
          : { journey }
    return evaluation(version, await readiness(scope, selection, tx))
  }
  let input: Input = { kind: 'RUN_EVIDENCE', result: 'UNAVAILABLE' }
  if (cycles.length === 1) {
    try {
      const evidence = await compileQualityJourneyTriageInput(
        { journeyId: scope.journeyId, targetProjectId: scope.targetProjectId, executionCycleId: cycles[0].id },
        tx,
      )
      input = await results(evidence, tx, version.definition.behavior.mode === 'REQUIRE_READY')
    } catch (error) {
      if (!(error instanceof SyntaxError || (error instanceof ServiceError && error.code === 'CONFLICT'))) throw error
    }
  }
  return evaluation(version, input)
}
export function readJourneyStageGate(
  scope: Scope & { executionCycleId?: string },
  point: Point,
  client: PrismaClient = prisma,
) {
  return client.$transaction(tx => readJourneyStageGateInTransaction(scope, point, tx))
}

/** Advisory input carries verified aggregate results and a digest of their provenance. */
export function readJourneyStageAdvisoryContext(
  scope: Scope & { executionCycleId: string },
  client: PrismaClient = prisma,
) {
  return client.$transaction(async tx => {
    const journey = await tx.qualityJourney.findFirst({
      where: { id: scope.journeyId, targetProjectId: scope.targetProjectId },
      select: {
        activeCycleId: true,
        stage: true,
        managedWorkerProvider: true,
        managedWorkerModel: true,
        managedChatGptAccountKey: true,
      },
    })
    if (!journey || !['TRIAGE', 'REPORT_REVIEW', 'CLOSED'].includes(journey.stage))
      throw new ServiceError('Open Results for this Journey to request an advisory review.', 'CONFLICT')
    const latest = await tx.qualityJourneyExecutionCycle.findFirst({
      where: { journeyId: scope.journeyId, targetProjectId: scope.targetProjectId, cycleId: journey.activeCycleId },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      select: { id: true },
    })
    if (latest?.id !== scope.executionCycleId)
      throw new ServiceError('Results changed. Reopen the current run cycle before reviewing.', 'CONFLICT')
    const version = await pin(scope, 'AFTER_RESULTS', tx)
    if (!version) throw new ServiceError('No post-results stage is bound to this Journey.', 'CONFLICT')
    const evidence = await compileQualityJourneyTriageInput(scope, tx)
    const input = await results(evidence, tx, true)
    if (input.kind !== 'RUN_EVIDENCE' || input.result === 'UNAVAILABLE')
      throw new ServiceError('Review requires the exact sealed reports for this run cycle.', 'CONFLICT')
    const aggregate = {
      result: input.result,
      passed: evidence.runs.filter(run => run.evidence.result === 'PASSED').length,
      failed: evidence.runs.filter(run => run.evidence.result === 'FAILED').length,
    }
    const context = hashCanonical({
      scope,
      stageVersionId: version.id,
      definitionHash: version.definitionHash,
      evidence: evidence.runs.map(run => run.evidence),
    })
    return { context, aggregate, stageVersionId: version.id, ...journey }
  })
}
