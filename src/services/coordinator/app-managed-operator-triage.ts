import { verifiedCoverage } from './quality-journey-triage-validation'
import { coverageCheckSchema } from '@/lib/quality-journey/scenario-contracts'
import { coverageGaps, coverageCriteria } from '@/lib/quality-journey/requirement-coverage'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import { parseCucumberReportText } from '@/lib/test-run/report-parser'
import { assertOperatorAutomationLocatorAuthority } from './app-managed-automation-operator-authority'
import { ServiceError } from '@/services/shared/errors'
import type { QualityJourneyTriageReport } from '@/lib/quality-journey'
import type { TriageInput } from './quality-journey-triage-input'
import type { readAppManagedTriageEvidence } from './app-managed-triage-evidence'

/** A completed operator replacement authorizes evidence review, never another native dispatch. */
export async function hasOperatorPreparation(
  scope: { journeyId: string; targetProjectId: string; cycleId: string },
  tx: Prisma.TransactionClient,
) {
  const prepared = await tx.qualityJourneyAutomationMaterialization.findMany({
    where: { ...scope, status: 'MATERIALIZED', attempt: { status: 'COMPLETED', replacesAttemptId: { not: null } } },
    select: { workItemId: true, attemptId: true },
  })
  for (const material of prepared) {
    try {
      await assertOperatorAutomationLocatorAuthority({ ...scope, ...material }, tx)
      return true
    } catch (error) {
      if (!(error instanceof ServiceError && error.code === 'CONFLICT')) throw error
    }
  }
  return false
}

const note = z.string().trim().min(1).max(2000)
export const operatorFindingSchema = z
  .object({
    testRunId: z.string().min(1),
    scenarioRevisionId: z.string().min(1).optional(),
    kind: z.enum([
      'TARGET_DEFECT',
      'INCONCLUSIVE',
      'VALIDATION_REALIZATION_DEFECT',
      'APPRAISE_RUNTIME_DEFECT',
      'ENVIRONMENT_OR_DATA_DEFECT',
    ]),
    observation: note,
    expectation: note,
    nextAction: note,
  })
  .strict()
export type OperatorFinding = z.infer<typeof operatorFindingSchema>

function sealedScenarios(text?: string) {
  if (!text) return []
  try {
    return parseCucumberReportText(text, 'sealed report', true).features.flatMap(f => f.scenarios)
  } catch {
    // A malformed report cannot support a target defect attribution.
    return []
  }
}

export function reviewSealedRuns(
  input: TriageInput,
  artifacts: Awaited<ReturnType<typeof readAppManagedTriageEvidence>>,
) {
  const reports = new Map(
    artifacts.filter(a => a.artifactKind === 'report').map(a => [a.receiptId, sealedScenarios(a.text)]),
  )
  return input.runs.map(run => {
    const report = reports.get(run.evidenceReceiptId) ?? []
    const matches = run.testCaseId
      ? report.filter(scenario => {
          const ids = scenario.tags.filter(t => t.name.startsWith('@tc_'))
          return ids.length === 1 && ids[0].name === '@tc_' + run.testCaseId
        })
      : report
    const scenario = input.scenarios.find(s => s.revisionId === run.scenarioRevisionId)!
    const complete =
      run.evidence.evidenceHealth === 'valid' &&
      Array.isArray(run.evidence.missingArtifacts) &&
      !run.evidence.missingArtifacts.length
    const steps = (matches.length === 1 ? matches[0].steps : []).map(step => ({
      name: step.name.slice(0, 500),
      status: step.status,
      publicComparison: step.publicComparison,
      error: step.errorMessage?.slice(0, 1000),
    }))
    return {
      testRunId: run.testRunId,
      evidenceReceiptId: run.evidenceReceiptId,
      scenarioRevisionId: run.scenarioRevisionId,
      title: String(scenario.intent.title ?? run.scenarioRevisionId),
      requirementIds: scenario.intent.requirementIds ?? [],
      passed: complete && run.evidence.result === 'PASSED' && run.evidence.status === 'COMPLETED',
      canAttributeTargetFailure:
        complete && run.evidence.result === 'FAILED' && steps.some(s => s.status.toLowerCase() === 'failed'),
      steps,
    }
  })
}

