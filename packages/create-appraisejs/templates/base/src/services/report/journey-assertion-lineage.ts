import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'

import prisma from '@/config/db-config'
import { readNativeFailureObservation } from '@/lib/runtime-capsule/native-report'
import { approvedStepAt } from '@/lib/quality-journey/approved-step-mapping'
import { preparedRuntimeCapsuleSchema } from '@/lib/quality-journey/automation-contracts'
import { readApprovedScenario } from '@/services/coordinator/prepared-scenario-approval'
import { readNativeJourneyEvidence } from '@/services/engine-native/native-journey-evidence'
import { verifyNativeQualificationReceipt } from '@/services/engine-native/qualification-history'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import {
  hashRuntimeCapsuleBytes,
  hashRuntimeCapsuleValue,
  parseCanonicalRuntimeCapsuleManifest,
} from '@/lib/runtime-capsule/contracts'
import {
  reconcileFrozenJourneyReport,
  validateFrozenJourneySelection,
  type FrozenJourneySelection,
} from '@/lib/test-run/matching'
import { getStepKeywordEnum, parseCucumberReportText } from '@/lib/test-run/report-parser'
import { journeyReportSealInclude, matches, readReportSeal } from '@/services/test-run/journey-report-seal'
import { ServiceError } from '@/services/shared/errors'
import { TestRunArtifactAccessService } from '@/services/test-run/test-run-artifact-access-service'

const hash = hashRuntimeCapsuleValue
const identity = z.string().min(1)
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const stepReference = z.object({ id: identity, version: identity })
const memberSchema = z.object({
  testCaseId: identity,
  suiteId: identity,
  nativeTarget: z.enum(['playwright', 'selenium']).optional(),
  preparedCapsuleId: identity,
  capsuleHash: digest,
  manifestHash: digest,
  materializationId: identity,
  scenarioRevisionId: identity,
  scenarioContentHash: digest,
  manifestJson: z.string(),
})
const frozenSnapshotSchema = z.object({
  journey: z.union([z.object({ members: z.array(memberSchema).min(2) }), memberSchema]),
  selection: z
    .array(
      z.object({
        suite: z.object({ id: identity }),
        testCase: z.object({
          id: identity,
          steps: z
            .array(
              z.object({
                id: identity.optional(),
                order: z.number().int().nonnegative(),
                gherkinStep: z.string(),
                invocation: z.object({ step: stepReference }),
              }),
            )
            .min(1)
            .max(128),
        }),
      }),
    )
    .min(1),
})

const preparedManifestSchema = z.object({
  materializationId: identity,
  sourceScenarioRevisionId: identity,
  sourceScenarioContentHash: digest,
  testCaseId: identity,
  suiteId: identity,
  steps: z
    .array(z.object({ stepId: identity, definition: stepReference }))
    .min(1)
    .max(128),
})

type Scope = { reportId: string; reportStepId: string; targetProjectId: string }

const historicalRunEvidence = {
  ...journeyReportSealInclude,
  engineNativeQualification: { select: { id: true } },
  testCases: { select: { id: true, testRunId: true, testCaseId: true, testSuiteId: true } },
} as const

async function loadReportStep(client: PrismaClient, scope: Scope) {
  return client.report.findFirst({
    where: {
      id: scope.reportId,
      targetProjectId: scope.targetProjectId,
      testRun: { targetProjectId: scope.targetProjectId },
    },
    include: {
      testRun: { include: historicalRunEvidence },
      testCases: {
        where: { reportScenario: { steps: { some: { id: scope.reportStepId } } } },
        include: {
          reportScenario: {
            include: {
              reportFeature: { select: { reportId: true, uri: true } },
              steps: { where: { id: scope.reportStepId } },
            },
          },
        },
        take: 2,
      },
    },
  })
}

type HistoricalReport = NonNullable<Awaited<ReturnType<typeof loadReportStep>>>
type HistoricalRun = HistoricalReport['testRun']
type FrozenSnapshot = {
  journey: z.infer<typeof memberSchema>
  selection: z.infer<typeof frozenSnapshotSchema>['selection'][number]
}
type ScenarioScope = { testCaseId?: string; scenarioRevisionId?: string }

