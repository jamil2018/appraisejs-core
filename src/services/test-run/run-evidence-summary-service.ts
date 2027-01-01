import { advancedMetricSchema } from '@/lib/engine-native/advanced-artifact-bundle'
import { nativeVariableDiagnostic } from '@/lib/engine-native/native-variable-diagnostic'
import prisma from '@/config/db-config'
import {
  independentScenarioMatcher,
  requiresFrozenJourneyMatching,
  validateFrozenJourneySelection,
  reconcileFrozenJourneyReport,
} from '@/lib/test-run/matching'
import { findHumanVerificationEvent, type HumanVerificationEvent } from '@/lib/test-run/human-verification-event'
import { parseCucumberReportText, type ParsedReport } from '@/lib/test-run/report-parser'
import { ServiceError } from '@/services/shared/errors'
import {
  createTestRunArtifactAccess,
  createTestRunArtifactContext,
} from '@/services/test-run/test-run-artifact-context'
import { TestRunResult, TestRunStatus, type PrismaClient } from '@prisma/client'
import path from 'path'
import {
  journeyReportSealInclude,
  reportByteVerificationMessage,
  verifyReportBytes,
  type ReportByteVerification,
} from './journey-report-seal'
import { testRunEvidenceLinks } from './test-run-evidence-links'
import { readNativeArtifact } from '@/lib/engine-native/artifact'
import { hashRuntimeCapsuleValue } from '@/lib/runtime-capsule/contracts'
import { verifyNativeQualificationReceipt } from '@/services/engine-native/qualification-history'

export type TestRunEvidenceHealthValue =
  | 'valid'
  | 'invalid_empty_run'
  | 'invalid_missing_test_cases'
  | 'invalid_missing_report'
  | 'invalid_placeholder_binary'
  | 'invalid_unmatched_scenarios'
  | 'invalid_stale_runtime'
  | 'infrastructure_failure'
export type RunEvidenceGrade = 'valid' | 'invalid' | 'infrastructure_failure' | 'pending'

export type RunEvidenceSummary = {
  testRunPageId: string
  executionRunId: string
  status: TestRunStatus
  result: TestRunResult
  humanVerification: HumanVerificationEvent | null
  reportUrl: string
  logsUrl: string
  evidenceHealth: TestRunEvidenceHealthValue
  reportByteVerification?: ReportByteVerification
  grade: RunEvidenceGrade
  nextAllowedAction: {
    tool: 'test_run_read' | 'test_run_diagnose' | 'test_run_start'
    reason: string
  }
  counts: {
    expectedTestCases: number
    features: number
    scenarios: number
    steps: number
    hooks: number
    matchedScenarios: number
    unmatchedScenarios: number
    unexecutedExpectedTestCases: number
  }
  blockers: string[]
  missingArtifacts: string[]
  failureSignatures: string[]
  logExcerpt: string[]
  completed: boolean
}
type EvidenceClient = Pick<PrismaClient, 'testRun' | 'testRunLog'> &
  Partial<
    Pick<
      PrismaClient,
      'report' | 'engineNativeRunPermission' | 'engineNativeCredentialIssue' | 'engineNativeRunArtifact' | '$queryRaw'
    >
  >

type TestRunForEvidence = NonNullable<Awaited<ReturnType<typeof loadTestRunForEvidence>>>
type ScenarioForEvidence = ParsedReport['features'][number]['scenarios'][number]

// A step that times out is a test failure, so a timeout counts only when the browser never launched.
const INFRASTRUCTURE_FAILURE_PATTERN =
  /(browser executable|playwright.*install|browser.*not found|failed to launch|eacces|permission denied|address already in use|connection refused|browsertype\.launch|cannot find module|failed to import|syntaxerror|ts-node|cucumber config|beforeall|beforeeach|world setup|infrastructure)/i

const PLACEHOLDER_BINARY_PATTERN =
  /(npx cucumber-js|could not determine executable|placeholder package|appraise placeholder)/i

