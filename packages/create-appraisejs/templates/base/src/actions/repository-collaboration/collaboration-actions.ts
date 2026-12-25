'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'

import { requireActiveProjectForMutation } from '@/lib/active-project'
import { collaborationRecordSchema } from '@/lib/repository-collaboration'
import {
  authorizeCollaborationOperation,
  connectCollaboration,
  cancelCollaborationOperation,
  createCollaborationHandoffTicket,
  decideCollaborationOperation,
  continueAcceptedCollaborationOperation,
  decideDivergentCollaborationProposal,
  mapCollaborationEnvironment,
  finishCollaborationOperation,
  getCollaborationStatus,
  prepareCollaborationOperation,
  recordCollaborationDirection,
  requireCollaborationOperationForProject,
  resolveDivergenceWithOwnChoices,
  issueCollaborationAuthorityReceipt,
  getSanitizedCollaborationAssignment,
  updateCollaborationPolicyFromLocalUi,
  retryCollaborationRemoteCheck,
} from '@/services/repository-collaboration'
import { ServiceError, serviceErrorToActionResponse, unknownErrorToActionResponse } from '@/services/shared/errors'
import type { ActionResponse } from '@/types/form/actionHandler'

const projectSchema = z.object({ targetProjectId: z.guid() }).strict()
const collaborationDigestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const connectSchema = projectSchema
  .extend({
    trackedBranch: z.string().trim().min(1).max(255),
    remoteName: z.string().trim().min(1).max(255).default('origin'),
    portableProjectId: z.string().trim().min(1).max(255).optional(),
  })
  .strict()
const prepareSchema = projectSchema
  .extend({
    intent: z.enum(['RECEIVE', 'PUBLISH']),
    idempotencyKey: z.string().trim().min(1).max(255),
  })
  .strict()
/** The exact review the engineer had open. */
const reviewedOperationSchema = projectSchema.extend({
  operationId: z.string().trim().min(1).max(200),
  expectedVersion: z.number().int().positive(),
  preparedDigest: collaborationDigestSchema,
})
const decisionSchema = reviewedOperationSchema
  .extend({
    decisions: z.array(
      z
        .object({
          recordKey: z.string().min(1),
          decision: z.enum(['KEEP_LOCAL', 'USE_INCOMING', 'EDIT']),
          editedRecord: collaborationRecordSchema.optional(),
        })
        .strict(),
    ),
  })
  .strict()
const permissionSchema = z.enum(['OBSERVE', 'PREPARE', 'INTEGRATE', 'COMMIT', 'PUSH', 'RESOLVE', 'ARCHIVE'])
const allowedPermissionsSchema = z.array(permissionSchema).max(7)
const executeSchema = reviewedOperationSchema
  .extend({
    /** Permissions the engineer was shown on the button they pressed. */
    allow: allowedPermissionsSchema.optional(),
    commitMessage: z.string().max(10_000).optional(),
  })
  .strict()
const allowSchema = reviewedOperationSchema
  .extend({
    allow: allowedPermissionsSchema.min(1),
  })
  .strict()
const ownResolutionSchema = reviewedOperationSchema
  .extend({
    decisions: z.array(
      z.object({ recordKey: z.string().min(1), decision: z.enum(['KEEP_LOCAL', 'USE_INCOMING']) }).strict(),
    ),
  })
  .strict()
const cancelSchema = projectSchema.extend({ operationId: z.string().trim().min(1).max(200) }).strict()
const handoffSchema = projectSchema
  .extend({
    operationId: z.string().trim().min(1).max(200),
    direction: z.string().trim().min(1).max(2000).optional(),
  })
  .strict()
const matchEnvironmentsSchema = projectSchema
  .extend({
    operationId: z.string().trim().min(1).max(200),
    idempotencyKey: z.string().trim().min(1).max(255),
    matches: z
      .array(
        z
          .object({
            portableId: z.string().min(1).max(255),
            localEnvironmentId: z.string().min(1).max(255),
            expectedScopeVersion: z.number().int(),
          })
          .strict(),
      )
      .min(1)
      .max(50)
      .refine(matches => new Set(matches.map(match => match.localEnvironmentId)).size === matches.length, {
        message: 'Choose a different local environment for each shared one.',
      }),
  })
  .strict()
const divergentDecisionSchema = reviewedOperationSchema
  .extend({
    reviewDigest: collaborationDigestSchema,
    decision: z.enum(['ACCEPT', 'REJECT']),
  })
  .strict()
const policySchema = projectSchema
  .extend({
    changes: z.partialRecord(permissionSchema, z.boolean()),
  })
  .strict()
