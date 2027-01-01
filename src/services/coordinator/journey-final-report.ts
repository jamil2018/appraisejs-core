import { isNativeProjectExportRecord, nativeProjectExportHistory } from '@/services/engine-native/native-project-export'
import { exportHistory } from './project-export'
import { coverageCheckSchema } from '@/lib/quality-journey/scenario-contracts'
import type { QualityJourneyClosure } from '@prisma/client'
import { sequence } from './journey-run-history'
import { qualityJourneyRequirementSchema } from '@/lib/quality-journey/requirement-values'
import { TestRunArtifactAccessService } from '@/services/test-run/test-run-artifact-access-service'
import prisma from '@/config/db-config'
import {
  hashQualityJourneyExecutionValue as hash,
  journeyClosureSchema,
  qualityJourneyTriageReportSchema,
  type QualityJourneyTriageReport,
} from '@/lib/quality-journey'
import { coverageCriteria } from '@/lib/quality-journey/requirement-coverage'
import {
  readJourneyRunEvidence,
  type ConversationJourneyEvidenceRun as Run,
} from '@/services/conversation/conversation-journey-evidence'
import { withSortedFailures } from '@/services/report/sorted-failures'
import { summarizeRunEvidence } from '@/services/test-run/run-evidence-summary-service'
import { compileQualityJourneyTriageInput, type TriageInput } from './quality-journey-triage-input'
import { validateQualityJourneyTriageReport, verifiedCoverage } from './quality-journey-triage-validation'

type Scope = { journeyId: string; targetProjectId: string }
type Snapshot = { input: TriageInput; report?: QualityJourneyTriageReport }
type Published = {
  id: string
  contentHash: string
  reportJson: string
  assignment: { inputJson: string; inputHash: string; executionCycleId: string; journeyId: string }
}

function inScope(scope: Scope, row: Published, input: TriageInput) {
  return !(
    input.targetProjectId !== scope.targetProjectId ||
    input.journeyId !== scope.journeyId ||
    row.assignment.journeyId !== scope.journeyId ||
    input.executionCycleId !== row.assignment.executionCycleId
  )
}

function frozen(scope: Scope, row: Published): Snapshot | null {
  try {
    const input: TriageInput = JSON.parse(row.assignment.inputJson)
    const report = qualityJourneyTriageReportSchema.parse(JSON.parse(row.reportJson))
    if (
      !inScope(scope, row, input) ||
      report.reportRevisionId !== row.id ||
      report.inputHash !== row.assignment.inputHash ||
      hash(input) !== report.inputHash ||
      hash({ report, source: input }) !== row.contentHash ||
      hash(input.analysis.content) !== input.analysis.contentHash
    )
      return null
    validateQualityJourneyTriageReport(report, input)
    return { input, report }
  } catch {
    return null
  }
}

// A grouped TestRun has one receipt and report but distinct scenario results.
function matchingRun(input: TriageInput, revisionId: string, runs: Run[]) {
  const selected = input.runs.find(r => r.scenarioRevisionId === revisionId)
  if (!selected) return null
  return runs.find(
    r =>
      r.executionCycleId === input.executionCycleId &&
      r.testRunId === selected.testRunId &&
      r.runId === selected.runId &&
      r.receiptHash === selected.receiptHash &&
      r.evidenceReceiptId === selected.evidenceReceiptId &&
      (r.scenarioRevisionId
        ? r.scenarioRevisionId === revisionId && r.testCaseId === selected.testCaseId
        : input.runs.filter(s => s.testRunId === r.testRunId).length === 1),
  )
}

function incompleteOutcome(statuses: string[], outcome?: string) {
  if (statuses.every(s => s === 'Not run')) return 'Not run'
  if (statuses.includes('UNVERIFIED')) return 'Unverified'
  if (outcome === 'FAILED' && statuses.includes('FAILED')) return 'Failed'
  if (statuses.includes('Not run')) return 'Partly run'
  if (statuses.includes('SKIPPED')) return 'Skipped'
  if (outcome === 'UNRESOLVED') return 'Unresolved'
}