function emptyCounts(): RunEvidenceSummary['counts'] {
  return {
    expectedTestCases: 0,
    features: 0,
    scenarios: 0,
    steps: 0,
    hooks: 0,
    matchedScenarios: 0,
    unmatchedScenarios: 0,
    unexecutedExpectedTestCases: 0,
  }
}

function tailExcerpt(logs: string | null | undefined) {
  if (!logs) return []
  return logs
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .slice(-20)
}

function flattenScenarios(report: ParsedReport): ScenarioForEvidence[] {
  return report.features.flatMap(feature => feature.scenarios)
}

function countSteps(scenarios: ScenarioForEvidence[]) {
  return scenarios.reduce((total, scenario) => total + scenario.steps.length, 0)
}

function countHooks(scenarios: ScenarioForEvidence[]) {
  return scenarios.reduce((total, scenario) => total + scenario.hooks.length, 0)
}

function failureSignatures(report: ParsedReport) {
  const signatures = flattenScenarios(report).flatMap(scenario =>
    [...scenario.steps, ...scenario.hooks]
      .filter(item => item.status?.toLowerCase() === 'failed' && item.errorMessage)
      .map(item => item.errorMessage!.trim().split(/\r?\n/, 1)[0]!.slice(0, 256)),
  )
  return [...new Set(signatures)].slice(0, 16)
}

function hasInfrastructureFailure(logExcerpt: string[]) {
  return logExcerpt.some(line => INFRASTRUCTURE_FAILURE_PATTERN.test(line))
}

function hasPlaceholderBinary(logExcerpt: string[]) {
  return logExcerpt.some(line => PLACEHOLDER_BINARY_PATTERN.test(line))
}

function expectedEvidenceCaseCount(testRun: TestRunForEvidence): number {
  if (!requiresFrozenJourneyMatching(testRun)) return testRun.testCases.length
  const frozen = validateFrozenJourneySelection(testRun)
  return frozen.ok ? frozen.selection.expectedCases.length : 0
}

function reconcileScenarioMatches(testRun: TestRunForEvidence, scenarios: ScenarioForEvidence[]) {
  if (requiresFrozenJourneyMatching(testRun)) {
    const frozen = validateFrozenJourneySelection(testRun)
    if (!frozen.ok) return { matchedScenarios: 0, unmatchedScenarios: scenarios.length, unexecutedExpectedTestCases: 0 }
    return reconcileFrozenJourneyReport(
      frozen.selection,
      scenarios.map(scenario => ({
        scenarioTags: scenario.tags.map(tag => tag.name),
      })),
    )
  }
  const matchIndependent = independentScenarioMatcher(testRun)
  const matchedExpectedIds = new Set<string>()
  let unmatchedScenarios = 0

  for (const scenario of scenarios) {
    const match = matchIndependent({
      scenarioName: scenario.name,
      scenarioTags: scenario.tags.map(tag => tag.name),
    })
    if (match) {
      matchedExpectedIds.add(match.id)
    } else {
      unmatchedScenarios += 1
    }
  }

  return {
    matchedScenarios: matchedExpectedIds.size,
    unmatchedScenarios,
    unexecutedExpectedTestCases: Math.max(testRun.testCases.length - matchedExpectedIds.size, 0),
  }
}

function classifyExpectedCaseEvidence(
  testRun: TestRunForEvidence,
  scenarios: ScenarioForEvidence[],
  counts: RunEvidenceSummary['counts'],
) {
  if (!requiresFrozenJourneyMatching(testRun) && testRun.testCases.length === 0) {
    return null
  }

  const scenarioMatchCounts = reconcileScenarioMatches(testRun, scenarios)

  counts.matchedScenarios = scenarioMatchCounts.matchedScenarios
  counts.unmatchedScenarios = scenarioMatchCounts.unmatchedScenarios
  counts.unexecutedExpectedTestCases = scenarioMatchCounts.unexecutedExpectedTestCases

  return counts.unmatchedScenarios > 0 || counts.unexecutedExpectedTestCases > 0 ? 'invalid_unmatched_scenarios' : null
}

type RunScope = { id: string; targetProjectId: string }

