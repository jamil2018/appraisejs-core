import { coverageCheckSchema } from '@/lib/quality-journey/scenario-contracts'
import { coverageCriteria, coverageGaps } from '@/lib/quality-journey/requirement-coverage'
import type { QualityJourneyTriageReport } from '@/lib/quality-journey'
import { ServiceError } from '@/services/shared/errors'
import type { TriageInput } from './quality-journey-triage-input'

const fail = (message: string): never => {
  throw new ServiceError(message, 'CONFLICT')
}
const same = (a: string[], b: string[]) =>
  a.length === b.length && new Set(a).size === a.length && [...a].sort().every((v, i) => v === [...b].sort()[i])
const outcomeKey = (row: { testRunId: string; scenarioRevisionId: string }) =>
  JSON.stringify([row.testRunId, row.scenarioRevisionId])
export function fullyEvidencedPass(run: TriageInput['runs'][number]) {
  return (
    run.evidence.result === 'PASSED' &&
    run.evidence.status === 'COMPLETED' &&
    run.evidence.evidenceHealth === 'valid' &&
    Array.isArray(run.evidence.missingArtifacts) &&
    run.evidence.missingArtifacts.length === 0
  )
}

/** Every material outcome has one primary attribution; successful execution is
 * not silently promoted to requirement success when its evidence is invalid. */
export function validateQualityJourneyTriageReport(
  report: Pick<
    QualityJourneyTriageReport,
    'executionCycleId' | 'cycleId' | 'predecessorReportRevisionId' | 'findings' | 'coverage' | 'remediation'
  >,
  input: TriageInput,
) {
  if (
    report.executionCycleId !== input.executionCycleId ||
    report.cycleId !== input.cycleId ||
    report.predecessorReportRevisionId !== input.predecessorReport?.reportRevisionId
  )
    fail('Report source cycle or predecessor is outside the isolated assignment.')
  const material = input.runs.filter(run => !fullyEvidencedPass(run))
  for (const finding of report.findings) validateFinding(finding, input)
  if (
    !same(report.findings.map(outcomeKey), material.map(outcomeKey)) ||
    new Set(report.findings.map(f => f.findingId)).size !== report.findings.length
  )
    fail('Every material outcome requires exactly one primary finding; finding IDs must be unique.')
  validateCoverage(report, input)
  const remediationError = triageRemediationError(report)
  if (remediationError) fail(remediationError)
}

function validateFinding(finding: QualityJourneyTriageReport['findings'][number], input: TriageInput) {
  const run = input.runs.find(
    r => r.testRunId === finding.testRunId && r.scenarioRevisionId === finding.scenarioRevisionId,
  )
  const scenario = input.scenarios.find(s => s.revisionId === finding.scenarioRevisionId)
  if (
    !run ||
    !scenario ||
    finding.evidenceReceiptId !== run.evidenceReceiptId ||
    !same(finding.requirementIds, scenario.intent.requirementIds ?? [])
  )
    return fail('Finding run, evidence, scenario, or requirement linkage differs from accepted lineage.')
  if (finding.kind === 'TARGET_DEFECT' && !validFailedEvidence(run))
    fail('A target defect requires a failed run with complete valid sealed evidence.')
  if (finding.confidence === 'LOW' && !finding.unresolved) fail('Low-confidence attribution must remain unresolved.')
}

function validFailedEvidence(run: TriageInput['runs'][number]) {
  return (
    run.evidence.result === 'FAILED' &&
    run.evidence.evidenceHealth === 'valid' &&
    Array.isArray(run.evidence.missingArtifacts) &&
    run.evidence.missingArtifacts.length === 0
  )
}

