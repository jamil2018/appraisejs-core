import { z } from 'zod'
import { utcTimestamp } from '@/lib/wire-timestamp'
import { randomUUID } from 'node:crypto'

import prisma from '@/config/db-config'
import { normalizeCompositionChildren } from '@/lib/step-definition/composition-authoring'
import { ServiceError } from '@/services/shared/errors'
import { StepDefinitionExtensionService } from '@/services/step-definition/step-definition-extension-service'
import {
  stepDefinitionSchema,
  canonicalStepDefinitionJson,
} from '../../../packages/cucumber-runtime/src/step-definitions/index'
import { resolveTargetProject } from '@/services/target-project/target-project-service'
import { coordinatorOperationRegistry } from './coordinator-operation-registry'
import {
  StepDefinitionRegistryError,
  StepDefinitionRegistryService,
} from '@/services/step-definition/step-definition-registry-service'
import { recordStepDefinitionTelemetry } from '@/services/step-definition/step-definition-telemetry'
import {
  createReadySearchEvidence,
  readyStepDefinitionSearchIndexHash,
  searchReadyStepDefinitions,
} from '@/services/step-definition/ready-step-definition-search-index'

type StepDefinitionReadResult = {
  body: unknown
}

type StepDefinitionWriteResult = {
  body: unknown
  status?: number
}

type StepDefinitionServices = {
  extensions: StepDefinitionExtensionService
  registry: StepDefinitionRegistryService
}

const telemetrySurfaceSchema = z.enum(['human', 'agent'])
const correlationIdSchema = z.string().regex(/^[a-zA-Z0-9._:-]{1,100}$/)
const telemetryStepSchema = z.object({ id: z.string().min(1).max(200), version: z.string().min(1).max(40) })
const selectionRejectionSchema = z.object({
  surface: telemetrySurfaceSchema,
  step: telemetryStepSchema.optional(),
  reason: z.enum(['unusable_result', 'parameter_mismatch', 'overlap', 'runtime_readiness']),
  correlationId: correlationIdSchema.optional(),
  journeyId: z.string().min(1).max(200).optional(),
})

type ReadOperationHandler = (
  services: StepDefinitionServices,
  operation: string[],
  search: URLSearchParams,
) => Promise<StepDefinitionReadResult>

function operationNotFound(): never {
  throw new ServiceError('Coordinator API operation not found.', 'NOT_FOUND')
}

function searchParameterNames(search: URLSearchParams) {
  return (search.get('parameterNames') ?? '')
    .split(',')
    .map(name => name.trim())
    .filter(Boolean)
    .slice(0, 32)
}

async function recordSearchOutcome(input: {
  surface: z.infer<typeof telemetrySurfaceSchema>
  correlationId: string
  journeyId: string | null
  candidateCount: number
}) {
  await recordStepDefinitionTelemetry(prisma, {
    surface: input.surface,
    outcome: input.candidateCount ? 'query_match' : 'query_no_match',
    correlationId: input.correlationId,
    ...(input.journeyId ? { journeyId: input.journeyId } : {}),
    payload: input.candidateCount ? { candidateCount: input.candidateCount } : { reason: 'no_match' },
  })
}

async function createSearchReceipt(input: {
  definitions: Awaited<ReturnType<StepDefinitionRegistryService['listReadyForSearch']>>
  matches: ReturnType<typeof searchReadyStepDefinitions>
  targetProjectId?: string
  correlationId: string
  journeyId: string | null
}) {
  const reuseEvidence = createReadySearchEvidence({
    indexHash: readyStepDefinitionSearchIndexHash(input.definitions),
    searchedAt: new Date().toISOString(),
    correlationId: input.correlationId,
    ...(input.journeyId ? { journeyId: input.journeyId } : {}),
    candidateReferences: input.matches.map(item => ({ id: item.value.step.id, version: item.value.step.version })),
  })
  const receipt = await prisma.stepDefinitionSearchReceipt.create({
    data: {
      targetProjectId: input.targetProjectId,
      searchedAt: new Date(reuseEvidence.searchedAt),
      indexHash: reuseEvidence.indexHash,
      candidateReferencesJson: canonicalStepDefinitionJson(reuseEvidence.candidateReferences),
      correlationId: input.correlationId,
      ...(input.journeyId ? { journeyId: input.journeyId } : {}),
      expiresAt: new Date(Date.now() + 30 * 60 * 1000),
    },
  })
  return { ...reuseEvidence, receiptId: receipt.id }
}

function searchResponse(
  reuseEvidence: Awaited<ReturnType<typeof createSearchReceipt>>,
  matches: ReturnType<typeof searchReadyStepDefinitions>,
  page: { cursor: string | null; limit: number; maxLimit: number; nextCursor: string | null },
) {
  return {
    reuseEvidence,
    matches: matches.map(({ value: item, confidence, explanation, parameterCompatibility }, index) => ({
      step: item.step,
      title: item.title,
      description: item.description,
      human: item.human,
      agent: item.agent,
      inputs: item.inputs,
      outputs: item.outputs,
      executionReadiness: 'ready',
      hashes: {
        definition: item.integrity.definitionHash,
        humanProjection: item.integrity.humanProjectionHash,
        agentContract: item.integrity.agentContractHash,
        execution: item.integrity.executionHash,
      },
      rank: Number(page.cursor ?? 0) + index + 1,
      confidence,
      parameterCompatibility,
      explanation,
    })),
    page,
    nextRecommendedAction: 'Use the returned Step Reference directly in managed authoring.',
  }
}

