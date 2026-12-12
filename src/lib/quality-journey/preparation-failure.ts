import { z } from 'zod'
import {
  approvedActionChanged,
  approvedAssertionChanged,
  approvedAssertionNeedsReview,
} from './approved-browser-assertions'

const stages = {
  NATIVE_SEND: 'The assistant response did not finish.',
  OUTPUT_VALIDATION: 'The assistant response did not match the preparation format.',
  SEMANTIC_VALIDATION: 'Appraise rejected the proposed mapping before submitting it for preparation.',
  CANONICAL_SUBMISSION: 'Appraise could not confirm the preparation submission.',
  REVIEW_PUBLICATION: 'Appraise could not confirm that the review was published.',
} as const

const changedStepsReason = 'Automation changed the approved scenario steps.'
const interactiveLocatorReason = 'Supplemental selectors are limited to noninteractive observation operations.'
const unresolvedLocatorReason =
  'Runtime locator requirements need an exact reviewed supplemental selector or frozen locator.'
const unfrozenLocatorReasons = new Set([
  'Automation selected a locator outside the frozen resources.',
  'Automation selected a locator outside the frozen resources or canonical operation.',
])

// These are fixed service diagnostics. Do not render provider text, raw validation data, or retained proposals.
const mappingDetails = new Set([
  'Preparation output changed its fixed submission identity.',
  'Preparation output changed its assigned role.',
  'Automation must cover every approved scenario exactly once.',
  changedStepsReason,
  approvedActionChanged,
  approvedAssertionChanged,
  approvedAssertionNeedsReview,
  'Automation selected a binding outside the frozen resources.',
  ...unfrozenLocatorReasons,
  'Automation locator semantics are invalid.',
  'Automation inputs do not match the selected canonical operation.',
  'Automation input values do not match the selected Step Definition.',
  'Automation encoded JSON value is invalid.',
  'A provider cannot supply its own preparation evidence digest.',
  interactiveLocatorReason,
  unresolvedLocatorReason,
  'The agent did not confirm the exact verified correction plan.',
])

const scenarioNumber = z.number().int().min(1).max(512)
const stepMismatchSchema = z.union([
  z.object({ scenario: scenarioNumber, reason: z.enum(['MIXED_REFERENCES', 'OUTSIDE_APPROVAL']) }),
  z.object({
    scenario: scenarioNumber,
    reason: z.enum(['OMITTED', 'OUT_OF_ORDER']),
    steps: z.array(z.number().int().min(1).max(128)).min(1).max(128),
  }),
])

function preparationDetail(stage: string, rejection?: { kind?: unknown; message?: string }) {
  if (stage !== 'SEMANTIC_VALIDATION') return null
  if (rejection?.kind === 'SCHEMA') return 'The mapping did not satisfy the approved preparation schema.'
  return rejection?.kind === 'CANONICAL' && mappingDetails.has(rejection.message ?? '') ? rejection.message : null
}

function locatorIssueForDetail(detail: string | null | undefined) {
  if (detail === interactiveLocatorReason) return 'INTERACTIVE'
  if (detail === unresolvedLocatorReason) return 'UNRESOLVED'
  if (detail && unfrozenLocatorReasons.has(detail)) return 'OUTSIDE_APPROVAL'
}

export function readPreparationFailure(marker: string | null) {
  if (!marker) return null
  try {
    const failure = JSON.parse(marker)
    const stage = failure?.stage
    if (!Object.hasOwn(stages, stage) || failure.reason !== `${stage}_DID_NOT_COMPLETE`) return null
    const rejection = failure.rejection
    const detail = preparationDetail(stage, rejection) ?? null
    const locatorIssue = locatorIssueForDetail(detail)
    const stepIssue =
      detail === changedStepsReason ||
      detail === approvedActionChanged ||
      detail === approvedAssertionChanged ||
      detail === approvedAssertionNeedsReview
    const stepMismatch =
      detail === changedStepsReason ? stepMismatchSchema.safeParse(rejection.approvedStepMismatch).data : undefined
    return {
      summary: stages[stage as keyof typeof stages],
      detail,
      ...(stepIssue ? { stepIssue: true as const } : {}),
      ...(stepMismatch ? { stepMismatch } : {}),
      ...(detail === approvedAssertionNeedsReview ? { requiresScenarioReview: true as const } : {}),
      ...(locatorIssue ? { locatorIssue } : {}),
    }
  } catch {
    return null
  }
}