const remoteRetrySchema = projectSchema.strict()
const authorityReceiptSchema = z.union([
  policySchema.extend({ action: z.literal('POLICY_UPDATE') }).strict(),
  decisionSchema.extend({ action: z.literal('DECIDE') }).strict(),
  divergentDecisionSchema.extend({ action: z.literal('DECIDE') }).strict(),
])

function result(data: unknown): ActionResponse {
  revalidatePath('/collaboration')
  return { status: 200, success: true, data }
}

function failure(error: unknown): ActionResponse {
  return error instanceof ServiceError
    ? serviceErrorToActionResponse(error)
    : unknownErrorToActionResponse(error, 'Repository collaboration action failed')
}

async function scopedBinding(targetProjectId: string) {
  const project = await requireActiveProjectForMutation(targetProjectId)
  const status = await getCollaborationStatus(project.id)
  if (!status) throw new ServiceError('Connect repository collaboration first.', 'NOT_FOUND', 404)
  return { project, status }
}

export async function connectCollaborationAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = connectSchema.parse(input)
    const project = await requireActiveProjectForMutation(value.targetProjectId)
    if (!project.canonicalPath)
      throw new ServiceError('The active project is not a local workspace.', 'VALIDATION', 400)
    return result(
      await connectCollaboration({
        ...value,
        targetProjectId: project.id,
        repositoryRoot: project.canonicalPath,
        trustedPrincipalId: 'local-user',
        provenance: 'local-ui',
      }),
    )
  } catch (error) {
    return failure(error)
  }
}

export async function updateCollaborationPolicyAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = policySchema.parse(input)
    const { status } = await scopedBinding(value.targetProjectId)
    return result(
      await updateCollaborationPolicyFromLocalUi({
        bindingId: status.id,
        changes: value.changes,
        trustedPrincipalId: 'local-user',
      }),
    )
  } catch (error) {
    return failure(error)
  }
}

/** Issues a short-lived receipt for the exact public coordinator request, for explicit CLI handoff only. */
export async function issueCollaborationAuthorityReceiptAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = authorityReceiptSchema.parse(input)
    const { project, status } = await scopedBinding(value.targetProjectId)
    const request =
      value.action === 'POLICY_UPDATE'
        ? { target: project.id, expectedPolicyVersion: status.policyVersion, changes: value.changes }
        : {
            target: project.id,
            operationId: value.operationId,
            expectedVersion: value.expectedVersion,
            preparedDigest: value.preparedDigest,
            ...('reviewDigest' in value
              ? { reviewDigest: value.reviewDigest, decision: value.decision }
              : { decisions: value.decisions }),
          }
    if (value.action === 'DECIDE') await requireCollaborationOperationForProject(value.operationId, project.id)
    const issued = await issueCollaborationAuthorityReceipt({
      bindingId: status.id,
      action: value.action,
      operationId: value.action === 'DECIDE' ? value.operationId : undefined,
      expectedPolicyVersion: status.policyVersion,
      request,
      trustedPrincipalId: 'local-user',
      provenance: 'local-ui',
    })
    return result({ token: issued.token, expiresAt: issued.expiresAt.toISOString(), request })
  } catch (error) {
    return failure(error)
  }
}

export async function prepareCollaborationAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = prepareSchema.parse(input)
    const { status } = await scopedBinding(value.targetProjectId)
    return result(
      await prepareCollaborationOperation({
        bindingId: status.id,
        intent: value.intent,
        idempotencyKey: value.idempotencyKey,
        expectedPolicyVersion: status.policyVersion,
        trigger: 'local-ui',
      }),
    )
  } catch (error) {
    return failure(error)
  }
}

export async function decideCollaborationAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = decisionSchema.parse(input)
    const project = await requireActiveProjectForMutation(value.targetProjectId)
    await requireCollaborationOperationForProject(value.operationId, project.id)
    const decided = await decideCollaborationOperation({
      ...value,
      trustedPrincipalId: 'local-user',
      provenance: 'local-ui',
    })
    return result(
      decided.state === 'READY' ? await continueAcceptedCollaborationOperation({ operationId: decided.id }) : decided,
    )
  } catch (error) {
    return failure(error)
  }
}

/** Local UI acceptance is trusted directly; the public coordinator requires
 * the exact receipt issued above. */
export async function decideDivergentCollaborationProposalAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = divergentDecisionSchema.parse(input)
    const project = await requireActiveProjectForMutation(value.targetProjectId)
    await requireCollaborationOperationForProject(value.operationId, project.id)
    const decided = await decideDivergentCollaborationProposal({
      ...value,
      trustedPrincipalId: 'local-user',
      provenance: 'local-ui',
    })
    return result(
      value.decision === 'ACCEPT' ? await continueAcceptedCollaborationOperation({ operationId: decided.id }) : decided,
    )
  } catch (error) {
    return failure(error)
  }
}