type ReadArtifacts = Pick<TestRunArtifactAccessService, 'readBytes'>
async function readSealedReport(
  access: ReadArtifacts,
  run: HistoricalRun,
  sealedReport: NonNullable<ReturnType<typeof readReportSeal>>['report'],
) {
  const { bytes } = await access.readBytes({
    runId: run.runId,
    kind: 'report',
    storedPath: run.reportPath,
    expectedTargetProjectId: run.targetProjectId,
    expectedTestRunId: run.id,
  })
  if (bytes.length !== sealedReport.size || hashRuntimeCapsuleBytes(bytes) !== sealedReport.contentHash) return null
  const text = bytes.toString('utf8')
  return {
    ...parseCucumberReportText(text),
    nativeEvidence: (JSON.parse(text) as Array<{ appraiseNative?: unknown }>)[0]?.appraiseNative,
  }
}

type ParsedReport = NonNullable<Awaited<ReturnType<typeof readSealedReport>>>

function readSelectedStep(report: HistoricalReport) {
  if (report.testCases.length !== 1) return null
  const { reportScenario, testRunTestCaseId, testCaseId } = report.testCases[0]
  if (reportScenario?.reportFeature.reportId !== report.id) return null
  const step = reportScenario.steps[0]
  if (!step || step.hidden) return null
  return { reportScenario, step, testRunTestCaseId, testCaseId }
}

function readExecutedScenario(
  parsed: ParsedReport,
  selection: FrozenJourneySelection,
  testCaseId: string,
  selected?: NonNullable<ReturnType<typeof readSelectedStep>>,
) {
  const actualScenarios = parsed.features.flatMap(feature =>
    feature.scenarios.map(scenario => ({
      scenario,
      uri: feature.uri,
      scenarioTags: scenario.tags.map(tag => tag.name),
    })),
  )
  const matched = reconcileFrozenJourneyReport(selection, actualScenarios)
  if (!matched.ok) return null
  const caseIndex = matched.matches.findIndex(
    ({ link }) => link.testCaseId === testCaseId && (!selected || link.id === selected.testRunTestCaseId),
  )
  const actual = actualScenarios[caseIndex]
  if (!selected) return actual?.scenario
  if (!actual || actual.uri !== selected.reportScenario.reportFeature.uri) return null
  return actual.scenario.cucumberId === selected.reportScenario.cucumberId ? actual.scenario : null
}

function readObservedStepIndex(
  executed: ParsedReport['features'][number]['scenarios'][number]['steps'],
  selectedStep: NonNullable<ReturnType<typeof readSelectedStep>>['step'],
) {
  const index = executed.findIndex(step => step.order === selectedStep.order)
  const observed = executed[index]
  if (!observed || observed.status.toUpperCase() !== selectedStep.status) return null
  return matches(selectedStep, {
    line: observed.line,
    keyword: getStepKeywordEnum(observed.keyword),
    name: observed.name,
    hidden: observed.hidden,
  })
    ? index
    : null
}

function matchesExecutedSteps(
  executed: ParsedReport['features'][number]['scenarios'][number]['steps'],
  frozen: FrozenSnapshot,
) {
  const authored = frozen.selection.testCase.steps.toSorted((a, b) => a.order - b.order)
  if (authored.length !== executed.length || new Set(authored.map(step => step.order)).size !== authored.length)
    return false
  return executed.every((step, i) => !step.hidden && `${step.keyword} ${step.name}` === authored[i].gherkinStep)
}

async function loadPreparedScenario(client: PrismaClient, preparedCapsuleId: string, targetProjectId: string) {
  return client.qualityJourneyPreparedRuntimeCapsule.findFirst({
    where: { id: preparedCapsuleId, targetProjectId },
    include: { materialization: { include: { scenarioRevision: true, portfolioRevision: true, decision: true } } },
  })
}

type Prepared = NonNullable<Awaited<ReturnType<typeof loadPreparedScenario>>>
type Seal = NonNullable<ReturnType<typeof readReportSeal>>

