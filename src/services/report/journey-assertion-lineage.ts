import type { PrismaClient } from '@prisma/client'
import { z } from 'zod'

import prisma from '@/config/db-config'
import { preparedRuntimeCapsuleSchema } from '@/lib/quality-journey/automation-contracts'
import { scenarioPortfolioSchema } from '@/lib/quality-journey/scenario-contracts'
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
import { TestRunArtifactAccessService } from '@/services/test-run/test-run-artifact-access-service'

const hash = hashRuntimeCapsuleValue
const identity = z.string().min(1)
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const evidenceSchema = z
  .object({
    schemaVersion: z.literal('appraise.quality-journey/v1'),
    targetProjectId: identity,
    journeyId: identity,
    cycleId: identity,
    executionCycleId: identity,
    preparedCapsuleId: identity,
    preparedCapsulesHash: digest,
    environmentSnapshotHash: digest,
    testRunId: identity,
    runId: identity,
    runtimeCapsuleId: identity,
    runtimeCapsuleHash: digest,
    manifestHash: digest,
    attemptId: identity,
    status: z.literal('COMPLETED'),
    result: z.literal('FAILED'),
    evidenceHealth: z.literal('valid'),
    missingArtifacts: z.array(z.string()),
    artifacts: z.array(
      z.object({ kind: identity, contentHash: digest, size: z.number().int().nonnegative() }).passthrough(),
    ),
  })
  .passthrough()