async function verifySearchJourney(journeyId: string | null, targetProjectId?: string) {
  if (journeyId && targetProjectId) {
    const journey = await prisma.qualityJourney.findFirst({
      where: { id: journeyId, targetProjectId },
      select: { id: true },
    })
    if (!journey) return operationNotFound()
  }
}

async function searchDefinitions(
  { registry }: StepDefinitionServices,
  _operation: string[],
  search: URLSearchParams,
): Promise<StepDefinitionReadResult> {
  const surface = telemetrySurfaceSchema.catch('agent').parse(search.get('surface'))
  const parameterNames = searchParameterNames(search)
  const journeyId = search.get('journeyId')
  const correlationId = search.get('correlationId')
    ? correlationIdSchema.parse(search.get('correlationId'))
    : randomUUID()
  const targetProjectId = await searchTarget(search)
  await verifySearchJourney(journeyId, targetProjectId)
  const definitions = await registry.listReadyForSearch(targetProjectId)
  const limit = z.coerce.number().int().positive().max(25).catch(5).parse(search.get('limit'))
  const query = search.get('query') ?? ''
  const ranked = searchReadyStepDefinitions(definitions, {
    intent: query,
    parameterNames,
    planContext: undefined,
    includeUnmatched: !query,
  })
  const cursor = z
    .string()
    .regex(/^\d+$/)
    .optional()
    .parse(search.get('cursor') ?? undefined)
  const offset = cursor ? Number.parseInt(cursor, 10) : 0
  const pageMatches = ranked.slice(offset, offset + limit)
  await recordSearchOutcome({ surface, correlationId, journeyId, candidateCount: pageMatches.length })
  const reuseEvidence = await createSearchReceipt({
    targetProjectId,
    definitions,
    matches: pageMatches,
    correlationId,
    journeyId,
  })
  return {
    body: searchResponse(reuseEvidence, pageMatches, {
      cursor: cursor ?? null,
      limit,
      maxLimit: 25,
      nextCursor: offset + pageMatches.length < ranked.length ? String(offset + pageMatches.length) : null,
    }),
  }
}

async function searchTarget(params: URLSearchParams) {
  const target = params.get('target')
  return target === null ? undefined : (await resolveTargetProject(target)).id
}

function reviewPath(id: string, project: string) {
  return '/step-definitions/drafts/' + id + '?' + new URLSearchParams({ project })
}

async function readDraft(
  { extensions, registry }: StepDefinitionServices,
  operation: string[],
  params: URLSearchParams,
): Promise<StepDefinitionReadResult> {
  if (operation.length !== 3) return operationNotFound()
  const draftId = z.guid().parse(operation[2])
  const draft = await registry.readDraft(draftId)
  if (draft.targetProjectId && draft.targetProjectId !== (await searchTarget(params))) return operationNotFound()
  return {
    body: {
      ...draft,
      ...(draft.targetProjectId ? { reviewPath: reviewPath(draftId, draft.targetProjectId) } : {}),
      artifact: await extensions.readDraftArtifact(draftId),
    },
  }
}

async function readDefinition(
  { registry }: StepDefinitionServices,
  operation: string[],
  params: URLSearchParams,
): Promise<StepDefinitionReadResult> {
  const id = z.string().min(1).parse(operation[2])
  const version = z.string().min(1).parse(operation[3])
  const target = await searchTarget(params)
  return { body: await registry.readForProject(id, version, target) }
}

const readOperationHandlers: Record<string, ReadOperationHandler> = {
  search: searchDefinitions,
  drafts: readDraft,
  definitions: readDefinition,
}

const target = z.string().trim().min(1).max(1024)
const createRequest = z
  .object({
    target,
    definition: z.unknown(),
    reuseEvidence: z
      .object({
        indexHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
        searchedAt: utcTimestamp,
        journeyId: z.string().min(1).max(200).optional(),
        candidateReferences: z.array(telemetryStepSchema).max(25),
        correlationId: correlationIdSchema,
        receiptId: z.guid(),
        reuseJustification: z.string().trim().min(1).max(2000),
      })
      .strict(),
  })
  .strict()

function agentDefinition(value: unknown, createdAt = new Date().toISOString()) {
  const source = z
    .object({ execution: z.object({ kind: z.string() }).passthrough() })
    .passthrough()
    .parse(value)
  const execution =
    source.execution.kind === 'composition'
      ? { ...source.execution, steps: normalizeCompositionChildren(source.execution.steps) }
      : source.execution
  const definition = stepDefinitionSchema.parse({ ...source, execution })
  if (
    definition.provenance.creationMethod !== 'agent-command' ||
    definition.identity.status !== 'draft' ||
    definition.identity.version !== '1' ||
    Object.keys(definition.lifecycle).length
  )
    throw new ServiceError('Provide a new agent-command draft at version 1.', 'VALIDATION')
  definition.provenance = { creationMethod: 'agent-command', createdBy: 'coordinator', createdAt }
  return definition
}

