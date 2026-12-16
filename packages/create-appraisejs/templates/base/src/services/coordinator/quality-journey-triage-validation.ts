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
function fullyEvidencedPass(run: TriageInput['runs'][number]) {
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
  if (
    !same(
      report.findings.map(f => f.testRunId),
      material.map(r => r.testRunId),
    ) ||
    new Set(report.findings.map(f => f.findingId)).size !== report.findings.length
  )
    fail('Every material outcome requires exactly one primary finding; finding IDs must be unique.')
  for (const finding of report.findings) validateFinding(finding, input)
  validateCoverage(report, input)
  const remediationError = triageRemediationError(report)
  if (remediationError) fail(remediationError)
}

function validateFinding(finding: QualityJourneyTriageReport['findings'][number], input: TriageInput) {
  const run = input.runs.find(r => r.testRunId === finding.testRunId)!
  const scenario = input.scenarios.find(s => s.revisionId === run.scenarioRevisionId)!
  if (
    finding.evidenceReceiptId !== run.evidenceReceiptId ||
    finding.scenarioRevisionId !== run.scenarioRevisionId ||
    !same(finding.requirementIds, scenario.intent.requirementIds ?? [])
  )
    fail('Finding run, evidence, scenario, or requirement linkage differs from accepted lineage.')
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

// Managed review also checks the cited step against the parsed sealed report.
// The canonical gate independently checks the requirement, criterion and run lineage.
export function verifiedCoverage(
  row: Pick<QualityJourneyTriageReport['coverage'][number], 'requirementId' | 'testRunIds' | 'verifiedChecks'>,
  input: TriageInput,
  reports?: { testRunId: string; passed: boolean; steps: { status: string }[] }[],
) {
  const criteria = coverageCriteria(input.analysis.content)
  const required = new Map<number, Map<string, number[] | undefined>>()
  for (const scenario of input.scenarios) {
    if (!scenario.intent.requirementIds?.includes(row.requirementId)) continue
    for (const entry of Array.isArray(scenario.intent.coverageChecks) ? scenario.intent.coverageChecks : []) {
      const parsed = coverageCheckSchema.safeParse(entry)
      if (!parsed.success) continue
      const { criterionIndex } = parsed.data
      const criterion = criteria[criterionIndex]
      if (!criterion || (criterion.requirementId && criterion.requirementId !== row.requirementId)) continue
      const ids = required.get(criterionIndex) ?? new Map<string, number[] | undefined>()
      ids.set(scenario.revisionId, scenario.assertionSteps?.[parsed.data.assertionStepIndex])
      required.set(criterionIndex, ids)
    }
  }
  const references = row.verifiedChecks ?? []
  return (
    required.size > 0 &&
    references.length === required.size &&
    references.every(ref => {
      const run = input.runs.find(r => r.testRunId === ref.testRunId)
      const report = reports?.find(r => r.testRunId === ref.testRunId)
      if (reports && (!report?.passed || report.steps[ref.reportStepIndex]?.status.toLowerCase() !== 'passed'))
        return false
      if (!run || !row.testRunIds.includes(run.testRunId)) return false
      const sources = required.get(ref.criterionIndex)
      if (!sources?.has(run.scenarioRevisionId)) return false
      const indices = sources.get(run.scenarioRevisionId)
      return !!indices?.includes(ref.reportStepIndex) && required.delete(ref.criterionIndex)
    })
  )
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
      !same(
        coverage.testRunIds,
        runs.map(r => r.testRunId),
      )
    )
      fail('Coverage scenario and run sets differ from exact accepted lineage.')
    const findings = report.findings.filter(f => coverage.testRunIds.includes(f.testRunId))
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
