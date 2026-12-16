import type { ConversationJourneyEvidenceRun } from '@/services/conversation/conversation-journey-evidence'

export const outcomes = {
  PASSED: { label: 'Passed', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
  SKIPPED: { label: 'Skipped', tone: 'neutral' },
  UNVERIFIED: { label: 'Unverified', tone: 'warning' },
} as const

export const unverifiedReasons: Record<NonNullable<ConversationJourneyEvidenceRun['reason']>, string> = {
  RUN_CANCELLED: 'The run was cancelled before Appraise could verify the outcome.',
  RUN_IN_PROGRESS: 'The run is still in progress.',
  EVIDENCE_MISSING: 'Appraise has no sealed evidence for this run.',
  EVIDENCE_INVALID: 'Appraise could not verify the recorded evidence.',
  REPORT_MISSING: 'The recorded run has no report.',
  REPORT_AMBIGUOUS: 'Appraise could not identify one report for this run.',
  REPORT_INCOMPLETE: 'Step evidence is incomplete.',
  OUTCOME_UNCORROBORATED: 'The report does not confirm the recorded outcome.',
}