export function triageRemediationError(
  report: Pick<QualityJourneyTriageReport, 'findings' | 'remediation'>,
): string | undefined {
  if (report.remediation) {
    const proposal = report.remediation
    const findings = report.findings.filter(f => proposal.findingIds.includes(f.findingId))
    if (
      findings.length !== proposal.findingIds.length ||
      findings.some(f => f.kind !== 'VALIDATION_REALIZATION_DEFECT' || f.unresolved)
    )
      return 'Automation remediation requires resolved automation-realization findings.'
    if (!same(proposal.scenarioRevisionIds, [...new Set(findings.map(f => f.scenarioRevisionId))]))
      return 'Remediation must name exactly the scenarios of its approved correction findings.'
  }
}

type CoverageRow = Pick<
  QualityJourneyTriageReport['coverage'][number],
  'requirementId' | 'testRunIds' | 'verifiedChecks'
>
type VerifiedCheck = NonNullable<CoverageRow['verifiedChecks']>[number]
type ReviewedRun = { testRunId: string; scenarioRevisionId?: string; passed: boolean; steps: { status: string }[] }
/** Allowed report step positions, by criterion and then by scenario revision. */
type RequiredChecks = Map<number, Map<string, number[] | undefined>>

function plannedChecks({ intent }: TriageInput['scenarios'][number]) {
  const entries: unknown[] = Array.isArray(intent.coverageChecks) ? intent.coverageChecks : []
  return entries.flatMap(entry => coverageCheckSchema.safeParse(entry).data ?? [])
}

function requiredChecks(row: CoverageRow, input: TriageInput): RequiredChecks {
  const criteria = coverageCriteria(input.analysis.content)
  const required: RequiredChecks = new Map()
  for (const scenario of input.scenarios.filter(s => s.intent.requirementIds?.includes(row.requirementId))) {
    for (const { criterionIndex, assertionStepIndex } of plannedChecks(scenario)) {
      const criterion = criteria[criterionIndex]
      if (!criterion || (criterion.requirementId && criterion.requirementId !== row.requirementId)) continue
      const ids = required.get(criterionIndex) ?? new Map<string, number[] | undefined>()
      ids.set(scenario.revisionId, scenario.assertionSteps?.[assertionStepIndex])
      required.set(criterionIndex, ids)
    }
  }
  return required
}

function citesPassingAssertion(
  ref: VerifiedCheck,
  row: CoverageRow,
  input: TriageInput,
  required: RequiredChecks,
  reports?: ReviewedRun[],
) {
  const candidates = input.runs.filter(r => r.testRunId === ref.testRunId)
  const run = ref.scenarioRevisionId
    ? candidates.find(r => r.scenarioRevisionId === ref.scenarioRevisionId)
    : candidates.length === 1
      ? candidates[0]
      : undefined
  if (!run || !row.testRunIds.includes(run.testRunId)) return false
  const report = reports?.find(
    r =>
      r.testRunId === ref.testRunId &&
      (r.scenarioRevisionId ? r.scenarioRevisionId === run.scenarioRevisionId : candidates.length === 1),
  )
  if (reports && (!report?.passed || report.steps[ref.reportStepIndex]?.status.toLowerCase() !== 'passed')) return false
  return !!required.get(ref.criterionIndex)?.get(run.scenarioRevisionId)?.includes(ref.reportStepIndex)
}

// Managed review also checks the cited step against the parsed sealed report.
// The canonical gate independently checks the requirement, criterion and run lineage.
export function verifiedCoverage(row: CoverageRow, input: TriageInput, reports?: ReviewedRun[]) {
  const required = requiredChecks(row, input)
  const references = row.verifiedChecks ?? []
  return (
    required.size > 0 &&
    references.length === required.size &&
    new Set(references.map(ref => ref.criterionIndex)).size === references.length &&
    references.every(ref => citesPassingAssertion(ref, row, input, required, reports))
  )
}

/**
 * One approved step often runs several assertions, so a reviewer can correctly
 * cite more than one for the same criterion. Keep one supported citation for
 * each criterion and name its scenario when a grouped run leaves only one.
 * A criterion without a supported citation stays uncited.
 */