function verifyPreparedIdentity(
  prepared: Prepared,
  frozen: FrozenSnapshot,
  seal: { cycle: { targetProjectId: string; journeyId: string } },
) {
  const { journey } = frozen
  const { materialization } = prepared
  const scope = { targetProjectId: seal.cycle.targetProjectId, journeyId: seal.cycle.journeyId }
  if (
    !matches(prepared, {
      ...scope,
      materializationId: journey.materializationId,
      capsuleHash: journey.capsuleHash,
      manifestHash: journey.manifestHash,
      manifestJson: journey.manifestJson,
    })
  )
    return false
  const identity = preparedRuntimeCapsuleSchema.parse({
    schemaVersion: 'appraise.quality-journey/v1',
    ...scope,
    capsuleId: prepared.id,
    cycleId: prepared.cycleId,
    materializationId: prepared.materializationId,
    inputHash: prepared.inputHash,
    manifestHash: prepared.manifestHash,
    status: prepared.status,
  })
  return (
    hash(identity) === prepared.capsuleHash &&
    matches(materialization, {
      ...scope,
      cycleId: prepared.cycleId,
      status: 'MATERIALIZED',
      scenarioRevisionId: journey.scenarioRevisionId,
      scenarioContentHash: journey.scenarioContentHash,
    })
  )
}

function readPreparedSteps(prepared: Prepared, frozen: FrozenSnapshot) {
  const { journey } = frozen
  const { suite, testCase } = frozen.selection
  const manifest = preparedManifestSchema.parse(JSON.parse(prepared.manifestJson))
  if (
    !matches(manifest, {
      materializationId: prepared.materializationId,
      sourceScenarioRevisionId: journey.scenarioRevisionId,
      sourceScenarioContentHash: journey.scenarioContentHash,
      testCaseId: testCase.id,
      suiteId: suite.id,
    })
  )
    return null
  const authored = testCase.steps.toSorted((a, b) => a.order - b.order)
  if (manifest.steps.length !== authored.length) return null
  if (manifest.steps.some((step, i) => !matches(authored[i].invocation.step, step.definition))) return null
  return manifest.steps.map(step => step.stepId)
}

function readFrozenExecution(run: HistoricalRun, seal: Seal, scope: ScenarioScope) {
  const selection = validateFrozenJourneySelection(run)
  if (!selection.ok) return null
  const manifest = parseCanonicalRuntimeCapsuleManifest(seal.capsule.manifestJson)
  if (manifest.source.kind !== 'AUTHORED_TEST_SNAPSHOT') return null
  const snapshot = frozenSnapshotSchema.parse(manifest.source.snapshot)
  const members = 'members' in snapshot.journey ? snapshot.journey.members : [snapshot.journey]
  const candidates = members.filter(
    item =>
      (scope.testCaseId === undefined || item.testCaseId === scope.testCaseId) &&
      (scope.scenarioRevisionId === undefined || item.scenarioRevisionId === scope.scenarioRevisionId),
  )
  if (candidates.length !== 1) return null
  const journey = candidates[0]
  const selected = snapshot.selection.find(
    item => item.testCase.id === journey.testCaseId && item.suite.id === journey.suiteId,
  )
  const scenario = seal.scenarios?.find(
    item =>
      item.testCaseId === journey.testCaseId &&
      item.preparedCapsuleId === journey.preparedCapsuleId &&
      item.scenarioRevisionId === journey.scenarioRevisionId,
  )
  if (!selected || !scenario || (scenario.result !== 'PASSED' && scenario.result !== 'FAILED')) return null
  const frozen = { journey, selection: selected }
  const nativeScript =
    frozen.journey.nativeTarget &&
    manifest.files.find(f => f.role === 'native-script' && f.path === `appraise.${frozen.journey.nativeTarget}.cjs`)
  return {
    selection: selection.selection,
    result: scenario.result,
    frozen,
    nativeScriptHash: nativeScript?.hash,
    commandReceiptHash: manifest.commandReceipt.hash,
  }
}

function verifyExecutedStep(
  parsed: ParsedReport,
  snapshot: NonNullable<ReturnType<typeof readFrozenExecution>>,
  selected: NonNullable<ReturnType<typeof readSelectedStep>>,
) {
  const executed = readExecutedScenario(parsed, snapshot.selection, snapshot.frozen.journey.testCaseId, selected)
  if (!executed || !matchesExecutedSteps(executed.steps, snapshot.frozen)) return null
  if (
    snapshot.result === 'PASSED' &&
    [...executed.steps, ...executed.hooks].some(step => step.status.toUpperCase() !== 'PASSED')
  )
    return null
  const stepIndex = readObservedStepIndex(executed.steps, selected.step)
  return stepIndex === null ? null : { stepIndex, observed: executed.steps[stepIndex]! }
}