function requirementOutcome(
  statuses: string[],
  row: QualityJourneyTriageReport['coverage'][number] | undefined,
  input: TriageInput,
  runs: Run[],
) {
  const incomplete = incompleteOutcome(statuses, row?.outcome)
  if (incomplete) return incomplete
  if (!row || row.outcome !== 'PASSED' || !statuses.every(s => s === 'PASSED')) return 'Not evaluated'
  return verifiedCoverage(
    row,
    input,
    runs.map(r => ({ ...r, passed: r.outcome === 'PASSED' })),
  )
    ? 'Passed'
    : 'Unverified'
}

function observedChecks(
  run: Run | null | undefined,
  revisionId: string,
  input: TriageInput,
  criteria: ReturnType<typeof coverageCriteria>,
  row?: QualityJourneyTriageReport['coverage'][number],
) {
  return !run || run.outcome !== 'PASSED' || row?.outcome !== 'PASSED'
    ? []
    : (row.verifiedChecks?.flatMap(check => {
        if (
          check.testRunId !== run.testRunId ||
          (check.scenarioRevisionId
            ? check.scenarioRevisionId !== revisionId
            : input.runs.filter(r => r.testRunId === run.testRunId).length !== 1)
        )
          return []
        const step = run.steps[check.reportStepIndex]
        const criterion = criteria[check.criterionIndex]
        return step?.status === 'PASSED' &&
          criterion &&
          (!criterion.requirementId || criterion.requirementId === row.requirementId)
          ? [{ expected: criterion.outcome, observation: check.observation, href: step.reportHref }]
          : []
      }) ?? [])
}

// A failed navigation or setup step cannot identify a failed acceptance criterion.
// Use only the assertion positions frozen for the scenario in this attempt.
function failedExpectations(
  scenario: TriageInput['scenarios'][number],
  run: Run | null | undefined,
  criteria: ReturnType<typeof coverageCriteria>,
  requirementId: string,
) {
  if (run?.outcome !== 'FAILED' || !Array.isArray(scenario.intent.coverageChecks)) return []
  return scenario.intent.coverageChecks.flatMap(value => {
    const check = coverageCheckSchema.safeParse(value)
    if (!check.success) return []
    const criterion = criteria[check.data.criterionIndex]
    const positions = scenario.assertionSteps?.[check.data.assertionStepIndex]
    return criterion?.requirementId === requirementId && positions?.some(index => run.steps[index]?.status === 'FAILED')
      ? [criterion.outcome]
      : []
  })
}

export function projectRequirements({ input, report }: Snapshot, runs: Run[]) {
  const criteria = coverageCriteria(input.analysis.content)
  return input.analysis.content.requirements.map(requirement => {
    const id = requirement.requirementId
    const row = report?.coverage.find(c => c.requirementId === id)
    const expectations = criteria
      .filter(c => c.requirementId === id && c.outcome !== requirement.statement)
      .map(c => c.outcome)
    const scenarios = input.scenarios
      .filter(s => s.intent.requirementIds?.includes(id))
      .map(s => {
        const run = matchingRun(input, s.revisionId, runs)
        const finding = report?.findings.find(
          f => f.scenarioRevisionId === s.revisionId && f.testRunId === run?.testRunId,
        )
        const checks = observedChecks(run, s.revisionId, input, criteria, row)
        return {
          id: s.revisionId,
          contentHash: s.contentHash,
          title: typeof s.intent.title === 'string' ? s.intent.title : s.revisionId,
          expectations: Array.isArray(s.intent.expectedSignals)
            ? s.intent.expectedSignals.filter((v): v is string => typeof v === 'string')
            : [],
          outcome: run === null ? 'Not run' : (run?.outcome ?? 'UNVERIFIED'),
          run,
          checks,
          failedExpectations: failedExpectations(s, run, criteria, id).filter(text => expectations.includes(text)),
          finding: run?.outcome === 'UNVERIFIED' ? undefined : finding,
        }
      })
    const outcome = requirementOutcome(
      scenarios.map(s => s.outcome),
      row,
      input,
      runs,
    )
    return { ...requirement, expectations, outcome, scenarios, rationale: row?.rationale }
  })
}