async function loadTestRunForEvidence(runId: string, client: EvidenceClient = prisma, scope?: RunScope) {
  return client.testRun.findUnique({
    where: { runId, ...scope },
    include: {
      targetProject: true,
      engineNativeQualification: { include: { artifact: true } },
      ...journeyReportSealInclude,
      testCases: {
        include: {
          testCase: {
            include: {
              tags: true,
            },
          },
          testSuite: {
            include: {
              tags: true,
            },
          },
        },
      },
      logs: true,
    },
  })
}

function classifyReportEvidence(testRun: TestRunForEvidence, report: ParsedReport, logExcerpt: string[]) {
  const blockers: string[] = []
  const missingArtifacts: string[] = []
  const scenarios = flattenScenarios(report)
  const frozen = requiresFrozenJourneyMatching(testRun) ? validateFrozenJourneySelection(testRun) : null
  const counts: RunEvidenceSummary['counts'] = {
    ...emptyCounts(),
    expectedTestCases: frozen ? (frozen.ok ? frozen.selection.expectedCases.length : 0) : testRun.testCases.length,
    features: report.features.length,
    scenarios: scenarios.length,
    steps: countSteps(scenarios),
    hooks: countHooks(scenarios),
  }

  if (frozen && !frozen.ok) {
    blockers.push(`${frozen.protocol}: ${frozen.reason}`)
    return { evidenceHealth: 'invalid_stale_runtime' as const, blockers, missingArtifacts, counts }
  }

  if (hasPlaceholderBinary(logExcerpt)) {
    blockers.push('The run appears to have used a placeholder or fallback Cucumber binary.')
    return { evidenceHealth: 'invalid_placeholder_binary' as const, blockers, missingArtifacts, counts }
  }

  if (report.features.length === 0 || scenarios.length === 0 || counts.steps === 0) {
    blockers.push('The Cucumber report contains no executable feature, scenario, or step evidence.')
    return { evidenceHealth: 'invalid_empty_run' as const, blockers, missingArtifacts, counts }
  }

  if (classifyExpectedCaseEvidence(testRun, scenarios, counts)) {
    blockers.push('The Cucumber report scenarios do not match the expected test scenarios for this run.')
    return { evidenceHealth: 'invalid_unmatched_scenarios' as const, blockers, missingArtifacts, counts }
  }

  return { evidenceHealth: 'valid' as const, blockers, missingArtifacts, counts }
}

function evidenceGrade(testRun: TestRunForEvidence, evidenceHealth: TestRunEvidenceHealthValue): RunEvidenceGrade {
  const completed = testRun.status === TestRunStatus.COMPLETED || testRun.status === TestRunStatus.CANCELLED
  if (!completed || testRun.result === TestRunResult.PENDING) return 'pending'
  if (evidenceHealth === 'valid') return 'valid'
  return evidenceHealth === 'infrastructure_failure' ? 'infrastructure_failure' : 'invalid'
}

function nextEvidenceAction(grade: RunEvidenceGrade, humanVerification: HumanVerificationEvent | null) {
  if (humanVerification)
    return {
      tool: 'test_run_read' as const,
      reason:
        'Human verification stopped this terminal run. Clear the challenge outside AppraiseJS, then start a fresh TestRun.',
    }
  if (grade === 'valid')
    return { tool: 'test_run_read' as const, reason: 'Valid run evidence is available for its owning assessment.' }
  if (grade === 'pending')
    return { tool: 'test_run_read' as const, reason: 'The run is still in progress or awaiting final reconciliation.' }
  return { tool: 'test_run_diagnose' as const, reason: 'Evidence is invalid or infrastructure failed.' }
}