async function readExecutedStep(
  report: HistoricalReport,
  selected: NonNullable<ReturnType<typeof readSelectedStep>>,
  access: ReadArtifacts,
) {
  const run = report.testRun
  if (run.status !== 'COMPLETED') return { status: 'incomplete' } as const
  if (!run.reportPath) return { status: 'missing' } as const
  if (!run.qualityJourneyExecutionEvidence || !run.runtimeCapsule || !run.runtimeCapsuleExecutionAttempt)
    return { status: 'incomplete' } as const
  try {
    const seal = readReportSeal(run)
    if (!seal) return { status: 'stale' } as const
    const snapshot = readFrozenExecution(run, seal, selected)
    if (!snapshot) return { status: 'stale' } as const
    const parsed = await readSealedReport(access, run, seal.report)
    if (!parsed) return { status: 'stale' } as const
    const verified = verifyExecutedStep(parsed, snapshot, selected)
    if (!verified) return { status: 'stale' } as const
    return {
      status: 'verified',
      seal,
      frozen: snapshot.frozen,
      ...verified,
      nativeEvidence: parsed.nativeEvidence,
      nativeScriptHash: snapshot.nativeScriptHash,
      commandReceiptHash: snapshot.commandReceiptHash,
    } as const
  } catch (error) {
    if (error instanceof ServiceError && error.code === 'NOT_FOUND') return { status: 'missing' } as const
    return { status: 'stale' } as const
  }
}

function readMappedApproval(prepared: Prepared, frozen: FrozenSnapshot, stepIndex: number) {
  const approval = readApprovedScenario(prepared)
  const mapping = readPreparedSteps(prepared, frozen)
  if (!approval || !mapping) return null
  const step = approvedStepAt(approval.exact.behavioralIntent.steps, mapping, stepIndex)
  return step && { ...approval, step }
}

async function readVerifiedLineage(report: HistoricalReport, client: PrismaClient, access: ReadArtifacts) {
  const selected = readSelectedStep(report)
  if (selected?.step.status !== 'FAILED') return null
  const failure = await readExecutedStep(report, selected, access)
  if (failure.status !== 'verified') return null
  const { seal, frozen, stepIndex } = failure

  const prepared = await loadPreparedScenario(client, frozen.journey.preparedCapsuleId, seal.cycle.targetProjectId)
  if (!prepared || !verifyPreparedIdentity(prepared, frozen, seal)) return null
  const approval = readMappedApproval(prepared, frozen, stepIndex)
  if (!approval) return null
  const nativeObservation =
    frozen.journey.nativeTarget &&
    failure.nativeScriptHash &&
    report.testRun.runtimeCapsuleExecutionAttempt?.receiptHash === failure.commandReceiptHash
      ? readNativeFailureObservation(failure.nativeEvidence, {
          runId: report.testRun.runId,
          testRunId: report.testRun.id,
          attemptId: seal.attemptId,
          receiptHash: failure.commandReceiptHash,
          target: frozen.journey.nativeTarget,
          sourceHash: failure.nativeScriptHash,
          scenarioRevisionId: approval.exact.scenarioRevisionId,
          scenarioContentHash: frozen.journey.scenarioContentHash,
          stepIndex,
          approvedStepId: approval.step.stepId,
          selectedStepId: frozen.selection.testCase.steps[stepIndex]?.id ?? '',
        })
      : undefined
  return {
    scenarioTitle: approval.exact.behavioralIntent.title,
    scenarioRevisionId: approval.exact.scenarioRevisionId,
    portfolioRevision: approval.portfolio.revision,
    approvalId: approval.decision.id,
    approvedAt: approval.decision.createdAt,
    attemptId: seal.attemptId,
    evidenceReceiptId: seal.receiptId,
    receiptHash: seal.receiptHash,
    reportHash: seal.report.contentHash,
    testRunId: report.testRun.id,
    ...(report.testRun.testCases.length > 1 ? { grouped: true } : {}),
    journeyId: seal.cycle.journeyId,
    executionCycleId: seal.cycle.id,
    definition: frozen.selection.testCase.steps.toSorted((a, b) => a.order - b.order)[stepIndex].invocation.step,
    observedError: failure.observed.errorMessage?.slice(0, 1000),
    ...(nativeObservation ? { nativeObservation } : {}),
    step: approval.step,
  }
}

