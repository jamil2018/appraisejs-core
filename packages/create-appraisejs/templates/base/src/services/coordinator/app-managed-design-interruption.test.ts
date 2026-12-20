import { expect, it, vi } from 'vitest'
import type { Prisma, QualityJourney, QualityJourneyWorkAttempt } from '@prisma/client'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'

vi.mock('./quality-journey-provider-recovery', () => ({
  hasUnreconciledProviderEffects: vi.fn().mockResolvedValue(false),
}))

import { canRetryInterruptedDesign } from './app-managed-design-interruption'

const key = `app-preparation:${'a'.repeat(64)}`
const receipt = { assignmentId: 'assignment' }
const claim = {
  idempotencyKey: `${key}:claim`,
  journeyId: 'journey',
  targetProjectId: 'project',
  role: 'TEST_SCENARIO_DESIGNER',
  workItemId: 'work',
  authorizationId: 'authorization',
  protocol: 'EXTERNAL_V1',
  principalId: 'appraise-local:project',
  principalAssurance: 'PROJECT_CREDENTIAL_ONLY',
  assignmentGeneration: 1,
  leaseId: 'lease',
  receiptJson: JSON.stringify(receipt),
  receiptHash: hashCanonical(receipt),
}
const failure = {
  state: 'UNKNOWN',
  stage: 'NATIVE_SEND',
  reason: 'NATIVE_SEND_DID_NOT_COMPLETE',
  senderCleanupVerified: true,
  recoveryEligible: false,
  canonicalSubmissionStarted: false,
  submissionIdempotencyKey: `${key}:submit`,
  rejection: { kind: 'UNCLASSIFIED' },
  detail: 'Grok Build sender did not complete; the original outcome may be unknown.',
}
const journey = { id: 'journey', targetProjectId: 'project', managedWorkerProvider: 'CURSOR' } as QualityJourney
const attempt = {
  id: 'attempt',
  workItemId: 'work',
  authorizationId: 'authorization',
  assignmentId: 'assignment',
  assignmentGeneration: 1,
  leaseId: 'lease',
  executionMode: 'EXTERNAL_V1',
  externalPrincipalId: 'appraise-local:project',
  externalPrincipalAssurance: 'PROJECT_CREDENTIAL_ONLY',
  dispatchAdapterId: 'APP_SERVER_LOCAL_V1_PREPARATION_TEST_SCENARIO_DESIGNER',
  managedWorkerPoolDispatch: true,
  managedDispatchIdentityJson: JSON.stringify({
    provider: 'CURSOR',
    protocol: 'cursor-acp/v1',
    accountFingerprint: 'b'.repeat(64),
    bundleSha256: 'c'.repeat(64),
  }),
} as QualityJourneyWorkAttempt
const count = vi.fn().mockResolvedValue(0)
const tx = {
  qualityJourneyExternalWorkClaimReceipt: { findUnique: vi.fn().mockResolvedValue(claim) },
  qualityJourneyManagedWorkerSlot: { count },
  qualityJourneyExternalSubmissionAcceptance: { count },
  qualityJourneyScenarioPortfolioRevision: { count },
  qualityJourneyProviderRun: { count },
} as unknown as Prisma.TransactionClient

it('recognizes only the optional true app-owned navigation marker for cleaned Grok Designer interruption', async () => {
  expect(await canRetryInterruptedDesign(journey, { ...attempt, failureJson: JSON.stringify(failure) }, tx)).toBe(true)
  expect(
    await canRetryInterruptedDesign(
      journey,
      { ...attempt, failureJson: JSON.stringify({ ...failure, appOwnedNavigation: true }) },
      tx,
    ),
  ).toBe(true)
  for (const marker of [false, 'true', null])
    expect(
      await canRetryInterruptedDesign(
        journey,
        { ...attempt, failureJson: JSON.stringify({ ...failure, appOwnedNavigation: marker }) },
        tx,
      ),
    ).toBe(false)
  expect(
    await canRetryInterruptedDesign(
      journey,
      { ...attempt, failureJson: JSON.stringify({ ...failure, unrelated: true }) },
      tx,
    ),
  ).toBe(false)
})