export function supportedChecks(row: CoverageRow, input: TriageInput, reports: ReviewedRun[]): VerifiedCheck[] {
  const required = requiredChecks(row, input)
  const supported = new Map<number, VerifiedCheck>()
  for (const ref of row.verifiedChecks ?? []) {
    const sources = input.runs.filter(
      r => r.testRunId === ref.testRunId && required.get(ref.criterionIndex)?.has(r.scenarioRevisionId),
    )
    const check =
      !ref.scenarioRevisionId && sources.length === 1
        ? { ...ref, scenarioRevisionId: sources[0].scenarioRevisionId }
        : ref
    if (citesPassingAssertion(check, row, input, required, reports)) supported.set(check.criterionIndex, check)
  }
  return [...supported.values()]
}

function validateCoverage(report: Pick<QualityJourneyTriageReport, 'coverage' | 'findings'>, input: TriageInput) {
  const requirements = input.analysis.content.requirements.map(r => r.requirementId)
  if (
    !same(
      report.coverage.map(c => c.requirementId),
      requirements,
    )
  )
    fail('Coverage must account for every accepted requirement exactly once.')
  const gaps = coverageGaps(input)
  for (const coverage of report.coverage) {
    const scenarios = input.scenarios
      .filter(s => s.intent.requirementIds?.includes(coverage.requirementId))
      .map(s => s.revisionId)
    const runs = input.runs.filter(r => scenarios.includes(r.scenarioRevisionId))
    if (
      !same(coverage.scenarioRevisionIds, scenarios) ||
      !same(coverage.testRunIds, [...new Set(runs.map(r => r.testRunId))])
    )
      fail('Coverage scenario and run sets differ from exact accepted lineage.')
    const findings = report.findings.filter(f => scenarios.includes(f.scenarioRevisionId))
    const recorded = coverageOutcome(findings, runs, scenarios)
    const outcome =
      recorded === 'PASSED' &&
      (gaps.some(g => g.requirementId === coverage.requirementId) || !verifiedCoverage(coverage, input))
        ? 'NOT_EVALUATED'
        : recorded
    // A reviewer can withhold a pass when the assertions do not prove the
    // intended behavior, even if all the mechanical checks succeeded.
    if (outcome === 'PASSED' && coverage.outcome === 'NOT_EVALUATED') continue
    if (coverage.outcome !== outcome)
      fail('Coverage outcome overstates or contradicts sealed evidence and attribution.')
  }
}

/**
 * A requirement's outcome follows from the reviewer's own findings, so a wrong label for it must not
 * discard the review. Never derive a pass: only the reviewer can claim one.
 */
export function reconcileCoverageOutcomes(
  report: Pick<QualityJourneyTriageReport, 'coverage' | 'findings'>,
  input: TriageInput,
) {
  for (const row of report.coverage) {
    const scenarios = input.scenarios
      .filter(s => s.intent.requirementIds?.includes(row.requirementId))
      .map(s => s.revisionId)
    const outcome = coverageOutcome(
      report.findings.filter(f => scenarios.includes(f.scenarioRevisionId)),
      input.runs.filter(r => scenarios.includes(r.scenarioRevisionId)),
      scenarios,
    )
    if (outcome === 'PASSED' || outcome === row.outcome) continue
    row.outcome = outcome
    delete row.verifiedChecks
  }
}

function coverageOutcome(
  findings: QualityJourneyTriageReport['findings'],
  runs: TriageInput['runs'],
  scenarios: string[],
) {
  if (findings.some(f => f.unresolved)) return 'UNRESOLVED'
  if (findings.some(f => f.kind === 'TARGET_DEFECT')) return 'FAILED'
  const fullyCovered = runs.length > 0 && scenarios.every(id => runs.some(r => r.scenarioRevisionId === id))
  return fullyCovered && runs.every(fullyEvidencedPass) ? 'PASSED' : 'NOT_EVALUATED'
}