/** The exact linked step and its receipt remain the authority as retained files age or are removed. */
export async function readReportAssertionObservation(
  scope: Scope,
  client: PrismaClient = prisma,
  access: ReadArtifacts = new TestRunArtifactAccessService(client),
) {
  const report = await loadReportStep(client, scope)
  const selected = report && readSelectedStep(report)
  if (!report || !selected) return null
  const evidence = await readExecutedStep(report, selected, access)
  if (evidence.status !== 'verified') return { state: evidence.status } as const
  const prepared = await loadPreparedScenario(client, evidence.frozen.journey.preparedCapsuleId, scope.targetProjectId)
  if (
    !prepared ||
    !verifyPreparedIdentity(prepared, evidence.frozen, evidence.seal) ||
    !readMappedApproval(prepared, evidence.frozen, evidence.stepIndex)
  )
    return { state: 'stale' } as const
  if (selected.step.status === 'FAILED') return { state: 'observed_failed' } as const
  if (selected.step.status === 'PASSED') return { state: 'observed_passed' } as const
  return { state: 'incomplete' } as const
}

/** Resolve the failed step against its own attempt. This path never reads the active Journey revision or writes state. */
export async function readReportJourneyAssertion(
  scope: Scope,
  client: PrismaClient = prisma,
  access: ReadArtifacts = new TestRunArtifactAccessService(client),
) {
  const report = await loadReportStep(client, scope)
  if (!report || report.testRun.result !== 'FAILED') return null
  try {
    if (report.testRun.engineNativeQualification) return await readNativeReportFailureLineage(report, client)
    return await readVerifiedLineage(report, client, access)
  } catch (error) {
    // An old report may outlive its capsule bytes or contain an unreadable retained projection.
    if (error instanceof Error) return null
    throw error
  }
}

/** Verify a native failed report step against the exact retained run and approved mapping.
 * A report projection is not itself authority to rerun. */
async function readNativeReportFailureLineage(report: HistoricalReport, client: PrismaClient) {
  const selected = readSelectedStep(report)
  if (!selected || selected.step.status !== 'FAILED') return null
  const { targetProjectId, id: testRunId } = report.testRun
  const review = await readNativeHistoricalRunApproval(
    {
      targetProjectId,
      testRunId,
      testCaseId: selected.testCaseId,
      requiredResult: 'FAILED',
    },
    client,
  )
  if (!review) return null
  const native = await client.engineNativeQualificationReceipt.findUniqueOrThrow({ where: { id: review.attemptId } })
  const artifact = await new EngineNativeArtifactRepository(client).readHistorical({
    projectId: targetProjectId,
    engine: native.engine as 'playwright' | 'selenium',
    artifactHash: native.artifactHash,
  })
  const result = verifyNativeQualificationReceipt(native, artifact)
  const mapping = artifact.artifact.stepMappings.filter(m => m.caseId === selected.testCaseId)
  const caseResult = result.cases.find(c => c.caseId === selected.testCaseId)
  const index = mapping.findIndex(m => selected.step.matchLocation === 'native:' + m.stepId)
  if (
    index < 0 ||
    selected.step.order !== index + 1 ||
    selected.step.name !== mapping[index].action.id ||
    selected.reportScenario.cucumberId !== selected.testCaseId ||
    selected.reportScenario.reportFeature.uri !== 'native:' + artifact.artifactHash ||
    caseResult?.steps[index]?.stepId !== mapping[index].stepId ||
    caseResult.steps[index].status !== 'failed'
  )
    return null
  const prepared = await loadPreparedScenario(client, review.preparedCapsuleId, targetProjectId)
  const approval = prepared && readApprovedScenario(prepared)
  if (!prepared || !approval) return null
  const manifest = preparedManifestSchema.parse(JSON.parse(prepared.manifestJson))
  const step = approvedStepAt(
    approval.exact.behavioralIntent.steps,
    manifest.steps.map(s => s.stepId),
    index,
  )
  if (!step || !native.reportHash) return null
  return {
    scenarioTitle: review.scenarioTitle,
    scenarioRevisionId: review.scenarioRevisionId,
    portfolioRevision: review.portfolioRevision,
    approvalId: review.approvalId,
    approvedAt: approval.decision.createdAt,
    attemptId: review.attemptId,
    evidenceReceiptId: review.receiptId,
    receiptHash: review.receiptHash,
    reportHash: native.reportHash,
    testRunId,
    journeyId: review.journeyId,
    executionCycleId: review.sourceCycleId,
    definition: mapping[index].action,
    observedError: 'Native assertion failed.',
    grouped: false as const,
    nativeObservation: undefined,
    step,
  }
}