export function composeOperatorReport(
  input: TriageInput,
  runs: ReturnType<typeof reviewSealedRuns>,
  notes: OperatorFinding[],
) {
  const material = runs.filter(r => !r.passed)
  const key = (r: { testRunId: string; scenarioRevisionId?: string }) =>
    JSON.stringify([r.testRunId, r.scenarioRevisionId])
  if (notes.length !== material.length || new Set(notes.map(key)).size !== notes.length)
    throw new ServiceError('Review each material run outcome once.', 'VALIDATION')
  const findings: QualityJourneyTriageReport['findings'] = material.map(run => {
    const grouped = runs.some(r => r.testRunId === run.testRunId && r.scenarioRevisionId !== run.scenarioRevisionId)
    const note = notes.find(
      n =>
        n.testRunId === run.testRunId &&
        (n.scenarioRevisionId === run.scenarioRevisionId || (!n.scenarioRevisionId && !grouped)),
    )
    if (!note || (note.kind === 'TARGET_DEFECT' && !run.canAttributeTargetFailure))
      throw new ServiceError('This attribution requires a matching sealed failed test.', 'VALIDATION')
    const failed = run.steps.find(s => s.status.toLowerCase() === 'failed')
    return {
      findingId:
        'finding_' +
        hashCanonical([run.testRunId, run.evidenceReceiptId, ...(grouped ? [run.scenarioRevisionId] : [])]).slice(
          7,
          31,
        ),
      testRunId: run.testRunId,
      evidenceReceiptId: run.evidenceReceiptId,
      scenarioRevisionId: run.scenarioRevisionId,
      requirementIds: run.requirementIds,
      kind: note.kind,
      targetOutcome: note.kind === 'TARGET_DEFECT' ? 'FAILED' : 'NOT_EVALUATED',
      confidence: note.kind === 'INCONCLUSIVE' ? 'LOW' : 'HIGH',
      rationale: note.observation,
      competingHypotheses: [],
      unresolved: note.kind === 'INCONCLUSIVE',
      postmortem: {
        observation: note.observation,
        expectedBehavior: note.expectation,
        causalAnalysis: failed ? 'Failed test step: ' + failed.name : 'See the sealed run evidence.',
        nextAction: note.nextAction,
      },
    }
  })
  const gaps = coverageGaps(input)
  const criteria = coverageCriteria(input.analysis.content)
  const coverage: QualityJourneyTriageReport['coverage'] = input.analysis.content.requirements.map(req => {
    const scenarioRevisionIds = input.scenarios
      .filter(s => s.intent.requirementIds?.includes(req.requirementId))
      .map(s => s.revisionId)
    const relevant = runs.filter(r => scenarioRevisionIds.includes(r.scenarioRevisionId))
    const matching = findings.filter(f => f.requirementIds.includes(req.requirementId))
    const gap = gaps.find(g => g.requirementId === req.requirementId)
    const verifiedChecks: NonNullable<QualityJourneyTriageReport['coverage'][number]['verifiedChecks']> = []
    for (const run of relevant) {
      const source = input.scenarios.find(s => s.revisionId === run.scenarioRevisionId)
      if (!source?.assertionSteps || !Array.isArray(source.intent.coverageChecks)) continue
      for (const raw of source.intent.coverageChecks) {
        const parsed = coverageCheckSchema.safeParse(raw)
        if (!parsed.success) continue
        const { criterionIndex, assertionStepIndex } = parsed.data
        const criterion = criteria[criterionIndex]
        if (
          !criterion ||
          (criterion.requirementId && criterion.requirementId !== req.requirementId) ||
          verifiedChecks.some(c => c.criterionIndex === criterionIndex)
        )
          continue
        const step = source.assertionSteps[assertionStepIndex]?.findLast(
          i => run.steps[i]?.status.toLowerCase() === 'passed',
        )
        if (step === undefined || !run.steps[step].name.trim()) continue
        verifiedChecks.push({
          criterionIndex,
          testRunId: run.testRunId,
          scenarioRevisionId: run.scenarioRevisionId,
          reportStepIndex: step,
          observation: run.steps[step].name,
        })
      }
    }
    const row = {
      requirementId: req.requirementId,
      scenarioRevisionIds,
      testRunIds: [...new Set(relevant.map(r => r.testRunId))],
      verifiedChecks,
    }
    const allPassed =
      !gap &&
      !!relevant.length &&
      relevant.every(r => r.passed) &&
      scenarioRevisionIds.every(s => relevant.some(r => r.scenarioRevisionId === s)) &&
      verifiedCoverage(row, input, runs)
    return {
      ...(allPassed && { verifiedChecks }),
      requirementId: req.requirementId,
      scenarioRevisionIds,
      testRunIds: row.testRunIds,
      outcome: matching.some(f => f.unresolved)
        ? 'UNRESOLVED'
        : matching.some(f => f.targetOutcome === 'FAILED')
          ? 'FAILED'
          : allPassed
            ? 'PASSED'
            : 'NOT_EVALUATED',
      rationale:
        matching
          .map(f => f.rationale)
          .join(' ')
          .slice(0, 8000) ||
        gap?.reason ||
        (allPassed ? 'All assigned scenarios passed with sealed evidence.' : 'Coverage was not established.'),
    }
  })
  return {
    summary: findings.length
      ? findings
          .map(f => f.rationale)
          .join(' ')
          .slice(0, 8000)
      : coverage.some(c => c.outcome !== 'PASSED')
        ? 'The recorded checks passed, but required behavior is still unverified.'
        : 'All assigned test runs passed with sealed evidence.',
    findings,
    coverage,
    residualRisks: [],
    recommendations: findings.length
      ? Array.from(new Set(findings.map(f => f.postmortem.nextAction))).slice(0, 128)
      : ['Retain the sealed evidence for this run.'],
  }
}