const stepReference = z.object({ id: identity, version: identity })
const frozenSnapshotSchema = z.object({
  journey: z.object({
    preparedCapsuleId: identity,
    capsuleHash: digest,
    manifestHash: digest,
    materializationId: identity,
    scenarioRevisionId: identity,
    scenarioContentHash: digest,
    manifestJson: z.string(),
  }),
  selection: z
    .array(
      z.object({
        suite: z.object({ id: identity }),
        testCase: z.object({
          id: identity,
          steps: z
            .array(
              z.object({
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
    .length(1),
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
const scenarioRevisionSchema = scenarioPortfolioSchema.innerType().shape.scenarios.element

type Scope = { reportId: string; reportStepId: string; targetProjectId: string }

async function loadReportStep(client: PrismaClient, scope: Scope) {
  return client.report.findFirst({
    where: {
      id: scope.reportId,
      targetProjectId: scope.targetProjectId,
      testRun: { targetProjectId: scope.targetProjectId },
    },
    include: {
      testRun: {
        include: {
          qualityJourneyExecutionBinding: { include: { executionCycle: true } },
          qualityJourneyExecutionEvidence: true,
          runtimeCapsule: true,
          runtimeCapsuleExecutionAttempt: true,
          testCases: { select: { id: true, testRunId: true, testCaseId: true, testSuiteId: true } },
        },
      },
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
type FrozenSnapshot = z.infer<typeof frozenSnapshotSchema>

function matches<T extends object>(actual: T, expected: Partial<T>) {
  return (Object.keys(expected) as Array<keyof T>).every(key => actual[key] === expected[key])
}

function readReportSeal(run: HistoricalRun) {
  const binding = run.qualityJourneyExecutionBinding
  const receipt = run.qualityJourneyExecutionEvidence
  const attempt = run.runtimeCapsuleExecutionAttempt
  const capsule = run.runtimeCapsule
  if (!binding || !receipt || !attempt || !capsule) return null
  const cycle = binding.executionCycle
  const evidence = evidenceSchema.parse(JSON.parse(receipt.evidenceJson))
  const report = readReceiptReport(receipt, evidence, run, cycle.id)
  if (!report || !matches(attempt, { testRunId: run.id, capsuleId: capsule.id })) return null
  if (
    !matches(evidence, {
      journeyId: cycle.journeyId,
      cycleId: cycle.cycleId,
      targetProjectId: cycle.targetProjectId,
      executionCycleId: cycle.id,
      preparedCapsuleId: binding.preparedCapsuleId,
      preparedCapsulesHash: cycle.preparedCapsulesHash,
      environmentSnapshotHash: cycle.environmentSnapshotHash,
      testRunId: run.id,
      runId: run.runId,
      runtimeCapsuleId: capsule.id,
      runtimeCapsuleHash: capsule.capsuleHash,
      manifestHash: capsule.manifestHash,
      attemptId: attempt.id,
    })
  )
    return null
  return { capsule, cycle, report, receiptId: receipt.id, attemptId: attempt.id }
}

function readReceiptReport(
  receipt: NonNullable<HistoricalRun['qualityJourneyExecutionEvidence']>,
  evidence: z.infer<typeof evidenceSchema>,
  run: HistoricalRun,
  executionCycleId: string,
) {
  if (hash(evidence) !== receipt.receiptHash || hash(evidence.artifacts) !== receipt.runtimeBytesHash) return null
  if (!matches(receipt, { testRunId: run.id, executionCycleId })) return null
  if (!matches(run, { status: evidence.status, result: evidence.result, evidenceHealth: evidence.evidenceHealth }))
    return null
  const reports = evidence.artifacts.filter(artifact => artifact.kind === 'report')
  if (reports.length !== 1 || evidence.missingArtifacts.includes('report')) return null
  return reports[0]
}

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
  })
  if (bytes.length !== sealedReport.size || hashRuntimeCapsuleBytes(bytes) !== sealedReport.contentHash) return null
  return parseCucumberReportText(bytes.toString('utf8'))
}

type ParsedReport = NonNullable<Awaited<ReturnType<typeof readSealedReport>>>

function readSelectedFailure(report: HistoricalReport) {
  if (report.testCases.length !== 1) return null
  const { reportScenario, testRunTestCaseId, testCaseId } = report.testCases[0]
  if (reportScenario?.reportFeature.reportId !== report.id) return null
  const step = reportScenario.steps[0]
  if (step?.status !== 'FAILED') return null
  return { reportScenario, step, testRunTestCaseId, testCaseId }
}

function readExecutedScenario(
  parsed: ParsedReport,
  selection: FrozenJourneySelection,
  selected: NonNullable<ReturnType<typeof readSelectedFailure>>,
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
    ({ link }) => link.id === selected.testRunTestCaseId && link.testCaseId === selected.testCaseId,
  )
  const actual = actualScenarios[caseIndex]
  if (!actual || actual.uri !== selected.reportScenario.reportFeature.uri) return null
  return actual.scenario.cucumberId === selected.reportScenario.cucumberId ? actual.scenario : null
}

function readObservedStepIndex(
  executed: ParsedReport['features'][number]['scenarios'][number]['steps'],
  selectedStep: NonNullable<ReturnType<typeof readSelectedFailure>>['step'],
) {
  const index = executed.findIndex(step => step.order === selectedStep.order)
  const observed = executed[index]
  if (observed?.status.toLowerCase() !== 'failed') return null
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
  const authored = frozen.selection[0].testCase.steps.toSorted((a, b) => a.order - b.order)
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

function verifyPreparedIdentity(prepared: Prepared, frozen: FrozenSnapshot, seal: Seal) {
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

function readApprovedScenario(prepared: Prepared) {
  const { materialization: material } = prepared
  const { scenarioRevision: scenario, portfolioRevision: portfolio, decision } = material
  const exact = scenarioRevisionSchema.parse({
    stableScenarioId: scenario.stableScenarioId,
    scenarioRevisionId: scenario.scenarioRevisionId,
    behavioralIntent: JSON.parse(scenario.behavioralIntentJson),
    enrichment: JSON.parse(scenario.enrichmentJson),
    layout: JSON.parse(scenario.layoutJson),
  })
  if (hash(exact) !== material.scenarioContentHash || scenario.contentHash !== material.scenarioContentHash) return null
  if (
    !matches(portfolio, {
      targetProjectId: material.targetProjectId,
      journeyId: material.journeyId,
      id: material.portfolioRecordId,
      artifactRevisionId: material.portfolioRevisionId,
      contentHash: material.portfolioContentHash,
    }) ||
    scenario.portfolioRevisionId !== portfolio.id
  )
    return null

  const decisionHash = hash({
    scenarioRevisionId: scenario.scenarioRevisionId,
    decision: 'APPROVED',
    feedback: decision.feedback,
  })
  if (
    !matches(decision, {
      portfolioRevisionId: portfolio.id,
      scenarioRevisionId: scenario.scenarioRevisionId,
      actor: 'USER',
      decision: 'APPROVED',
      carriedFromDecisionId: null,
      requestHash: decisionHash,
      contentHash: decisionHash,
    }) ||
    material.decisionHash !== decisionHash
  )
    return null

  return { exact, portfolio, decision }
}

function readPreparedSteps(prepared: Prepared, frozen: FrozenSnapshot) {
  const { journey } = frozen
  const { suite, testCase } = frozen.selection[0]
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

function readFrozenExecution(run: HistoricalRun, seal: Seal) {
  const selection = validateFrozenJourneySelection(run)
  if (!selection.ok) return null
  const manifest = parseCanonicalRuntimeCapsuleManifest(seal.capsule.manifestJson)
  if (manifest.source.kind !== 'AUTHORED_TEST_SNAPSHOT') return null
  const frozen = frozenSnapshotSchema.parse(manifest.source.snapshot)
  return { selection: selection.selection, frozen }
}

function verifyExecutedStep(
  parsed: ParsedReport,
  snapshot: NonNullable<ReturnType<typeof readFrozenExecution>>,
  selected: NonNullable<ReturnType<typeof readSelectedFailure>>,
) {
  const executed = readExecutedScenario(parsed, snapshot.selection, selected)
  if (!executed || !matchesExecutedSteps(executed.steps, snapshot.frozen)) return null
  return readObservedStepIndex(executed.steps, selected.step)
}

async function readExecutedFailure(report: HistoricalReport, access: ReadArtifacts) {
  const run = report.testRun
  const seal = readReportSeal(run)
  if (!seal) return null
  const snapshot = readFrozenExecution(run, seal)
  if (!snapshot) return null
  const selected = readSelectedFailure(report)
  if (!selected) return null
  const parsed = await readSealedReport(access, run, seal.report)
  if (!parsed) return null
  const stepIndex = verifyExecutedStep(parsed, snapshot, selected)
  return stepIndex === null ? null : { seal, frozen: snapshot.frozen, stepIndex }
}

function readMappedApproval(prepared: Prepared, frozen: FrozenSnapshot, stepIndex: number) {
  const approval = readApprovedScenario(prepared)
  const mapping = readPreparedSteps(prepared, frozen)
  if (!approval || !mapping) return null
  const { steps } = approval.exact.behavioralIntent
  // The Automator seals the one-to-one source-step mapping, including its order.
  if (mapping.length !== steps.length || mapping.some((stepId, i) => stepId !== steps[i].stepId)) return null
  if (new Set(mapping).size !== mapping.length) return null
  return { ...approval, step: steps[stepIndex] }
}

async function readVerifiedLineage(report: HistoricalReport, client: PrismaClient, access: ReadArtifacts) {
  const failure = await readExecutedFailure(report, access)
  if (!failure) return null
  const { seal, frozen, stepIndex } = failure

  const prepared = await loadPreparedScenario(client, frozen.journey.preparedCapsuleId, seal.cycle.targetProjectId)
  if (!prepared || !verifyPreparedIdentity(prepared, frozen, seal)) return null
  const approval = readMappedApproval(prepared, frozen, stepIndex)
  if (!approval) return null
  return {
    scenarioTitle: approval.exact.behavioralIntent.title,
    scenarioRevisionId: approval.exact.scenarioRevisionId,
    portfolioRevision: approval.portfolio.revision,
    approvalId: approval.decision.id,
    approvedAt: approval.decision.createdAt,
    attemptId: seal.attemptId,
    evidenceReceiptId: seal.receiptId,
    step: approval.step,
  }
}

/** Resolve the failed step against its own attempt. This path never reads the active Journey revision or writes state. */
export async function readReportJourneyAssertion(
  scope: Scope,
  client: PrismaClient = prisma,
  access: ReadArtifacts = new TestRunArtifactAccessService(client),
) {
  const report = await loadReportStep(client, scope)
  if (!report) return null
  try {
    return await readVerifiedLineage(report, client, access)
  } catch (error) {
    // An old report may outlive its capsule bytes or contain an unreadable retained projection.
    if (error instanceof Error) return null
    throw error
  }
}
