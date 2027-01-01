import { advancedMetricSchema } from '@/lib/engine-native/advanced-artifact-bundle'
import type { Prisma } from '@prisma/client'
import { nativeVariableDiagnostic } from '@/lib/engine-native/native-variable-diagnostic'
import type { SealedNativeArtifact } from '@/lib/engine-native/artifact'
import type { verifyHistoricalNativeResult } from '@/lib/engine-native/result'
import type { RetainedNativeRunArtifact } from './native-artifact-custody'
import { persistNativeRunArtifacts } from './native-artifact-storage'

type NativeResult = ReturnType<typeof verifyHistoricalNativeResult>
/** Projection into the existing report graph; no Gherkin/Cucumber file is generated or parsed.
 * Run state and report are committed atomically with the authoritative native receipt. */
export async function persistNativeTestRunReport(
  tx: Prisma.TransactionClient,
  input: {
    testRunId: string
    projectId: string
    artifact: SealedNativeArtifact
    result: NativeResult
    completedAt: Date
    journeyExecutionCycleId?: string
    artifacts?: RetainedNativeRunArtifact[]
  },
) {
  const run = await tx.testRun.findFirst({
    where: {
      id: input.testRunId,
      targetProjectId: input.projectId,
      status: 'RUNNING',
      intent: input.journeyExecutionCycleId ? 'QUALITY_JOURNEY' : 'INDEPENDENT',
    },
    include: {
      testCases: { include: { testCase: { select: { title: true } } } },
      reports: true,
      engineNativeQualification: true,
      qualityJourneyExecutionBinding: true,
    },
  })
  if (!run || run.reports.length || run.engineNativeQualification?.artifactHash !== input.artifact.artifactHash)
    throw Error('Native TestRun does not own this exact reserved artifact.')
  if (
    input.journeyExecutionCycleId &&
    (run.qualityJourneyExecutionBinding?.executionCycleId !== input.journeyExecutionCycleId ||
      run.engineNativeQualification?.journeyExecutionCycleId !== input.journeyExecutionCycleId)
  )
    throw Error('Native Journey report is not owned by its reserved execution cycle.')
  const membership = new Map(run.testCases.map(c => [c.testCaseId, c]))
  if (
    membership.size !== run.testCases.length ||
    membership.size !== input.result.cases.length ||
    input.result.cases.some(c => !membership.has(c.caseId))
  )
    throw Error('Native result does not match TestRun membership.')
  const report = await tx.report.create({
    data: {
      name: run.name,
      description: 'Native ' + input.artifact.artifact.engine + ' execution',
      testRunId: run.id,
      targetProjectId: input.projectId,
    },
  })
  const feature = await tx.reportFeature.create({
    data: {
      reportId: report.id,
      name: run.name,
      uri: 'native:' + input.artifact.artifactHash,
      line: 0,
      keyword: 'Native test suite',
    },
  })
  const reportSteps = new Map<string, string>()
  let blocked = false
  let failed = false
  for (const c of input.result.cases) {
    const member = membership.get(c.caseId)!
    const mappings = input.artifact.artifact.stepMappings.filter(m => m.caseId === c.caseId)
    if (mappings.length !== c.steps.length || mappings.some((m, i) => m.stepId !== c.steps[i].stepId))
      throw Error('Native report step identity changed.')
    const diagnostics = c.steps.map((step, index) => {
      if (!('diagnostic' in step) || step.diagnostic === undefined) return null
      if (step.status !== 'passed' || mappings[index].action.id !== 'browser.data.diagnostics.log.stored.variable')
        throw Error('Native variable diagnostic is not bound to an explicit successful log Action.')
      return JSON.stringify(nativeVariableDiagnostic.parse(step.diagnostic))
    })
    const advancedMetrics = c.steps.map((step, i) => {
      const actionId = mappings[i].action.id
      const expected =
        actionId === 'browser.visual.compare.baseline'
          ? 'visual'
          : actionId === 'browser.accessibility.scan'
            ? 'accessibility'
            : undefined
      if (!('advancedMetric' in step) || step.advancedMetric === undefined) {
        if (expected && step.status === 'passed') throw Error('Required native metric is missing.')
        return null
      }
      const metric = advancedMetricSchema.parse(step.advancedMetric)
      if (step.status !== 'passed' || metric.kind !== expected)
        throw Error('Native metric does not match its reviewed Action.')
      return JSON.stringify(metric)
    })
    const scenario = await tx.reportScenario.create({
      data: {
        reportFeatureId: feature.id,
        name:
          input.artifact.artifact.cases.find(s => s.caseId === c.caseId)?.title ??
          run.engineNativeQualification!.caseTitle ??
          member.testCase.title,
        line: 0,
        keyword: 'Native test',
        type: 'native',
        cucumberId: c.caseId,
        steps: {
          create: c.steps.map((s, i) => ({
            keyword: 'WHEN',
            name: mappings[i].action.id,
            matchLocation: 'native:' + s.stepId,
            status:
              s.status === 'passed'
                ? 'PASSED'
                : s.status === 'failed'
                  ? 'FAILED'
                  : s.status === 'skipped'
                    ? 'SKIPPED'
                    : 'UNDEFINED',
            duration: String(Math.round((s.durationMs ?? 0) * 1e6)),
            nativeDiagnosticJson: diagnostics[i],
            nativeAdvancedMetricJson: advancedMetrics[i],
            ...(s.status === 'skipped' && s.skipReason ? { nativeFlowSkipReason: s.skipReason } : {}),
            errorMessage:
              s.status === 'failed'
                ? 'Native assertion failed.'
                : s.status === 'error'
                  ? 'Native execution error.'
                  : null,
            order: i + 1,
          })),
        },
      },
      include: { steps: true },
    })
    for (const step of scenario.steps) {
      const id = step.matchLocation?.slice('native:'.length)
      if (!id) throw Error('Native report step mapping unavailable.')
      reportSteps.set(JSON.stringify([c.caseId, id]), step.id)
    }
    const duration = c.steps.reduce((sum, s) => sum + (s.durationMs ?? 0), 0)
    await tx.reportTestCase.create({
      data: {
        reportId: report.id,
        testRunTestCaseId: member.id,
        testCaseId: c.caseId,
        reportScenarioId: scenario.id,
        duration: String(Math.round(duration * 1e6)),
      },
    })
    await tx.testRunTestCase.update({
      where: { id: member.id },
      data: {
        status: 'COMPLETED',
        result: c.status === 'passed' ? 'PASSED' : c.status === 'failed' ? 'FAILED' : 'UNTESTED',
      },
    })
    failed ||= c.status === 'failed'
    blocked ||= c.status === 'error' || c.status === 'skipped'
  }
  if (input.artifacts)
    await persistNativeRunArtifacts(tx, {
      receipt: run.engineNativeQualification!,
      retained: input.artifact,
      result: input.result,
      artifacts: input.artifacts,
      reportSteps,
    })
  const terminal = await tx.testRun.updateMany({
    where: { id: run.id, status: 'RUNNING', result: 'PENDING' },
    data: {
      status: 'COMPLETED',
      result: blocked ? 'BLOCKED' : failed ? 'FAILED' : 'PASSED',
      evidenceHealth: blocked ? 'infrastructure_failure' : 'valid',
      completedAt: input.completedAt,
    },
  })
  if (terminal.count !== 1) throw Error('Native TestRun changed before completion.')
  return report.id
}