/** Runs the rest of an accepted plan from wherever it stopped. The same press resumes it after a failure. */
export async function executeCollaborationAction(input: unknown): Promise<ActionResponse> {
  try {
    const { targetProjectId, ...value } = executeSchema.parse(input)
    const project = await requireActiveProjectForMutation(targetProjectId)
    await requireCollaborationOperationForProject(value.operationId, project.id)
    return result(await finishCollaborationOperation({ ...value, trustedPrincipalId: 'local-user' }))
  } catch (error) {
    return failure(error)
  }
}

/** Turns on the permissions one operation was shown to need, without preparing it again. */
export async function allowCollaborationPermissionsAction(input: unknown): Promise<ActionResponse> {
  try {
    const { targetProjectId, ...value } = allowSchema.parse(input)
    const project = await requireActiveProjectForMutation(targetProjectId)
    await requireCollaborationOperationForProject(value.operationId, project.id)
    return result(await authorizeCollaborationOperation({ ...value, trustedPrincipalId: 'local-user' }))
  } catch (error) {
    return failure(error)
  }
}

/** Resolves changes that both engineers committed with the person's own choices, without an agent. */
export async function resolveDivergentCollaborationAction(input: unknown): Promise<ActionResponse> {
  try {
    const { targetProjectId, ...value } = ownResolutionSchema.parse(input)
    const project = await requireActiveProjectForMutation(targetProjectId)
    await requireCollaborationOperationForProject(value.operationId, project.id)
    const resolved = await resolveDivergenceWithOwnChoices({ ...value, trustedPrincipalId: 'local-user' })
    return result(await continueAcceptedCollaborationOperation({ operationId: resolved.id }))
  } catch (error) {
    return failure(error)
  }
}

/** Checks the tracked branch now. This is also the only way out of an authentication-repair pause. */
export async function retryCollaborationRemoteCheckAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = remoteRetrySchema.parse(input)
    const { status } = await scopedBinding(value.targetProjectId)
    const checked = await retryCollaborationRemoteCheck({ bindingId: status.id })
    if (checked.connectionState === 'STALE') {
      throw new ServiceError(
        checked.remoteAuthRepairRequired
          ? 'Git could not sign in to the remote. Repair your Git credentials, then check again.'
          : 'The remote could not be reached. Check your connection, then check again.',
        'CONFLICT',
        409,
      )
    }
    return result(checked)
  } catch (error) {
    return failure(error)
  }
}

export async function cancelCollaborationAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = cancelSchema.parse(input)
    const project = await requireActiveProjectForMutation(value.targetProjectId)
    await requireCollaborationOperationForProject(value.operationId, project.id)
    return result(
      await cancelCollaborationOperation({ operationId: value.operationId, reason: 'Cancelled from Collaboration.' }),
    )
  } catch (error) {
    return failure(error)
  }
}

/** Matching changes the local records a review was prepared against, so the receive is prepared again. */
export async function matchCollaborationEnvironmentsAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = matchEnvironmentsSchema.parse(input)
    const { project, status } = await scopedBinding(value.targetProjectId)
    await requireCollaborationOperationForProject(value.operationId, project.id)
    for (const match of value.matches) await mapCollaborationEnvironment({ ...match, bindingId: status.id })
    await cancelCollaborationOperation({ operationId: value.operationId, reason: 'Environments were matched.' })
    return result(
      await prepareCollaborationOperation({
        bindingId: status.id,
        intent: 'RECEIVE',
        idempotencyKey: value.idempotencyKey,
        expectedPolicyVersion: status.policyVersion,
        trigger: 'local-ui',
      }),
    )
  } catch (error) {
    return failure(error)
  }
}

/** Creates one short-lived token for the visible operation; this never starts or wakes a desktop agent. */
export async function createCollaborationHandoffAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = handoffSchema.parse(input)
    const { project, status } = await scopedBinding(value.targetProjectId)
    const operation = await requireCollaborationOperationForProject(value.operationId, project.id)
    if (value.direction) {
      await recordCollaborationDirection({
        bindingId: status.id,
        operationId: operation.id,
        direction: value.direction,
      })
    }
    const assignment = await getSanitizedCollaborationAssignment({ bindingId: status.id, operationId: operation.id })
    const issued = await createCollaborationHandoffTicket({
      bindingId: status.id,
      operationId: operation.id,
      scope: {
        assignment,
      },
    })
    return result({
      token: issued.token,
      expiresAt: issued.ticket.expiresAt.toISOString(),
      bootstrap: `Appraise collaboration handoff token: ${issued.token}`,
    })
  } catch (error) {
    return failure(error)
  }
}