function summaryFromClassification(
  testRun: TestRunForEvidence,
  classification: {
    evidenceHealth: TestRunEvidenceHealthValue
    blockers: string[]
    missingArtifacts: string[]
    counts: RunEvidenceSummary['counts']
  },
  logExcerpt: string[],
  failures: string[] = [],
  reportByteVerification?: ReportByteVerification,
): RunEvidenceSummary {
  const completed = testRun.status === TestRunStatus.COMPLETED || testRun.status === TestRunStatus.CANCELLED
  const grade = evidenceGrade(testRun, classification.evidenceHealth)
  if (!testRun.targetProjectId)
    throw new ServiceError('Test run evidence has no target-project ownership.', 'CONFLICT', 409)
  const links = testRunEvidenceLinks(testRun.runId, testRun.targetProjectId)
  const humanVerification = findHumanVerificationEvent(testRun.logs?.logs)

  return {
    testRunPageId: testRun.runId,
    executionRunId: testRun.runId,
    status: testRun.status,
    result: testRun.result,
    humanVerification,
    reportUrl: links.reportUrl,
    logsUrl: links.logsUrl,
    evidenceHealth: classification.evidenceHealth,
    grade,
    reportByteVerification,
    nextAllowedAction: nextEvidenceAction(grade, humanVerification),
    counts: classification.counts,
    blockers: classification.blockers,
    missingArtifacts: classification.missingArtifacts,
    failureSignatures: failures,
    logExcerpt,
    completed,
  }
}