/** Native history is verified from retained engine bytes, the sealed result
 * graph and the consumed Journey selection, never a fabricated Cucumber capsule. */
async function readNativeHistoricalRunApproval(
  scope: ScenarioScope & { testRunId: string; targetProjectId: string; requiredResult?: 'PASSED' | 'FAILED' },
  client: PrismaClient,
) {
  const run = await client.testRun.findFirst({
    where: { id: scope.testRunId, targetProjectId: scope.targetProjectId, intent: 'QUALITY_JOURNEY' },
    include: {
      engineNativeQualification: true,
      qualityJourneyExecutionEvidence: true,
      qualityJourneyExecutionBinding: { include: { executionCycle: true } },
      testCases: true,
    },
  })
  const native = run?.engineNativeQualification
  const owner = run?.qualityJourneyExecutionBinding
  const cycle = owner?.executionCycle
  const receipt = run?.qualityJourneyExecutionEvidence
  if (
    !run ||
    !native ||
    !owner ||
    !cycle ||
    !receipt ||
    cycle.status !== 'COMPLETED' ||
    run.status !== 'COMPLETED' ||
    !['PASSED', 'FAILED'].includes(run.result) ||
    (scope.requiredResult && run.result !== scope.requiredResult) ||
    native.status !== 'COMPLETED' ||
    !['playwright', 'selenium'].includes(native.engine) ||
    !native.receiptHash ||
    run.testCases.length !== 1 ||
    (scope.testCaseId && scope.testCaseId !== native.caseId)
  )
    return null
  const checked = await readNativeJourneyEvidence(client, run.id, cycle.id)
  if (
    checked.receipt.id !== receipt.id ||
    checked.receipt.evidenceJson !== receipt.evidenceJson ||
    checked.receipt.receiptHash !== receipt.receiptHash ||
    checked.receipt.runtimeBytesHash !== receipt.runtimeBytesHash ||
    checked.evidence.evidenceHealth !== 'valid'
  )
    return null
  const frozenRows = z
    .array(
      memberSchema.extend({
        retainedNativeSource: z
          .object({
            bindingId: identity,
            artifactHash: digest,
            environmentHash: digest,
            approvalHash: digest,
            policyScope: z.string().optional(),
            tlsTrustHash: digest.optional(),
          })
          .optional(),
      }),
    )
    .parse(JSON.parse(cycle.preparedCapsulesJson))
  const frozen = frozenRows.find(item => item.preparedCapsuleId === owner.preparedCapsuleId)
  const retained = frozen?.retainedNativeSource
  if (
    !frozen ||
    !retained ||
    frozen.nativeTarget !== native.engine ||
    retained.artifactHash !== native.artifactHash ||
    frozen.testCaseId !== native.caseId ||
    (scope.scenarioRevisionId && frozen.scenarioRevisionId !== scope.scenarioRevisionId) ||
    frozenRows.filter(item => item.scenarioRevisionId === frozen.scenarioRevisionId).length !== 1
  )
    return null
  const prepared = await loadPreparedScenario(client, frozen.preparedCapsuleId, scope.targetProjectId)
  if (
    !prepared ||
    !verifyPreparedIdentity(
      prepared,
      { journey: frozen, selection: { suite: { id: frozen.suiteId }, testCase: { id: frozen.testCaseId, steps: [] } } },
      { cycle },
    )
  )
    return null
  const approval = readApprovedScenario(prepared)
  const manifest = preparedManifestSchema.parse(JSON.parse(prepared.manifestJson))
  const artifact = await new EngineNativeArtifactRepository(client).readHistorical({
    projectId: scope.targetProjectId,
    engine: native.engine as 'playwright' | 'selenium',
    artifactHash: native.artifactHash,
  })
  if (
    !approval ||
    artifact.artifact.cases.length !== 1 ||
    artifact.artifact.cases[0].caseId !== frozen.testCaseId ||
    artifact.artifact.cases[0].scenarioRevisionId !== frozen.scenarioRevisionId ||
    manifest.steps.length !== artifact.artifact.stepMappings.length ||
    manifest.steps.some((step, i) => !matches(artifact.artifact.stepMappings[i].action, step.definition))
  )
    return null
  return {
    journeyId: cycle.journeyId,
    cycleId: cycle.cycleId,
    sourceCycleId: cycle.id,
    scenarioRevisionId: frozen.scenarioRevisionId,
    testCaseId: frozen.testCaseId,
    result: run.result as 'PASSED' | 'FAILED',
    scenarioContentHash: frozen.scenarioContentHash,
    nativeTarget: frozen.nativeTarget,
    preparedCapsuleId: prepared.id,
    attemptId: native.id,
    scenarioTitle: approval.exact.behavioralIntent.title,
    steps: approval.exact.behavioralIntent.steps,
    portfolioRevision: approval.portfolio.revision,
    approvalId: approval.decision.id,
    receiptId: receipt.id,
    receiptHash: receipt.receiptHash,
    environmentId: cycle.environmentId,
    environmentSnapshotHash: cycle.environmentSnapshotHash,
    targetFingerprint: cycle.targetFingerprint,
    browserEngine: cycle.browserEngine,
  }
}

