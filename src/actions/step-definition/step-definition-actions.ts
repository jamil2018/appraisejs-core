'use server'

import prisma from '@/config/db-config'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { readStepDraftOffer, stepDraftOfferSchema } from '@/services/conversation/editor-handoff'
import { ServiceError, serviceErrorToActionResponse, unknownErrorToActionResponse } from '@/services/shared/errors'
import {
  StepDefinitionRegistryError,
  StepDefinitionRegistryService,
} from '@/services/step-definition/step-definition-registry-service'
import { StepDefinitionExtensionService } from '@/services/step-definition/step-definition-extension-service'
import { coordinatorStepDefinitionService } from '@/services/coordinator/coordinator-step-definition-service'
import type { ActionResponse } from '@/types/form/actionHandler'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import {
  stepDefinitionDraftAuthoringSchema,
  stepDefinitionSchema,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts.ts'
import { toStepDefinitionOption } from '@/services/step-definition/step-definition-option'
import type { StepDefinitionDraftSummary } from '@/types/step-definition-option'

const draftIdSchema = z.guid()
const revisionSchema = z.number().int().positive()
const stepIdentitySchema = z.object({ stepId: z.string().min(1), version: z.string().min(1) })
const readyDefinitionSearchSchema = z.string().trim().min(1).max(200)
const readyStepReferenceSchema = z.object({ id: z.string().min(1).max(200), version: z.string().min(1).max(40) })
const exactStepReferenceSchema = readyStepReferenceSchema.extend({
  definitionHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
})
const deprecationReasonSchema = z.string().trim().min(1).max(1_000)
const registry = new StepDefinitionRegistryService(prisma)
const extensions = new StepDefinitionExtensionService(prisma)

async function requireDraftProjectScope(draftId: string) {
  const draft = await prisma.stepDefinitionDraft.findUnique({
    where: { id: draftId },
    select: { targetProjectId: true },
  })
  if (draft?.targetProjectId) await requireActiveProjectForMutation(draft.targetProjectId)
  return draft?.targetProjectId
}

function validationError(error: z.ZodError): ActionResponse {
  return {
    status: 400,
    success: false,
    error: 'Invalid Step Definition request.',
    details: { issues: error.issues },
  }
}

function registryError(error: StepDefinitionRegistryError): ActionResponse {
  const status =
    error.code === 'draft_not_found' || error.code === 'definition_not_found'
      ? 404
      : error.code === 'stale_revision' || error.code === 'review_stale' || error.code === 'immutable_definition'
        ? 409
        : 400
  return {
    status,
    success: false,
    error: error.message,
    ...(error.details && typeof error.details === 'object' && !Array.isArray(error.details)
      ? { details: error.details as Record<string, unknown> }
      : {}),
  }
}

async function respond<T>(operation: () => Promise<T>, revalidate = false): Promise<ActionResponse> {
  try {
    const data = await operation()
    if (revalidate) {
      revalidatePath('/step-definitions')
      revalidatePath('/step-definitions/create')
    }
    return { status: 200, success: true, data }
  } catch (error) {
    if (error instanceof z.ZodError) return validationError(error)
    if (error instanceof StepDefinitionRegistryError) return registryError(error)
    if (error instanceof ServiceError) return serviceErrorToActionResponse(error)
    return unknownErrorToActionResponse(error, 'Step Definition action failed')
  }
}

export async function createStepDefinitionDraftAction(
  definition: unknown,
  chatOffer?: unknown,
): Promise<ActionResponse> {
  return respond(async () => {
    if (chatOffer === undefined) return registry.createDraft(definition)
    const input = stepDraftOfferSchema.parse(chatOffer)
    const project = await requireActiveProjectForMutation()
    if (project.id !== input.projectId)
      throw new ServiceError('This proposal belongs to another project.', 'CONFLICT', 409)
    const offer = await readStepDraftOffer(input)
    return registry.createDraft(definition, undefined, {
      chatOffer: { draftId: offer.draftId, proposedAt: offer.createdAt },
    })
  }, true)
}

export async function listStepDefinitionDraftsAction(targetProjectId?: string): Promise<ActionResponse> {
  return respond(async () => {
    const projectId = targetProjectId ? (await requireActiveProjectForMutation(targetProjectId)).id : undefined
    return (await registry.listHumanDrafts(projectId)) satisfies StepDefinitionDraftSummary[]
  })
}

export async function searchReadyStepDefinitionContractsAction(
  query: string,
  targetProjectId?: string,
): Promise<ActionResponse> {
  return respond(async () => {
    const search = new URLSearchParams({
      query: readyDefinitionSearchSchema.parse(query),
      limit: '10',
      surface: 'human',
    })
    if (targetProjectId) search.set('target', (await requireActiveProjectForMutation(targetProjectId)).id)
    return (await coordinatorStepDefinitionService.read(['step-definitions', 'search'], search)).body
  })
}

export async function rejectReadyStepDefinitionSelectionAction(input: {
  step?: { id: string; version: string }
  reason: 'unusable_result' | 'parameter_mismatch' | 'overlap' | 'runtime_readiness'
}): Promise<ActionResponse> {
  return respond(() =>
    coordinatorStepDefinitionService.recordSelectionRejected({
      surface: 'human',
      ...(input.step ? { step: readyStepReferenceSchema.parse(input.step) } : {}),
      reason: input.reason,
    }),
  )
}

export async function listReadyStepDefinitionOptionsAction(targetProjectId?: string): Promise<ActionResponse> {
  return respond(async () => {
    const projectId = targetProjectId ? (await requireActiveProjectForMutation(targetProjectId)).id : undefined
    const rows = await registry.listAllReady(projectId)
    return rows.map(row => toStepDefinitionOption(stepDefinitionSchema.parse(JSON.parse(row.definitionJson))))
  })
}

export async function listReferencedStepDefinitionOptionsAction(references: unknown): Promise<ActionResponse> {
  return respond(async () => {
    const exactReferences = z.array(exactStepReferenceSchema).max(512).parse(references)
    const uniqueReferences = Array.from(
      new Map(
        exactReferences.map(reference => [
          `${reference.id}@${reference.version}@${reference.definitionHash}`,
          reference,
        ]),
      ).values(),
    )
    return Promise.all(
      uniqueReferences.map(async reference => {
        const row = await registry.read(reference.id, reference.version)
        const option = toStepDefinitionOption(stepDefinitionSchema.parse(JSON.parse(row.definitionJson)))
        if (option.reference.definitionHash !== reference.definitionHash) {
          throw new StepDefinitionRegistryError(
            'definition_not_found',
            `Step Definition ${reference.id}@${reference.version} no longer matches the persisted reference.`,
          )
        }
        return option
      }),
    )
  })
}

export async function readStepDefinitionDraftAction(draftId: string): Promise<ActionResponse> {
  return respond(async () => {
    const id = draftIdSchema.parse(draftId)
    await requireDraftProjectScope(id)
    return registry.readDraft(id)
  })
}

export async function reviseStepDefinitionDraftAction(input: {
  draftId: string
  expectedRevision: number
  definition: unknown
}): Promise<ActionResponse> {
  return respond(async () => {
    const id = draftIdSchema.parse(input.draftId)
    const targetProjectId = await requireDraftProjectScope(id)
    const definition = stepDefinitionDraftAuthoringSchema.parse(input.definition)
    const current = targetProjectId
      ? stepDefinitionDraftAuthoringSchema.parse((await registry.readDraft(id)).definition)
      : null
    return registry.updateDraft(
      id,
      revisionSchema.parse(input.expectedRevision),
      current ? { ...definition, provenance: current.provenance } : definition,
    )
  }, true)
}

export async function deleteStepDefinitionDraftAction(input: {
  draftId: string
  expectedRevision: number
}): Promise<ActionResponse> {
  return respond(async () => {
    const id = draftIdSchema.parse(input.draftId)
    await requireDraftProjectScope(id)
    await registry.deleteDraft(id, revisionSchema.parse(input.expectedRevision))
    return { draftId: input.draftId }
  }, true)
}

export async function validateStepDefinitionDraftAction(draftId: string): Promise<ActionResponse> {
  return respond(async () => {
    const id = draftIdSchema.parse(draftId)
    await requireDraftProjectScope(id)
    return registry.validateDraft(id)
  })
}

export async function previewStepDefinitionDraftAction(draftId: string): Promise<ActionResponse> {
  return respond(async () => {
    const id = draftIdSchema.parse(draftId)
    await requireDraftProjectScope(id)
    return registry.previewDraft(id)
  })
}

export async function readStepDefinitionDraftArtifactAction(draftId: string): Promise<ActionResponse> {
  return respond(async () => {
    const id = draftIdSchema.parse(draftId)
    await requireDraftProjectScope(id)
    return extensions.readDraftArtifact(id)
  })
}

export async function saveStepDefinitionDraftArtifactAction(input: {
  draftId: string
  expectedRevision: number
  artifact: unknown
}): Promise<ActionResponse> {
  return respond(async () => {
    const id = draftIdSchema.parse(input.draftId)
    await requireDraftProjectScope(id)
    return extensions.saveDraftArtifact(id, revisionSchema.parse(input.expectedRevision), input.artifact)
  })
}

export async function compileStepDefinitionDraftArtifactAction(input: {
  draftId: string
  expectedRevision: number
}): Promise<ActionResponse> {
  return respond(async () => {
    const id = draftIdSchema.parse(input.draftId)
    await requireDraftProjectScope(id)
    return extensions.compileDraftArtifact(id, revisionSchema.parse(input.expectedRevision))
  })
}

export async function reviewStepDefinitionDraftAction(input: {
  draftId: string
  expectedRevision: number
}): Promise<ActionResponse> {
  return respond(async () => {
    const id = draftIdSchema.parse(input.draftId)
    await requireDraftProjectScope(id)
    return registry.issueHumanReviewReceipt(id, revisionSchema.parse(input.expectedRevision))
  })
}

export async function publishStepDefinitionDraftAction(input: {
  draftId: string
  expectedRevision: number
}): Promise<ActionResponse> {
  return respond(async () => {
    const id = draftIdSchema.parse(input.draftId)
    await requireDraftProjectScope(id)
    return registry.publishDraft({
      draftId: id,
      expectedRevision: revisionSchema.parse(input.expectedRevision),
    })
  }, true)
}

export async function createStepDefinitionVersionDraftAction(input: {
  stepId: string
  version: string
  newVersion: string
  expectedReferenceHash?: string
  expectedProjectId?: string
  createdBy?: string
}): Promise<ActionResponse> {
  return respond(async () => {
    const identity = stepIdentitySchema.parse(input)
    if (input.expectedProjectId !== undefined) {
      const projectId = z.string().min(1).max(200).parse(input.expectedProjectId)
      const project = await requireActiveProjectForMutation()
      if (project.id !== projectId)
        throw new ServiceError(
          'Reopen the exact version in the selected project before creating its draft.',
          'CONFLICT',
          409,
        )
    }
    return registry.createVersionDraft({
      ...identity,
      ...(input.expectedProjectId ? { targetProjectId: input.expectedProjectId } : {}),
      expectedReferenceHash: z
        .string()
        .regex(/^sha256:[a-f0-9]{64}$/)
        .optional()
        .parse(input.expectedReferenceHash),
      newVersion: z
        .string()
        .regex(/^\d+(?:\.\d+){0,2}$/)
        .parse(input.newVersion),
      createdBy: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .parse(input.createdBy ?? 'local-user'),
    })
  }, true)
}

export async function deprecateStepDefinitionAction(input: {
  stepId: string
  version: string
  reason: string
  replacement?: { id: string; version: string }
}): Promise<ActionResponse> {
  return respond(
    () =>
      registry.deprecateFromHumanUi({
        ...stepIdentitySchema.parse(input),
        reason: deprecationReasonSchema.parse(input.reason),
        ...(input.replacement ? { replacement: readyStepReferenceSchema.parse(input.replacement) } : {}),
      }),
    true,
  )
}