async function summarizeNativeRunEvidence(testRun: TestRunForEvidence, client: EvidenceClient, logExcerpt: string[]) {
  const counts = { ...emptyCounts(), expectedTestCases: testRun.testCases.length }
  const invalid = (reason: string, health: TestRunEvidenceHealthValue = 'invalid_stale_runtime') =>
    summaryFromClassification(
      testRun,
      { evidenceHealth: health, blockers: [reason], missingArtifacts: [], counts },
      logExcerpt,
    )
  const receipt = testRun.engineNativeQualification
  if (
    !receipt ||
    receipt.testRunId !== testRun.id ||
    receipt.environmentId !== testRun.environmentId ||
    testRun.runtimeCapsule ||
    testRun.runtimeCapsuleExecutionAttempt
  )
    return invalid('Native TestRun has no exact receipt binding.')
  if (testRun.intent === 'QUALITY_JOURNEY') {
    try {
      const binding = testRun.qualityJourneyExecutionBinding
      const cycle = binding?.executionCycle
      if (
        !binding ||
        !cycle ||
        receipt.journeyExecutionCycleId !== cycle.id ||
        testRun.environmentSnapshotHash !== cycle.environmentSnapshotHash ||
        testRun.environmentSnapshotJson !== cycle.environmentSnapshotJson
      )
        throw Error('Native Journey cycle')
      const frozen = JSON.parse(cycle.preparedCapsulesJson)
      if (hashRuntimeCapsuleValue(frozen) !== cycle.preparedCapsulesHash) throw Error('Native Journey frozen scope')
      const selected = frozen.find(
        (s: { preparedCapsuleId: string }) => s.preparedCapsuleId === binding.preparedCapsuleId,
      )
      if (
        selected?.retainedNativeSource?.artifactHash !== receipt.artifactHash ||
        selected.nativeTarget !== receipt.engine
      )
        throw Error('Native Journey source')
      if (testRun.qualityJourneyExecutionEvidence) {
        const envelope = JSON.parse(testRun.qualityJourneyExecutionEvidence.evidenceJson)
        if (
          hashRuntimeCapsuleValue(envelope) !== testRun.qualityJourneyExecutionEvidence.receiptHash ||
          envelope.nativeReceiptHash !== receipt.receiptHash ||
          envelope.nativeArtifactHash !== receipt.artifactHash ||
          envelope.nativePolicyScope !== receipt.policyScope
        )
          throw Error('Native Journey evidence seal')
      }
    } catch {
      return invalid('Native Journey run does not match its frozen execution authority.')
    }
  } else if (receipt.journeyExecutionCycleId) return invalid('Native Journey evidence is not an independent run.')

  if (receipt.cancelledAt && testRun.status === 'CANCELLED' && testRun.result === 'CANCELLED') {
    if (receipt.ownedProcessGroupId !== null) {
      try {
        const closure = JSON.parse(receipt.closureJson ?? 'null')
        if (
          closure.kind !== 'group_exit_observed' ||
          closure.groupId !== receipt.ownedProcessGroupId ||
          !['NEVER_LAUNCHED', 'CLOSE_ACKNOWLEDGED'].includes(closure.runtimeBrowserCleanup) ||
          closure.supervisorProtocol !== 'appraise.owned-supervisor/v1'
        )
          throw Error('closure')
      } catch {
        return invalid('Native cancellation has no verified browser/process closure.', 'infrastructure_failure')
      }
    }
    return invalid('Native execution was stopped; no completed test evidence is available.', 'invalid_missing_report')
  }
  if (receipt.status !== 'COMPLETED')
    return invalid(
      receipt.status === 'RUNNING' ? 'Native qualification is in progress.' : 'Native qualification did not complete.',
      receipt.status === 'ERROR' ? 'infrastructure_failure' : 'invalid_missing_report',
    )
  try {
    if (!client.report) throw Error('Native report storage unavailable.')
    if (receipt.engine !== 'playwright' && receipt.engine !== 'selenium') throw Error('Unknown native engine.')
    const retained = readNativeArtifact({
      projectId: testRun.targetProjectId,
      engine: receipt.engine,
      artifactHash: receipt.artifactHash,
      artifactJson: receipt.artifact.artifactJson,
    })
    if (
      receipt.artifact.executableHash !== retained.artifact.executableHash ||
      receipt.artifact.planHash !== retained.artifact.planHash
    )
      throw Error('Native source metadata changed.')
    const result = verifyNativeQualificationReceipt(receipt, retained)
    if (
      [
        'http-loopback-credential-broker-v1',
        'http-loopback-credential-dom-v1',
        'http-loopback-credential-login-v1',
        'http-loopback-credential-auth-v1',
      ].includes(receipt.policyScope ?? '')
    ) {
      if (!client.engineNativeCredentialIssue) throw Error('Native credential ledger unavailable.')
      const { verifyNativeQualificationCredentialLedger } =
        await import('@/services/engine-native/qualification-history')
      await verifyNativeQualificationCredentialLedger(
        { engineNativeCredentialIssue: client.engineNativeCredentialIssue },
        receipt,
        retained,
      )
    }
    if (
      receipt.policyScope === 'http-loopback-per-request-v1' ||
      receipt.policyScope === 'https-loopback-per-request-v1' ||
      receipt.policyScope === 'https-direct-authorized-per-request-v1' ||
      receipt.policyScope === 'https-direct-session-authorized-per-request-v1' ||
      receipt.policyScope === 'http-loopback-credential-login-v1' ||
      receipt.policyScope === 'http-loopback-credential-auth-v1'
    ) {
      if (!client.engineNativeRunPermission) throw Error('Native permission ledger unavailable.')
      const { verifyNativeQualificationPermissionLedger } =
        await import('@/services/engine-native/qualification-history')
      await verifyNativeQualificationPermissionLedger(
        { engineNativeRunPermission: client.engineNativeRunPermission },
        receipt,
        retained,
      )
    }
    if (
      receipt.artifactManifestHash ||
      retained.artifact.files.some(
        f => f.path === 'actions.cjs' && f.source.includes('// appraise-native-artifact-custody: v1'),
      )
    ) {
      if (!client.engineNativeRunArtifact || !client.$queryRaw)
        throw Error('Native staged artifact custody unavailable.')
      const { verifyNativeQualificationArtifactLedger } = await import('@/services/engine-native/qualification-history')
      await verifyNativeQualificationArtifactLedger(
        { engineNativeRunArtifact: client.engineNativeRunArtifact, $queryRaw: client.$queryRaw.bind(client) },
        receipt,
        retained,
        result,
      )
    }
    const membership = new Map(testRun.testCases.map(c => [c.testCaseId, c]))
    if (result.cases.length !== membership.size || membership.size !== testRun.testCases.length)
      throw Error('Native membership changed.')
    const reports = await client.report.findMany({
      where: { testRunId: testRun.id, targetProjectId: testRun.targetProjectId },
      include: {
        features: { include: { scenarios: { include: { steps: { orderBy: { order: 'asc' } } } } } },
        testCases: true,
      },
    })
    if (reports.length !== 1 || reports[0].features.length !== 1) throw Error('Native report projection missing.')
    const scenarios = reports[0].features[0].scenarios
    if (scenarios.length !== result.cases.length || reports[0].testCases.length !== result.cases.length)
      throw Error('Native report case mapping changed.')
    if (reports[0].features[0].uri !== 'native:' + retained.artifactHash)
      throw Error('Native report source binding changed.')
    for (const c of result.cases) {
      const m = membership.get(c.caseId)
      const matching = scenarios.filter(s => s.cucumberId === c.caseId && s.type === 'native')
      if (
        !m ||
        matching.length !== 1 ||
        m.status !== 'COMPLETED' ||
        m.result !== (c.status === 'passed' ? 'PASSED' : c.status === 'failed' ? 'FAILED' : 'UNTESTED')
      )
        throw Error('Native TestRun case mapping changed.')
      const scenario = matching[0]
      const title = retained.artifact.cases.find(item => item.caseId === c.caseId)?.title ?? receipt.caseTitle
      if (!title || scenario.name !== title) throw Error('Native report title changed.')
      const links = reports[0].testCases.filter(
        link =>
          link.testCaseId === c.caseId && link.reportScenarioId === scenario.id && link.testRunTestCaseId === m.id,
      )
      if (links.length !== 1 || scenario.steps.length !== c.steps.length)
        throw Error('Native report case relation changed.')
      const mappings = retained.artifact.stepMappings.filter(s => s.caseId === c.caseId)
      for (const [i, s] of scenario.steps.entries()) {
        const expected = c.steps[i]
        const status =
          expected.status === 'passed'
            ? 'PASSED'
            : expected.status === 'failed'
              ? 'FAILED'
              : expected.status === 'skipped'
                ? 'SKIPPED'
                : 'UNDEFINED'
        if (
          s.errorMessage !==
            (expected.status === 'failed'
              ? 'Native assertion failed.'
              : expected.status === 'error'
                ? 'Native execution error.'
                : null) ||
          s.nativeFlowSkipReason !== (expected.status === 'skipped' ? (expected.skipReason ?? null) : null) ||
          s.nativeDiagnosticJson !==
            ('diagnostic' in expected && expected.diagnostic !== undefined
              ? JSON.stringify(nativeVariableDiagnostic.parse(expected.diagnostic))
              : null) ||
          s.nativeAdvancedMetricJson !==
            ('advancedMetric' in expected && expected.advancedMetric !== undefined
              ? JSON.stringify(advancedMetricSchema.parse(expected.advancedMetric))
              : null) ||
          s.matchLocation !== 'native:' + expected.stepId ||
          s.name !== mappings[i].action.id ||
          s.status !== status ||
          s.duration !== String(Math.round((expected.durationMs ?? 0) * 1e6)) ||
          s.order !== i + 1
        )
          throw Error('Native report step changed.')
      }
    }
    const blocked = result.cases.some(c => c.status === 'error' || c.status === 'skipped')
    const expectedResult = blocked ? 'BLOCKED' : result.cases.some(c => c.status === 'failed') ? 'FAILED' : 'PASSED'
    if (testRun.status !== 'COMPLETED' || testRun.result !== expectedResult) throw Error('Native run outcome changed.')
    counts.features = 1
    counts.scenarios = result.cases.length
    counts.matchedScenarios = result.cases.length
    counts.steps = result.cases.reduce((sum, c) => sum + c.steps.length, 0)
    return summaryFromClassification(
      testRun,
      {
        evidenceHealth: blocked ? 'infrastructure_failure' : 'valid',
        blockers: blocked ? ['Native runner was blocked or incomplete.'] : [],
        missingArtifacts: [],
        counts,
      },
      logExcerpt,
      result.cases.some(c => c.status === 'failed') ? ['Native assertion failed.'] : [],
    )
  } catch {
    return invalid('Native receipt, source, or report projection could not be verified.')
  }
}

