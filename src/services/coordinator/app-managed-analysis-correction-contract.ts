import { z } from 'zod'
import { utcTimestamp } from '@/lib/wire-timestamp'
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/)
export const appManagedAnalysisCorrectionIssuanceSchema = z
  .object({
    schemaVersion: z.literal('appraise.analysis-correction-issuance/v1'),
    workItemId: z.string(),
    cycleId: z.string(),
    predecessorAttemptId: z.string(),
    predecessorWorkItemId: z.string(),
    predecessorAssignmentHash: digest,
    predecessorAuthorizationId: z.string(),
    authorizationId: z.string(),
    inputHash: digest,
    inputArtifactRefsJson: z.string(),
    advisoryInputRefsJson: z.string(),
    failureJson: z.string(),
    failureHash: digest,
    reuseProposalHash: digest.optional(),
    browserRetry: z.literal(true).optional(),
    interruptedNativeSend: z.literal(true).optional(),
    successorAttempt: z.number().int().positive(),
    issuedWorkItemVersion: z.number().int().nonnegative(),
    coordinatorSessionId: z.string(),
    coordinatorGeneration: z.number().int().positive(),
    dispatchReservedAt: z.string(),
    dispatchStartedAt: z.string(),
    diagnostics: z.object({ stage: z.string(), detail: z.string().optional(), rejection: z.unknown().optional() }),
  })
  .strict()

// A consumed dispatch alone is never proof that the provider wasn't called.
export const browserFailure = z
  .object({
    stage: z.literal('PAGE_EVIDENCE'),
    state: z.literal('UNKNOWN'),
    reason: z.literal('PAGE_EVIDENCE_DID_NOT_COMPLETE'),
    senderCleanupVerified: z.literal(false),
    nativeSendStarted: z.literal(false),
    recoveryEligible: z.literal(false),
    activity: z
      .object({
        kind: z.literal('INSPECTING'),
        at: utcTimestamp,
        path: z.string(),
        retry: z.union([z.literal(1), z.literal(2)]).optional(),
      })
      .strict(),
    detail: z.literal('Browser exploration could not verify a public page. Check the environment and starting URL.'),
    rejection: z.union([
      z.object({ kind: z.literal('UNCLASSIFIED') }).strict(),
      z
        .object({
          kind: z.literal('CANONICAL'),
          code: z.literal('CONFLICT'),
          message: z.literal('Browser exploration could not read a public page.'),
        })
        .strict(),
    ]),
    browserIssue: z
      .enum([
        'FRAME_PRESENT',
        'UNSTABLE_PAGE',
        'CAPTURE_UNAVAILABLE',
        'NO_PUBLIC_CONTROLS',
        'UNREACHABLE',
        'SIGN_IN_REQUIRED',
        'REDIRECT_BLOCKED',
        'BLOCKED',
        'INCOMPLETE',
      ])
      .optional(),
  })
  .strict()

export const environmentRejection = z.object({
  kind: z.literal('CANONICAL'),
  code: z.literal('CONFLICT'),
  message: z.literal('Analysis charter does not trace supplied intake fields: environmentIds.'),
})
