import { grokDispatchIdentity } from './grok-journey-binding'
import type { Prisma, QualityJourney, QualityJourneyWorkAttempt } from '@prisma/client'
import { z } from 'zod'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import type { AppManagedScenarioAutomationRole } from './app-managed-scenario-automation-contract'
import { hasUnreconciledProviderEffects } from './quality-journey-provider-recovery'

export function matchesFields(actual: object, expected: object) {
  const values = actual as Record<string, unknown>
  return Object.entries(expected).every(([key, value]) => values[key] === value)
}
export async function originalClaimMatches(
  attempt: QualityJourneyWorkAttempt,
  input: { journeyId: string; targetProjectId: string; role: AppManagedScenarioAutomationRole },
  key: string,
  client: Prisma.TransactionClient,
) {
  const claim = await client.qualityJourneyExternalWorkClaimReceipt.findUnique({ where: { attemptId: attempt.id } })
  if (!claim || !claim.idempotencyKey.endsWith(':claim')) return false
  const receipt = JSON.parse(claim.receiptJson)
  return (
    matchesFields(claim, {
      journeyId: input.journeyId,
      targetProjectId: input.targetProjectId,
      role: input.role,
      workItemId: attempt.workItemId,
      authorizationId: attempt.authorizationId,
      protocol: 'EXTERNAL_V1',
      principalId: `appraise-local:${input.targetProjectId}`,
      principalAssurance: 'PROJECT_CREDENTIAL_ONLY',
      assignmentGeneration: attempt.assignmentGeneration,
      leaseId: attempt.leaseId,
    }) &&
    matchesFields(attempt, {
      executionMode: 'EXTERNAL_V1',
      externalPrincipalId: claim.principalId,
      externalPrincipalAssurance: claim.principalAssurance,
      assignmentId: receipt.assignmentId,
    }) &&
    hashCanonical(receipt) === claim.receiptHash &&
    key === `${claim.idempotencyKey.slice(0, -6)}:submit`
  )
}

const acpIdentity = z.object({
  provider: z.literal('CURSOR'),
  protocol: z.literal('cursor-acp/v1'),
  accountFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  bundleSha256: z.string().regex(/^[a-f0-9]{64}$/),
})
const cursorIdentity = z.union([acpIdentity, grokDispatchIdentity.extend({ provider: z.literal('CURSOR') })])
export function designerCleanupEvidence(attempt: QualityJourneyWorkAttempt) {
  return JSON.parse(attempt.managedDispatchIdentityJson!).protocol === 'cursor-sdk/v1'
    ? 'CURSOR_SDK_DISPOSED'
    : 'CURSOR_ACP_WORKER_RELEASED'
}
const interruptedDesign = z
  .object({
    state: z.literal('UNKNOWN'),
    stage: z.literal('NATIVE_SEND'),
    reason: z.literal('NATIVE_SEND_DID_NOT_COMPLETE'),
    senderCleanupVerified: z.boolean(),
    recoveryEligible: z.literal(false),
    canonicalSubmissionStarted: z.literal(false),
    submissionIdempotencyKey: z.string().regex(/^app-preparation:[a-f0-9]{64}:submit$/),
    rejection: z.object({ kind: z.literal('UNCLASSIFIED') }).strict(),
    detail: z.literal('Grok Build sender did not complete; the original outcome may be unknown.'),
  })
  .strict()

// The old Designer recorded cleanup only for Codex. For this exact ACP failure, the
// worker slot was armed atomically with dispatch and can be released only on child
// close. The pool deadline has a different (CANONICAL) rejection. Age proves nothing.
export async function canRetryInterruptedDesign(
  journey: QualityJourney,
  attempt: QualityJourneyWorkAttempt,
  tx: Prisma.TransactionClient,
) {
  if (
    journey.managedWorkerProvider !== 'CURSOR' ||
    attempt.dispatchAdapterId !== 'APP_SERVER_LOCAL_V1_PREPARATION_TEST_SCENARIO_DESIGNER' ||
    !attempt.managedWorkerPoolDispatch ||
    !attempt.failureJson ||
    !attempt.assignmentId ||
    !attempt.authorizationId ||
    attempt.resultJson ||
    attempt.resultHash ||
    attempt.dispatchKey ||
    attempt.spawnRequestJson ||
    attempt.spawnReceiptJson ||
    !cursorIdentity.safeParse(JSON.parse(attempt.managedDispatchIdentityJson ?? 'null')).success
  )
    return false
  const marker = interruptedDesign.safeParse(JSON.parse(attempt.failureJson))
  if (
    !marker.success ||
    (designerCleanupEvidence(attempt) === 'CURSOR_SDK_DISPOSED' && !marker.data.senderCleanupVerified)
  )
    return false
  const scope = { journeyId: journey.id, targetProjectId: journey.targetProjectId }
  if (
    !(await originalClaimMatches(
      attempt,
      { ...scope, role: 'TEST_SCENARIO_DESIGNER' },
      marker.data.submissionIdempotencyKey,
      tx,
    ))
  )
    return false
  const [busy, slot, accepted, submitted, run] = await Promise.all([
    hasUnreconciledProviderEffects(scope, tx),
    tx.qualityJourneyManagedWorkerSlot.count({ where: { attemptId: attempt.id } }),
    tx.qualityJourneyExternalSubmissionAcceptance.count({ where: { attemptId: attempt.id } }),
    tx.qualityJourneyScenarioPortfolioRevision.count({ where: { submittedAttemptId: attempt.id } }),
    tx.qualityJourneyProviderRun.count({ where: { workItemId: attempt.workItemId } }),
  ])
  return !busy && !slot && !accepted && !submitted && !run
}