export async function summarizeRunEvidence(
  runId: string,
  client: EvidenceClient = prisma,
  appraiseRoot = path.join(/* turbopackIgnore: true */ process.cwd(), '.appraise'),
  scope?: RunScope,
): Promise<RunEvidenceSummary> {
  const testRun = await loadTestRunForEvidence(runId, client, scope)
  if (!testRun) {
    throw new ServiceError('Test run not found.', 'NOT_FOUND', 404)
  }

  const logExcerpt = tailExcerpt(testRun.logs?.logs)
  if (testRun.engineNativeQualification) return summarizeNativeRunEvidence(testRun, client, logExcerpt)
  const missingArtifacts: string[] = []
  const blockers: string[] = []

  if (hasPlaceholderBinary(logExcerpt)) {
    blockers.push('The run appears to have used a placeholder or fallback Cucumber binary.')
    return summaryFromClassification(
      testRun,
      { evidenceHealth: 'invalid_placeholder_binary', blockers, missingArtifacts, counts: emptyCounts() },
      logExcerpt,
    )
  }

  if (!testRun.reportPath) {
    const completed = testRun.status === TestRunStatus.COMPLETED || testRun.status === TestRunStatus.CANCELLED
    if (completed) {
      missingArtifacts.push('cucumber.json')
      blockers.push('No Cucumber JSON report path was recorded for this test run.')
    }
    return summaryFromClassification(
      testRun,
      {
        evidenceHealth: hasInfrastructureFailure(logExcerpt) ? 'infrastructure_failure' : 'invalid_missing_report',
        blockers,
        missingArtifacts,
        counts: { ...emptyCounts(), expectedTestCases: expectedEvidenceCaseCount(testRun) },
      },
      logExcerpt,
    )
  }

  try {
    if (!testRun.runtimeCapsule) throw new ServiceError('TestRun has no immutable runtime capsule.', 'CONFLICT', 409)
    const access = createTestRunArtifactAccess(createTestRunArtifactContext(appraiseRoot), client as PrismaClient)
    const { bytes } = await access.readBytes({
      runId,
      kind: 'report',
      ...(scope && { expectedTargetProjectId: scope.targetProjectId, expectedTestRunId: scope.id }),
    })
    const verification = verifyReportBytes(testRun, bytes)
    if (verification === 'mismatch')
      return summaryFromClassification(
        testRun,
        {
          evidenceHealth: 'invalid_stale_runtime',
          blockers: [reportByteVerificationMessage.mismatch],
          missingArtifacts,
          counts: { ...emptyCounts(), expectedTestCases: expectedEvidenceCaseCount(testRun) },
        },
        logExcerpt,
        [],
        verification,
      )
    const report = parseCucumberReportText(bytes.toString('utf8'))
    return summaryFromClassification(
      testRun,
      classifyReportEvidence(testRun, report, logExcerpt),
      logExcerpt,
      failureSignatures(report),
      verification,
    )
  } catch (error) {
    missingArtifacts.push(testRun.reportPath)
    blockers.push(
      `The Cucumber JSON report could not be parsed: ${error instanceof Error ? error.message : String(error)}`,
    )
    return summaryFromClassification(
      testRun,
      {
        evidenceHealth: hasInfrastructureFailure(logExcerpt) ? 'infrastructure_failure' : 'invalid_missing_report',
        blockers,
        missingArtifacts,
        counts: { ...emptyCounts(), expectedTestCases: expectedEvidenceCaseCount(testRun) },
      },
      logExcerpt,
    )
  }
}

export async function persistRunEvidenceHealth(
  runId: string,
  client: EvidenceClient = prisma,
  expectedStatus?: TestRunStatus,
  appraiseRoot?: string,
): Promise<RunEvidenceSummary> {
  const summary = await summarizeRunEvidence(runId, client, appraiseRoot)
  if (expectedStatus && 'updateMany' in client.testRun) {
    await client.testRun.updateMany({
      where: { runId, status: expectedStatus },
      data: { evidenceHealth: summary.evidenceHealth },
    })
  } else {
    await client.testRun.update({
      where: { runId },
      data: { evidenceHealth: summary.evidenceHealth },
    })
  }
  return summary
}