async function verifiedRuns(scope: Scope, executionCycleId: string) {
  const { runs } = await readJourneyRunEvidence({ ...scope, executionCycleId })
  const verified = new Set<string>()
  for (const run of runs) {
    if (run.outcome === 'UNVERIFIED' || verified.has(run.testRunId)) continue
    const summary = await summarizeRunEvidence(run.runId, undefined, undefined, {
      id: run.testRunId,
      targetProjectId: scope.targetProjectId,
    }).catch(() => null)
    if (summary?.reportByteVerification === 'verified' && summary.evidenceHealth === 'valid')
      verified.add(run.testRunId)
  }
  return runs.map(run => (verified.has(run.testRunId) ? run : { ...run, outcome: 'UNVERIFIED' as const, steps: [] }))
}

async function loadClosedJourney(scope: Scope) {
  return prisma.qualityJourney.findFirst({
    where: { id: scope.journeyId, targetProjectId: scope.targetProjectId, stage: 'CLOSED' },
    select: {
      closure: true,
      projectExports: {
        where: { targetProjectId: scope.targetProjectId, journeyId: scope.journeyId },
        orderBy: { createdAt: 'desc' },
      },
      sourceDraft: {
        select: { targetProjectId: true, conversation: { select: { title: true, targetProjectId: true } } },
      },
      revisions: { where: { revision: 1 }, take: 1, select: { id: true, contentJson: true, contentHash: true } },
      analysisRevisions: {
        where: { targetProjectId: scope.targetProjectId, decision: { decision: 'APPROVED' } },
        select: {
          revision: true,
          artifactRevisionId: true,
          artifactId: true,
          contentHash: true,
          decision: { select: { id: true } },
        },
      },
      triageReports: { include: { assignment: true }, orderBy: { createdAt: 'desc' } },
      automationMaterializations: {
        where: { targetProjectId: scope.targetProjectId },
        orderBy: { createdAt: 'asc' },
        select: {
          scenarioRevisionId: true,
          scenarioContentHash: true,
          cycleId: true,
          testCaseId: true,
          status: true,
          failureKind: true,
          createdAt: true,
          preparedCapsule: { select: { id: true } },
        },
      },
      executionCycles: {
        where: { targetProjectId: scope.targetProjectId },
        orderBy: { startedAt: 'desc' },
        select: {
          id: true,
          cycleId: true,
          startedAt: true,
          predecessorExecutionCycleId: true,
          status: true,
          completedAt: true,
          testRuns: {
            where: { testRun: { targetProjectId: scope.targetProjectId, intent: 'QUALITY_JOURNEY' } },
            orderBy: { createdAt: 'asc' },
            select: {
              testRunId: true,
              testRun: {
                select: {
                  testCases: { select: { testCaseId: true } },
                  runId: true,
                  status: true,
                  result: true,
                  browserEngine: true,
                  runtimeCapsule: { select: { targetProjectId: true, manifestJson: true, manifestHash: true } },
                  runtimeCapsuleExecutionAttempt: { select: { state: true, startedAt: true, completedAt: true } },
                  reports: { where: { targetProjectId: scope.targetProjectId }, select: { id: true } },
                },
              },
            },
          },
        },
      },
    },
  })
}

type ClosedJourney = NonNullable<Awaited<ReturnType<typeof loadClosedJourney>>>
function matchesReport(
  ref: { artifactId: string; revisionId?: string; contentHash: string },
  closure: QualityJourneyClosure,
  bound: Published,
) {
  return (
    ref.artifactId === bound.id &&
    ref.revisionId === bound.id &&
    ref.contentHash === bound.contentHash &&
    closure.reportHash === bound.contentHash
  )
}

function boundReceipt(scope: Scope, closure: QualityJourneyClosure, bound: Published) {
  try {
    const receipt = journeyClosureSchema.parse(JSON.parse(closure.closureJson))
    if (
      hash(receipt) !== closure.contentHash ||
      receipt.journeyId !== scope.journeyId ||
      receipt.closureId !== closure.id ||
      receipt.cycleId !== closure.cycleId
    )
      return null
    if (!matchesReport(receipt.reportRevision, closure, bound)) return null
    return receipt
  } catch {
    return null
  }
}

async function snapshotFor(
  scope: Scope,
  cycle: ClosedJourney['executionCycles'][number],
  row?: Published,
): Promise<Snapshot | null> {
  // An earlier execution may have been retried before triage was published.
  if (row) return frozen(scope, row)
  return compileQualityJourneyTriageInput({ ...scope, executionCycleId: cycle.id }, prisma)
    .then(input => ({ input }))
    .catch(() => null)
}

