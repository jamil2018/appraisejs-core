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
import { listActionTryEnvironments } from '@/services/environment/environment-service'
import { findActionEditors } from '@/services/step-definition/action-editors'
import type { ActionEditor } from '@/types/action-editor'
import type { ActionResponse } from '@/types/form/actionHandler'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { stepDefinitionSchema } from '../../../packages/cucumber-runtime/src/step-definitions/contracts.ts'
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
const tryTargetSchema = z.object({ environmentId: z.string().min(1).max(200), path: z.string().max(2_000) })
const actionEditorIdSchema = z.enum(['vscode', 'cursor'])
const registry = new StepDefinitionRegistryService(prisma)
const extensions = new StepDefinitionExtensionService(prisma)

function validationError(error: z.ZodError): ActionResponse {
  return {
    status: 400,
    success: false,
    error: 'Invalid action request.',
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
      revalidatePath('/actions')
      revalidatePath('/actions/create')
    }
    return { status: 200, success: true, data }
  } catch (error) {
    if (error instanceof z.ZodError) return validationError(error)
    if (error instanceof StepDefinitionRegistryError) return registryError(error)
    if (error instanceof ServiceError) return serviceErrorToActionResponse(error)
    return unknownErrorToActionResponse(error, 'The action request failed')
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

export async function listStepDefinitionDraftsAction(): Promise<ActionResponse> {
  return respond(async () => (await registry.listHumanDrafts()) satisfies StepDefinitionDraftSummary[])
}

export async function searchReadyStepDefinitionContractsAction(query: string): Promise<ActionResponse> {
  return respond(async () => {
    const search = new URLSearchParams({
      query: readyDefinitionSearchSchema.parse(query),
      limit: '10',
      surface: 'human',
    })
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

export async function listReadyStepDefinitionOptionsAction(): Promise<ActionResponse> {
  return respond(async () => {
    const rows = await registry.listAllReady()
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
            `Action ${reference.id}@${reference.version} no longer matches the persisted reference.`,
          )
        }
        return option
      }),
    )
  })
}

export async function readStepDefinitionDraftAction(draftId: string): Promise<ActionResponse> {
  return respond(() => registry.readDraft(draftIdSchema.parse(draftId)))
}

export async function reviseStepDefinitionDraftAction(input: {
  draftId: string
  expectedRevision: number
  definition: unknown
}): Promise<ActionResponse> {
  return respond(
    () =>
      registry.updateDraft(
        draftIdSchema.parse(input.draftId),
        revisionSchema.parse(input.expectedRevision),
        input.definition,
      ),
    true,
  )
}

export async function deleteStepDefinitionDraftAction(input: {
  draftId: string
  expectedRevision: number
}): Promise<ActionResponse> {
  return respond(async () => {
    await registry.deleteDraft(draftIdSchema.parse(input.draftId), revisionSchema.parse(input.expectedRevision))
    return { draftId: input.draftId }
  }, true)
}

export async function validateStepDefinitionDraftAction(draftId: string): Promise<ActionResponse> {
  return respond(() => registry.validateDraft(draftIdSchema.parse(draftId)))
}

export async function previewStepDefinitionDraftAction(draftId: string): Promise<ActionResponse> {
  return respond(() => registry.previewDraft(draftIdSchema.parse(draftId)))
}

export async function readStepDefinitionDraftArtifactAction(draftId: string): Promise<ActionResponse> {
  return respond(() => extensions.readDraftArtifact(draftIdSchema.parse(draftId)))
}

export async function saveStepDefinitionDraftArtifactAction(input: {
  draftId: string
  expectedRevision: number
  artifact: unknown
  editorSave?: boolean
}): Promise<ActionResponse> {
  return respond(async () => {
    const draftId = draftIdSchema.parse(input.draftId)
    const row = await prisma.stepDefinitionDraft.findUniqueOrThrow({ where: { id: draftId } })
    const definition = stepDefinitionSchema.parse(JSON.parse(row.draftJson))
    const browser = definition.execution.kind === 'reviewed-extension' && definition.execution.runtime === 'browser'
    const project = browser ? await requireActiveProjectForMutation().catch(() => null) : null
    const engine = project?.automationFramework
    return extensions.saveDraftArtifact(
      draftId,
      revisionSchema.parse(input.expectedRevision),
      {
        ...(input.artifact as object),
        ...(engine ? { automationFramework: engine } : {}),
      },
      { editorSave: input.editorSave === true },
    )
  })
}

export async function compileStepDefinitionDraftArtifactAction(input: {
  draftId: string
  expectedRevision: number
}): Promise<ActionResponse> {
  return respond(() =>
    extensions.compileDraftArtifact(draftIdSchema.parse(input.draftId), revisionSchema.parse(input.expectedRevision)),
  )
}

/** The code editors on this computer that a draft can be opened in. */
export async function listActionEditorsAction(): Promise<ActionResponse> {
  return respond(async () => findActionEditors().map(({ id, name }) => ({ id, name })) satisfies ActionEditor[])
}

export async function openActionInEditorAction(input: { draftId: string; editorId: string }): Promise<ActionResponse> {
  return respond(() =>
    extensions.openDraftInEditor(draftIdSchema.parse(input.draftId), actionEditorIdSchema.parse(input.editorId)),
  )
}

export async function closeActionEditorAction(draftId: string): Promise<ActionResponse> {
  return respond(() => extensions.closeDraftEditor(draftIdSchema.parse(draftId)))
}

/** Where the editor offers to try an action: the environments of the active project, or none without a project. */
export async function listActionTryEnvironmentsAction(): Promise<ActionResponse> {
  return respond(async () => listActionTryEnvironments((await requireActiveProjectForMutation()).id))
}

/** "Try it" for the editor. The agent in Chat calls StepDefinitionExtensionService.tryDraftArtifact the same way. */
export async function tryStepDefinitionDraftAction(input: {
  draftId: string
  expectedRevision: number
  /** Needed when the action uses the page. The environment must belong to the active project. */
  target?: { environmentId: string; path: string }
}): Promise<ActionResponse> {
  return respond(async () => {
    const target = tryTargetSchema.optional().parse(input.target)
    const { tries, diagnostics, conformance, revision } = await extensions.tryDraftArtifact(
      draftIdSchema.parse(input.draftId),
      revisionSchema.parse(input.expectedRevision),
      target ? { ...target, projectId: (await requireActiveProjectForMutation()).id } : null,
    )
    return { tries, diagnostics, conformance, revision }
  })
}

export async function reviewStepDefinitionDraftAction(input: {
  draftId: string
  expectedRevision: number
}): Promise<ActionResponse> {
  return respond(() =>
    registry.issueHumanReviewReceipt(draftIdSchema.parse(input.draftId), revisionSchema.parse(input.expectedRevision)),
  )
}

export async function publishStepDefinitionDraftAction(input: {
  draftId: string
  expectedRevision: number
}): Promise<ActionResponse> {
  return respond(
    () =>
      registry.publishDraft({
        draftId: draftIdSchema.parse(input.draftId),
        expectedRevision: revisionSchema.parse(input.expectedRevision),
      }),
    true,
  )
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
