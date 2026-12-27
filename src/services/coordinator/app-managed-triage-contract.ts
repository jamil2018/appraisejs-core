import { coverageGaps } from '@/lib/quality-journey/requirement-coverage'
import { reconcileCoverageOutcomes, supportedChecks, verifiedCoverage } from './quality-journey-triage-validation'
import type { TriageInput } from './quality-journey-triage-input'
import type { reviewSealedRuns } from './app-managed-operator-triage'
import { z } from 'zod'
import { zodToJsonSchema } from './worker-json-schema'
import { qualityJourneyTriageEvidenceReadSchema, qualityJourneyTriageReportSchema } from '@/lib/quality-journey'
import type { CanonicalMcpDefinition } from '@/lib/quality-journey/managed-worker-gateway'
import { triageRemediationError } from './quality-journey-triage-validation'

const idempotencyKey = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._:-]+$/)
const appManagedTriageReportContentSchema = qualityJourneyTriageReportSchema.omit({
  schemaVersion: true,
  reportRevisionId: true,
  executionCycleId: true,
  cycleId: true,
  predecessorReportRevisionId: true,
  inputHash: true,
})
export const appManagedTriageOutputSchema = z
  .object({
    toolName: z.literal('quality_journey_triage_submit'),
    arguments: z.object({ idempotencyKey, report: appManagedTriageReportContentSchema }).strict(),
  })
  .strict()

/** The optional action proposal is distinct from the report's findings and advice. */
export function compileAppManagedTriageOutput(
  value: unknown,
  input: TriageInput,
  runs: ReturnType<typeof reviewSealedRuns>,
): z.infer<typeof appManagedTriageOutputSchema> {
  const call = appManagedTriageOutputSchema.parse(value)
  const report = call.arguments.report
  // Require a second review against the sealed assertion, independent of the
  // designer's mapping. An unsubstantiated pass is safe to publish as a gap.
  const gaps = coverageGaps(input)
  let withheld = false
  for (const row of report.coverage) {
    if (row.outcome !== 'PASSED') continue
    if (row.verifiedChecks) row.verifiedChecks = supportedChecks(row, input, runs)
    const supported = verifiedCoverage(row, input, runs)
    const gap = gaps.find(g => g.requirementId === row.requirementId)
    if (gap || !supported) {
      row.outcome = 'NOT_EVALUATED'
      row.rationale = gap?.reason ?? 'The report does not identify a passing assertion for each approved outcome.'
      delete row.verifiedChecks
      withheld = true
    }
  }
  reconcileCoverageOutcomes(report, input)
  if (withheld)
    report.summary =
      'Some required behavior remains unverified. Review the missing evidence before accepting the results.'
  if (triageRemediationError(report)) delete report.remediation
  return call
}

export const appManagedTriageDefinitions: readonly CanonicalMcpDefinition[] = [
  { kind: 'tool', name: 'quality_journey_triage_get', inputSchema: zodToJsonSchema(z.object({}).strict()) },
  {
    kind: 'tool',
    name: 'quality_journey_triage_evidence_read',
    inputSchema: zodToJsonSchema(
      qualityJourneyTriageEvidenceReadSchema.pick({
        receiptId: true,
        artifactKind: true,
        offset: true,
        limit: true,
      }),
    ),
  },
  {
    kind: 'tool',
    name: 'quality_journey_triage_submit',
    inputSchema: zodToJsonSchema(
      z
        .object({
          idempotencyKey,
          report: qualityJourneyTriageReportSchema.omit({ inputHash: true }),
        })
        .strict(),
    ),
  },
]