function approvedScope(
  journey: ClosedJourney,
  cycle: ClosedJourney['executionCycles'][number],
  snapshot: Snapshot | null,
  current: boolean,
) {
  if (!snapshot || snapshot.input.cycleId !== cycle.cycleId || (current && cycle.cycleId !== journey.closure?.cycleId))
    return null
  const analysis = snapshot.input.analysis
  const approval = journey.analysisRevisions.find(
    a =>
      a.artifactRevisionId === analysis.revisionId &&
      a.artifactId === analysis.artifactId &&
      a.contentHash === analysis.contentHash,
  )
  return approval ? { approval, snapshot } : null
}

export function savedBrief(row?: { id: string; contentHash: string; contentJson: string }) {
  if (!row) return null
  try {
    const content = qualityJourneyRequirementSchema.parse(JSON.parse(row.contentJson))
    if (hash(content) !== row.contentHash) return null
    return { id: row.id, objective: content.objective, context: content.context }
  } catch {
    return null
  }
}

async function runCode(cycle: ClosedJourney['executionCycles'][number], runs: Run[], projectId: string) {
  const excerpts = new Map<string, { number: number; text: string }[]>()
  const access = new TestRunArtifactAccessService()
  for (const { testRunId, testRun } of cycle.testRuns) {
    if (!testRun.runtimeCapsule) continue
    const members = runs.filter(r => r.testRunId === testRunId && r.runId === testRun.runId)
    if (!members.length || members.some(r => r.outcome === 'UNVERIFIED')) continue
    const labels = members.flatMap(r => r.steps.map(step => step.label))
    const snippets = await access
      .readJourneyCode({
        expectedTestRunId: testRunId,
        expectedTargetProjectId: projectId,
        runId: testRun.runId,
        manifestHash: testRun.runtimeCapsule.manifestHash,
        labels,
      })
      .catch(() => [])
    for (const snippet of snippets) excerpts.set(testRunId + '/' + snippet.path, snippet.code)
  }
  return excerpts
}

function identity(journey: ClosedJourney, scope: Scope) {
  const draft = journey.sourceDraft
  const title =
    draft?.targetProjectId === scope.targetProjectId && draft.conversation?.targetProjectId === scope.targetProjectId
      ? draft.conversation.title
      : null
  return { title, brief: savedBrief(journey.revisions[0]) }
}

export async function readJourneyFinalReport(scope: Scope) {
  const journey = await loadClosedJourney(scope)
  if (!journey?.closure) return null
  const bound = journey.triageReports.find(r => r.id === journey.closure?.reportRevisionId)
  if (!bound) return null
  const receipt = boundReceipt(scope, journey.closure, bound)
  if (!receipt) return null
  const attempts = []
  for (const cycle of journey.executionCycles) {
    const current = cycle.id === bound.assignment.executionCycleId
    const row = current ? bound : journey.triageReports.find(r => r.assignment.executionCycleId === cycle.id)
    const verified = approvedScope(journey, cycle, await snapshotFor(scope, cycle, row), current)
    const recorded = await verifiedRuns(scope, cycle.id)
    // The plain-word reason is an aid. An older run that cannot be sorted must still open.
    const runs = current ? await withSortedFailures(recorded, scope.targetProjectId).catch(() => recorded) : recorded
    attempts.push({
      current,
      ...cycle,
      runs,
      excerpts: await runCode(cycle, runs, scope.targetProjectId),
      ...attemptContent(verified, runs),
    })
  }
  const current = attempts.find(a => a.current)
  if (!current) return null
  const generated = journey.automationMaterializations
  const summary = sequence(attempts, scope.targetProjectId)
  return {
    ...identity(journey, scope),
    exports: exportHistory((journey.projectExports ?? []).filter(r => !isNativeProjectExportRecord(r))),
    nativeExports: nativeProjectExportHistory(journey.projectExports ?? []),
    receipt,
    current,
    history: attempts.filter(a => !a.current),
    generated,
    summary,
  }
}

function attemptContent(verified: ReturnType<typeof approvedScope>, runs: Run[]) {
  return {
    approval: verified?.approval,
    requirements: verified ? projectRequirements(verified.snapshot, runs) : [],
    recommendations: verified?.snapshot.report?.recommendations,
  }
}