function draftResult(draft: { id: string; revision: number; draftHash: string }, project: string) {
  return {
    id: draft.id,
    revision: draft.revision,
    draftHash: draft.draftHash,
    reviewPath: reviewPath(draft.id, project),
  }
}

async function createDraft({ registry }: StepDefinitionServices, body: unknown) {
  const input = createRequest.parse(body)
  const project = await resolveTargetProject(input.target)
  const definition = agentDefinition(input.definition)
  const draft = await registry.createDraft(definition, undefined, {
    targetProjectId: project.id,
    reuseEvidence: input.reuseEvidence,
  })
  return { body: draftResult(draft, project.id), status: 201 }
}

const common = { target, expectedRevision: z.number().int().positive() }
const actionRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('update'), ...common, definition: z.unknown() }).strict(),
  z.object({ action: z.literal('artifact'), ...common, artifact: z.unknown() }).strict(),
  z.object({ action: z.enum(['compile', 'validate', 'preview']), ...common }).strict(),
])

async function currentProposal(
  registry: StepDefinitionRegistryService,
  id: string,
  projectId: string,
  revision: number,
) {
  const draft = await registry.readDraft(id)
  if (draft.targetProjectId !== projectId || !draft.reuseEvidenceJson) return operationNotFound()
  if (draft.revision !== revision)
    throw new ServiceError('Read the current draft revision before continuing.', 'CONFLICT', 409)
  return draft
}

async function changeDraft({ registry, extensions }: StepDefinitionServices, operation: string[], body: unknown) {
  const id = z.guid().parse(operation[2])
  const input = actionRequest.parse({ ...z.record(z.string(), z.unknown()).parse(body), action: operation[3] })
  const project = await resolveTargetProject(input.target)
  const revision = input.expectedRevision
  const draft = await currentProposal(registry, id, project.id, revision)
  if (input.action === 'validate') return registry.validateDraft(id, revision)
  if (input.action === 'preview') return registry.previewDraft(id, revision)
  if (draft.reviewedAt) throw new ServiceError('This draft has already been reviewed in AppraiseJS.', 'CONFLICT', 409)
  if (input.action === 'update') {
    const current = stepDefinitionSchema.parse(draft.definition)
    const definition = agentDefinition(input.definition, current.provenance.createdAt)
    if (definition.identity.id !== draft.proposedStepId)
      throw new ServiceError('Start a new draft to change the Step Definition ID.', 'VALIDATION')
    return draftResult(await registry.updateDraft(id, revision, definition, project.id), project.id)
  }
  if (input.action === 'artifact') {
    const saved = await extensions.saveDraftArtifact(id, revision, input.artifact, project.id)
    return { id, revision: revision + 1, sourceHash: saved.sourceHash, reviewPath: reviewPath(id, project.id) }
  }
  const compiled = await extensions.compileDraftArtifact(id, revision, undefined, project.id)
  return {
    id,
    revision: compiled.revision,
    diagnostics: compiled.diagnostics,
    conformance: compiled.conformance,
    reviewPath: reviewPath(id, project.id),
  }
}

function registryFailure(error: unknown): never {
  if (!(error instanceof StepDefinitionRegistryError)) throw error
  if (error.code === 'draft_not_found' || error.code === 'definition_not_found') return operationNotFound()
  if (error.code === 'stale_revision') throw new ServiceError(error.message, 'CONFLICT', 409)
  throw new ServiceError(error.message, 'VALIDATION', 400)
}

function createCoordinatorStepDefinitionService() {
  const services = {
    registry: new StepDefinitionRegistryService(prisma),
    extensions: new StepDefinitionExtensionService(prisma),
  }

  return {
    async read(operation: string[], search: URLSearchParams): Promise<StepDefinitionReadResult> {
      const handler = readOperationHandlers[operation[1]]
      if (!handler) return operationNotFound()
      return handler(services, operation, search).catch(registryFailure)
    },

    async write(operation: string[], body: unknown): Promise<StepDefinitionWriteResult> {
      if (coordinatorOperationRegistry.resolve('POST', operation) !== 'step-definitions-write')
        return operationNotFound()
      if (operation.length === 2) return createDraft(services, body).catch(registryFailure)
      return { body: await changeDraft(services, operation, body).catch(registryFailure) }
    },

    async recordSelectionRejected(input: unknown) {
      const event = selectionRejectionSchema.parse(input)
      await recordStepDefinitionTelemetry(prisma, {
        surface: event.surface,
        outcome: 'selection_rejected',
        ...(event.step ? { step: event.step } : {}),
        ...(event.correlationId ? { correlationId: event.correlationId } : {}),
        ...(event.journeyId ? { journeyId: event.journeyId } : {}),
        payload: { reason: event.reason },
      })
      return { recorded: true }
    },
  }
}

export const coordinatorStepDefinitionService = createCoordinatorStepDefinitionService()