/** Verify a run's retained approval and sealed report before offering that exact check again. */
export async function readHistoricalRunApproval(
  scope: ScenarioScope & { testRunId: string; targetProjectId: string; requiredResult?: 'PASSED' | 'FAILED' },
  client: PrismaClient = prisma,
  access: ReadArtifacts = new TestRunArtifactAccessService(client),
) {
  const run = await client.testRun.findFirst({
    where: { id: scope.testRunId, targetProjectId: scope.targetProjectId, intent: 'QUALITY_JOURNEY' },
    include: historicalRunEvidence,
  })
  if (!run) return null
  try {
    if (run.engineNativeQualification) return await readNativeHistoricalRunApproval(scope, client)
    const seal = readReportSeal(run)
    if (!seal || seal.cycle.status !== 'COMPLETED') return null
    const execution = readFrozenExecution(run, seal, scope)
    if (!execution || (scope.requiredResult && execution.result !== scope.requiredResult)) return null
    const parsed = await readSealedReport(access, run, seal.report)
    const scenario = parsed && readExecutedScenario(parsed, execution.selection, execution.frozen.journey.testCaseId)
    if (!scenario || !matchesExecutedSteps(scenario.steps, execution.frozen)) return null
    if (
      execution.result === 'PASSED' &&
      [...scenario.steps, ...scenario.hooks].some(step => step.status.toUpperCase() !== 'PASSED')
    )
      return null
    if (
      execution.result === 'FAILED' &&
      (scope.requiredResult || execution.selection.expectedCases.length > 1) &&
      ![...scenario.steps, ...scenario.hooks].some(step => step.status.toUpperCase() === 'FAILED')
    )
      return null
    const frozenJourney = execution.frozen.journey
    const prepared = await loadPreparedScenario(client, frozenJourney.preparedCapsuleId, scope.targetProjectId)
    if (!prepared || !verifyPreparedIdentity(prepared, execution.frozen, seal)) return null
    const approval = readMappedApproval(prepared, execution.frozen, 0)
    if (!approval) return null
    // The lower-level rerun API selects by revision. Refuse a revision that would select a sibling capsule too.
    const siblings = z
      .array(z.object({ scenarioRevisionId: identity }))
      .parse(JSON.parse(seal.cycle.preparedCapsulesJson))
    if (siblings.filter(item => item.scenarioRevisionId === frozenJourney.scenarioRevisionId).length !== 1) return null
    return {
      journeyId: seal.cycle.journeyId,
      cycleId: seal.cycle.cycleId,
      sourceCycleId: seal.cycle.id,
      scenarioRevisionId: frozenJourney.scenarioRevisionId,
      testCaseId: frozenJourney.testCaseId,
      result: execution.result,
      scenarioContentHash: frozenJourney.scenarioContentHash,
      nativeTarget: frozenJourney.nativeTarget,
      preparedCapsuleId: prepared.id,
      attemptId: seal.attemptId,
      scenarioTitle: approval.exact.behavioralIntent.title,
      steps: approval.exact.behavioralIntent.steps,
      portfolioRevision: approval.portfolio.revision,
      approvalId: approval.decision.id,
      receiptId: seal.receiptId,
      receiptHash: run.qualityJourneyExecutionEvidence!.receiptHash,
      environmentId: seal.cycle.environmentId,
      environmentSnapshotHash: seal.cycle.environmentSnapshotHash,
      targetFingerprint: seal.cycle.targetFingerprint,
      browserEngine: seal.cycle.browserEngine,
    }
  } catch (error) {
    if (error instanceof Error) return null
    throw error
  }
}
