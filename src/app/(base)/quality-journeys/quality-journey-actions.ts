'use server'

import { currentRegressionScope } from '@/services/reconciliation/journey-regressions'
import { revalidatePath } from 'next/cache'
import { trustedHumanCoordinatorSession } from '@/services/coordinator/quality-journey-coordinator-session'
import { z } from 'zod'

import { analysisBrowserGrant } from '@/lib/quality-journey/analysis-browser'
import { environmentSchema } from '@/constants/form-opts/environment-form-opts'
import { hashQualityJourneyRequirement, qualityJourneyRequirementSchema } from '@/lib/quality-journey'
import { discoveryTargetUrlSchema } from '@/lib/quality-journey/discovery-target-url'
import {
  managedWorkerEffortSchema,
  managedWorkerModelSchema,
  managedWorkerOptions,
  managedWorkerProviderSchema,
  type ManagedWorkerProvider,
} from '@/lib/quality-journey/managed-worker-preferences'
import prisma from '@/config/db-config'
import { checkScenarioPages } from '@/services/coordinator/scenario-page-check'
import { requireActiveProjectForMutation } from '@/lib/active-project'
import { scheduleAppManagedJourneyContinuation } from '@/services/coordinator/app-managed-progression-service'
import { getManagedJourneyReadinessForProvider } from '@/services/coordinator/app-managed-journey-readiness'
import { bindChatGptJourneySender, readChatGptJourneyConnection } from '@/services/coordinator/chatgpt-journey-sender'
import { getManagedJourneyModelOptions } from '@/services/coordinator/app-managed-journey-models'
import {
  answerQualityJourneyAnalysisQuestion,
  decideQualityJourneyAnalysis,
  requestQualityJourneyAnalysisRevision,
} from '@/services/coordinator/quality-journey-analysis-service'
import {
  commentQualityJourneyScenarioPortfolio,
  decideQualityJourneyScenarios,
  disposeQualityJourneyScenarioComment,
  requestQualityJourneyScenarioRevision,
} from '@/services/coordinator/quality-journey-scenario-service'
import {
  createAppManagedJourney,
  getQualityJourney,
  submitDurableQualityJourneyCommand,
} from '@/services/coordinator/quality-journey-service'
import {
  archiveQualityJourneyDraft,
  confirmQualityJourneyDraft,
  copyQualityJourneyBriefToDraft,
  createQualityJourneyDraft,
  getQualityJourneyDraft,
  restoreQualityJourneyDraft,
  saveQualityJourneyDraft,
} from '@/services/coordinator/quality-journey-draft-service'
import { ServiceError, serviceErrorToActionResponse } from '@/services/shared/errors'
import { ensureEnvironment } from '@/services/environment/environment-service'
import type { ActionResponse } from '@/types/form/actionHandler'

const id = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._:-]+$/)
const hash = z.string().regex(/^sha256:[a-f0-9]{64}$/)

const createJourneySchema = z
  .object({
    requirement: qualityJourneyRequirementSchema,
    predecessorJourneyId: id.optional(),
    idempotencyKey: id,
    managedWorkerProvider: managedWorkerProviderSchema.optional(),
    managedWorkerModel: managedWorkerModelSchema.optional(),
    managedWorkerEffort: managedWorkerEffortSchema.optional(),
  })
  .strict()

const draftRequirementSchema = qualityJourneyRequirementSchema.partial().strict()
const workerPreferencesSchema = {
  managedWorkerModel: managedWorkerModelSchema.nullable().optional(),
  managedWorkerEffort: managedWorkerEffortSchema.nullable().optional(),
}
const createDraftSchema = z
  .object({
    idempotencyKey: id,
    requirement: draftRequirementSchema.optional(),
    currentStep: z.number().int().min(0).max(3).optional(),
    predecessorJourneyId: id.optional(),
    managedWorkerProvider: managedWorkerProviderSchema.optional(),
    ...workerPreferencesSchema,
  })
  .strict()
const saveDraftSchema = z
  .object({
    draftId: id,
    expectedVersion: z.number().int().min(1),
    requirement: draftRequirementSchema,
    currentStep: z.number().int().min(0).max(3),
    predecessorJourneyId: id.optional(),
    managedWorkerProvider: managedWorkerProviderSchema.optional(),
    ...workerPreferencesSchema,
  })
  .strict()
const moveDraftSchema = z.object({ draftId: id, expectedVersion: z.number().int().min(1) }).strict()
const confirmDraftSchema = z
  .object({
    draftId: id,
    expectedVersion: z.number().int().min(1),
    expectedDraftHash: hash,
    requirementHash: hash,
    templateVersionId: id.optional(),
    browserGrant: analysisBrowserGrant.optional(),
  })
  .strict()
const copyDraftSchema = z.object({ journeyId: id, idempotencyKey: id }).strict()

const answerQuestionSchema = z
  .object({
    journeyId: id,
    analysisRevisionId: id,
    questionId: id,
    answerId: id,
    idempotencyKey: id,
    answer: z.string().trim().min(1).max(8_000),
    correctionOfAnswerId: id.optional(),
  })
  .strict()

const reviewCommandSchema = z
  .object({
    journeyId: id,
    analysisRevisionId: id,
    artifactId: id,
    contentHash: hash,
    expectedStateHash: hash,
    commandId: id,
    idempotencyKey: id,
  })
  .strict()

const requestRevisionSchema = reviewCommandSchema
  .extend({ feedback: z.string().trim().min(1).max(8_000), expectedReviewHash: hash })
  .strict()

const scenarioReviewSchema = z
  .object({
    journeyId: id,
    portfolioId: id,
    portfolioRevisionId: id,
    portfolioHash: hash,
    expectedStateHash: hash,
    expectedReviewHash: hash,
    commandId: id,
    idempotencyKey: id,
  })
  .strict()
const scenarioDecisionSchema = scenarioReviewSchema
  .extend({
    approvedScenarioRevisionIds: z.array(id).max(512),
    rejectedScenarioRevisionIds: z.array(id).max(512),
    feedback: z.string().trim().min(1).max(8_000).optional(),
  })
  .strict()
const scenarioCommentSchema = scenarioReviewSchema
  .pick({ journeyId: true, portfolioRevisionId: true, expectedReviewHash: true })
  .extend({
    scenarioRevisionId: id.optional(),
    comment: z.string().trim().min(1).max(8_000),
    blocking: z.boolean().default(false),
    idempotencyKey: id,
  })
  .strict()
const scenarioCommentDispositionSchema = scenarioReviewSchema
  .pick({ journeyId: true, portfolioRevisionId: true, expectedReviewHash: true })
  .extend({ commentId: id, idempotencyKey: id })
  .strict()
const scenarioRevisionRequestSchema = scenarioReviewSchema
  .extend({ feedback: z.string().trim().min(1).max(8_000) })
  .strict()

function qualityJourneyActionError(error: unknown): ActionResponse {
  if (error instanceof z.ZodError) return { status: 400, success: false, error: error.issues[0]?.message }
  if (error instanceof ServiceError) return serviceErrorToActionResponse(error)
  return {
    status: 500,
    success: false,
    error: error instanceof Error ? error.message : 'The Quality Journey request could not be completed.',
  }
}

async function requireDisplayedDraftProject(displayedProjectId?: string) {
  const project = await requireActiveProjectForMutation()
  if (displayedProjectId !== undefined && displayedProjectId !== project.id)
    throw new ServiceError('This brief belongs to a different project. Reopen it in its project.', 'CONFLICT', 409)
  return project
}

async function mutateQualityJourneyDraft<T extends { draftId: string }>(
  input: unknown,
  schema: z.ZodType<T>,
  operation: (value: T & { targetProjectId: string }) => Promise<unknown>,
  targetProjectId?: string,
): Promise<ActionResponse> {
  try {
    const value = schema.parse(input)
    const project = await requireDisplayedDraftProject(targetProjectId)
    const draft = await operation({ ...value, targetProjectId: project.id })
    revalidatePath('/quality-journeys')
    revalidatePath(`/quality-journeys/drafts/${value.draftId}`)
    return { status: 200, success: true, data: { draft } }
  } catch (error) {
    return qualityJourneyActionError(error)
  }
}

async function scheduleStartedJourney(journeyId: string, targetProjectId: string) {
  try {
    const { journey } = await getQualityJourney({ journeyId, targetProjectId })
    scheduleAppManagedJourneyContinuation({ journeyId, targetProjectId, expectedStateHash: journey.stateHash })
    return undefined
  } catch {
    // Creation is already durable. Reopening the Journey offers its continuation/recovery state.
    return 'Your Journey was created. Open it to check whether Analysis can continue.'
  }
}

async function requireManagedJourneyReady(targetProjectId: string, provider: ManagedWorkerProvider) {
  const readiness = await getManagedJourneyReadinessForProvider({ targetProjectId }, provider)
  if (!readiness.ready)
    throw new ServiceError(readiness.reason ?? 'Set up the selected provider before starting this Journey.', 'CONFLICT')
}

async function requireAvailableModel(provider: ManagedWorkerProvider, model?: string | null) {
  if (!model) return
  const available = await getManagedJourneyModelOptions(provider)
  if (!(available ?? managedWorkerOptions[provider]).some(option => option.value === model)) {
    throw new ServiceError(
      available
        ? 'The selected model is no longer available. Choose another model before starting.'
        : 'Appraise could not verify the selected model. Choose a listed model or try again.',
      'CONFLICT',
    )
  }
}

async function checkJourneyProvider(projectId: string, provider: ManagedWorkerProvider, model?: string | null) {
  if (provider === 'CHATGPT') {
    const selected = await readChatGptJourneyConnection()
    const bound = await bindChatGptJourneySender(selected?.key, model)
    return { managedChatGptAccountKey: bound.accountKey }
  }
  await requireManagedJourneyReady(projectId, provider)
  await requireAvailableModel(provider, model)
  return {}
}

export async function createQualityJourneyAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = createJourneySchema.parse(input)
    const project = await requireActiveProjectForMutation()
    if (!(await currentRegressionScope(project.id, value.requirement)))
      throw new ServiceError('Regression coverage changed. Refresh the review before starting.', 'CONFLICT')
    const connection = await checkJourneyProvider(
      project.id,
      value.managedWorkerProvider ?? 'CODEX',
      value.managedWorkerModel,
    )
    const requirement = value.requirement
    const created = await createAppManagedJourney({
      targetProjectId: project.id,
      idempotencyKey: value.idempotencyKey,
      requirement,
      ...connection,
      ...(value.managedWorkerProvider ? { managedWorkerProvider: value.managedWorkerProvider } : {}),
      ...(value.managedWorkerModel ? { managedWorkerModel: value.managedWorkerModel } : {}),
      ...(value.managedWorkerEffort ? { managedWorkerEffort: value.managedWorkerEffort } : {}),
      ...(value.predecessorJourneyId ? { predecessorJourneyId: value.predecessorJourneyId } : {}),
    })
    const journey = created.journey

    if (journey.stage === 'INTAKE') {
      const result = await submitDurableQualityJourneyCommand(
        {
          schemaVersion: 'appraise.quality-journey/v1',
          commandId: `submit-requirement:${value.idempotencyKey}`,
          journeyId: journey.journeyId,
          targetProjectId: project.id,
          actor: 'USER',
          command: 'SUBMIT_REQUIREMENT',
          expectedStateHash: journey.stateHash,
          idempotencyKey: `submit-requirement:${value.idempotencyKey}`,
          inputArtifactRefs: [],
          payload: {
            journeyRevisionId: journey.activeRevisionIds.journey,
            requirementHash: hashQualityJourneyRequirement(requirement),
          },
        },
        undefined,
        trustedHumanCoordinatorSession,
      )
      if (result.outcome !== 'COMMITTED')
        throw new ServiceError(
          'Requirement submission did not commit. Refresh the journey and retry safely.',
          'CONFLICT',
        )
    }

    const continuationError = await scheduleStartedJourney(journey.journeyId, project.id)
    revalidatePath('/quality-journeys')
    revalidatePath(`/quality-journeys/${journey.journeyId}`)
    return {
      status: 201,
      success: true,
      data: { journeyId: journey.journeyId, ...(continuationError ? { continuationError } : {}) },
    }
  } catch (error) {
    return qualityJourneyActionError(error)
  }
}

export async function createQualityJourneyDraftAction(
  input: unknown,
  targetProjectId?: string,
): Promise<ActionResponse> {
  try {
    const value = createDraftSchema.parse(input)
    const project = await requireDisplayedDraftProject(targetProjectId)
    const result = await createQualityJourneyDraft({ ...value, targetProjectId: project.id })
    revalidatePath('/quality-journeys')
    return { status: result.replayed ? 200 : 201, success: true, data: result }
  } catch (error) {
    return qualityJourneyActionError(error)
  }
}

export async function getQualityJourneyDraftAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = z.object({ draftId: id }).strict().parse(input)
    const project = await requireActiveProjectForMutation()
    return { status: 200, success: true, data: await getQualityJourneyDraft({ ...value, targetProjectId: project.id }) }
  } catch (error) {
    return qualityJourneyActionError(error)
  }
}

export async function saveQualityJourneyDraftAction(
  input: unknown,
  targetProjectId?: string,
  recoverCommittedSave = false,
): Promise<ActionResponse> {
  return mutateQualityJourneyDraft(
    input,
    saveDraftSchema,
    value =>
      saveQualityJourneyDraft({ ...value, ...(recoverCommittedSave === true ? { recoverCommittedSave: true } : {}) }),
    targetProjectId,
  )
}

export async function archiveQualityJourneyDraftAction(input: unknown): Promise<ActionResponse> {
  return mutateQualityJourneyDraft(input, moveDraftSchema, archiveQualityJourneyDraft)
}

export async function restoreQualityJourneyDraftAction(
  input: unknown,
  targetProjectId?: string,
): Promise<ActionResponse> {
  return mutateQualityJourneyDraft(input, moveDraftSchema, restoreQualityJourneyDraft, targetProjectId)
}

export async function confirmQualityJourneyDraftAction(
  input: unknown,
  targetProjectId?: string,
): Promise<ActionResponse> {
  try {
    const value = confirmDraftSchema.parse(input)
    const project = await requireDisplayedDraftProject(targetProjectId)
    const draft = await getQualityJourneyDraft({ draftId: value.draftId, targetProjectId: project.id })
    if (
      draft.status === 'ACTIVE' &&
      (draft.version !== value.expectedVersion || draft.draftHash !== value.expectedDraftHash)
    )
      throw new ServiceError('A newer saved version is available. Reload before confirming.', 'CONFLICT')
    if (draft.status === 'ACTIVE' && !value.browserGrant)
      throw new ServiceError('Select one environment for browser exploration.', 'VALIDATION')
    const connection =
      draft.status === 'ACTIVE'
        ? await checkJourneyProvider(project.id, draft.managedWorkerProvider, draft.managedWorkerModel)
        : draft.managedWorkerProvider === 'CHATGPT'
          ? { managedChatGptAccountKey: (await readChatGptJourneyConnection())?.key }
          : {}
    const result = await confirmQualityJourneyDraft({ ...value, targetProjectId: project.id, ...connection })
    const continuationError = await scheduleStartedJourney(result.journeyId, project.id)
    revalidatePath('/quality-journeys')
    revalidatePath(`/quality-journeys/drafts/${value.draftId}`)
    revalidatePath(`/quality-journeys/${result.journeyId}`)
    return {
      status: result.replayed ? 200 : 201,
      success: true,
      data: { ...result, ...(continuationError ? { continuationError } : {}) },
    }
  } catch (error) {
    return qualityJourneyActionError(error)
  }
}

export async function copyQualityJourneyBriefToDraftAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = copyDraftSchema.parse(input)
    const project = await requireActiveProjectForMutation()
    const result = await copyQualityJourneyBriefToDraft({ ...value, targetProjectId: project.id })
    revalidatePath('/quality-journeys')
    return { status: result.replayed ? 200 : 201, success: true, data: result }
  } catch (error) {
    return qualityJourneyActionError(error)
  }
}

const ensureIntakeEnvironmentSchema = z.object({ allowCreate: z.literal(true), proposal: environmentSchema }).strict()

export async function ensureQualityJourneyIntakeEnvironmentAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = ensureIntakeEnvironmentSchema.parse(input)
    const project = await requireActiveProjectForMutation()
    const result = await ensureEnvironment(value, project.id)
    revalidatePath('/quality-journeys')
    revalidatePath('/environments')
    return {
      status: result.outcome === 'created' ? 201 : 200,
      success: true,
      data: { environment: result.environment, outcome: result.outcome },
    }
  } catch (error) {
    return qualityJourneyActionError(error)
  }
}

export async function answerQualityJourneyAnalysisQuestionAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = answerQuestionSchema.parse(input)
    const project = await requireActiveProjectForMutation()
    await getQualityJourney({ journeyId: value.journeyId, targetProjectId: project.id })
    const result = await answerQualityJourneyAnalysisQuestion(
      {
        idempotencyKey: value.idempotencyKey,
        answer: {
          schemaVersion: 'appraise.quality-journey/v1',
          answerId: value.answerId,
          journeyId: value.journeyId,
          targetProjectId: project.id,
          analysisRevisionId: value.analysisRevisionId,
          questionId: value.questionId,
          answer: value.answer,
          actor: 'USER',
          ...(value.correctionOfAnswerId ? { correctionOfAnswerId: value.correctionOfAnswerId } : {}),
        },
      },
      undefined,
      trustedHumanCoordinatorSession,
    )
    await scheduleStartedJourney(value.journeyId, project.id)
    revalidatePath(`/quality-journeys/${value.journeyId}`)
    return { status: 200, success: true, data: { answerId: result.answer.answerId, replayed: result.replayed } }
  } catch (error) {
    return qualityJourneyActionError(error)
  }
}

function requireCommittedAnalysisReview(result: { outcome: string }) {
  if (result.outcome !== 'COMMITTED')
    throw new ServiceError(
      'This review was not saved. Refresh the Journey and check the current criteria before trying again.',
      'CONFLICT',
      409,
    )
}

async function continueAfterJourneyReview<T>(journeyId: string, targetProjectId: string, result: T) {
  await scheduleStartedJourney(journeyId, targetProjectId)
  revalidatePath(`/quality-journeys/${journeyId}`)
  return { status: 200, success: true, data: result }
}

export async function requestQualityJourneyAnalysisRevisionAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = requestRevisionSchema.parse(input)
    const project = await requireActiveProjectForMutation()
    const result = await requestQualityJourneyAnalysisRevision(
      {
        expectedReviewHash: value.expectedReviewHash,
        command: {
          schemaVersion: 'appraise.quality-journey/v1',
          commandId: value.commandId,
          journeyId: value.journeyId,
          targetProjectId: project.id,
          actor: 'USER',
          command: 'REQUEST_ANALYSIS_REVISION',
          expectedStateHash: value.expectedStateHash,
          idempotencyKey: value.idempotencyKey,
          inputArtifactRefs: [
            {
              kind: 'ANALYSIS_CHARTER_REVISION',
              artifactId: value.artifactId,
              revisionId: value.analysisRevisionId,
              contentHash: value.contentHash,
            },
          ],
          payload: {
            reviewedRevisionId: value.analysisRevisionId,
            reviewedHash: value.contentHash,
            feedback: value.feedback,
          },
        },
      },
      undefined,
      trustedHumanCoordinatorSession,
    )
    requireCommittedAnalysisReview(result)
    return await continueAfterJourneyReview(value.journeyId, project.id, result)
  } catch (error) {
    return qualityJourneyActionError(error)
  }
}

export async function approveQualityJourneyAnalysisAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = reviewCommandSchema
      .extend({ discoveryTargetUrl: discoveryTargetUrlSchema.optional(), targetProjectId: id.optional() })
      .parse(input)
    const project = await requireActiveProjectForMutation(value.targetProjectId)
    const result = await decideQualityJourneyAnalysis(
      {
        schemaVersion: 'appraise.quality-journey/v1',
        commandId: value.commandId,
        journeyId: value.journeyId,
        targetProjectId: project.id,
        actor: 'USER',
        command: 'DECIDE_ANALYSIS',
        expectedStateHash: value.expectedStateHash,
        idempotencyKey: value.idempotencyKey,
        inputArtifactRefs: [
          {
            kind: 'ANALYSIS_CHARTER_REVISION',
            artifactId: value.artifactId,
            revisionId: value.analysisRevisionId,
            contentHash: value.contentHash,
          },
        ],
        payload: {
          revisionId: value.analysisRevisionId,
          contentHash: value.contentHash,
          decision: 'APPROVED',
          ...(value.discoveryTargetUrl ? { discoveryTargetUrl: value.discoveryTargetUrl } : {}),
        },
      },
      undefined,
      trustedHumanCoordinatorSession,
    )
    requireCommittedAnalysisReview(result)
    return await continueAfterJourneyReview(value.journeyId, project.id, result)
  } catch (error) {
    return qualityJourneyActionError(error)
  }
}

function scenarioArtifactRef(value: z.infer<typeof scenarioReviewSchema>) {
  return {
    kind: 'SCENARIO_PORTFOLIO_REVISION' as const,
    artifactId: value.portfolioId,
    revisionId: value.portfolioRevisionId,
    contentHash: value.portfolioHash,
  }
}

export async function decideQualityJourneyScenariosAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = scenarioDecisionSchema.parse(input)
    const project = await requireActiveProjectForMutation()
    const result = await decideQualityJourneyScenarios(
      {
        expectedReviewHash: value.expectedReviewHash,
        approvedScenarioRevisionIds: value.approvedScenarioRevisionIds,
        rejectedScenarioRevisionIds: value.rejectedScenarioRevisionIds,
        feedback: value.feedback,
        command: {
          schemaVersion: 'appraise.quality-journey/v1',
          commandId: value.commandId,
          journeyId: value.journeyId,
          targetProjectId: project.id,
          actor: 'USER',
          command: 'DECIDE_SCENARIOS',
          expectedStateHash: value.expectedStateHash,
          idempotencyKey: value.idempotencyKey,
          inputArtifactRefs: [scenarioArtifactRef(value)],
          payload: {
            portfolioRevisionId: value.portfolioRevisionId,
            portfolioHash: value.portfolioHash,
            approvedScenarioRevisionIds: value.approvedScenarioRevisionIds,
            rejectedScenarioRevisionIds: value.rejectedScenarioRevisionIds,
            ...(value.feedback ? { feedback: value.feedback } : {}),
          },
        },
      },
      undefined,
      trustedHumanCoordinatorSession,
    )
    return await continueAfterJourneyReview(value.journeyId, project.id, result)
  } catch (error) {
    return qualityJourneyActionError(error)
  }
}

export async function commentQualityJourneyScenarioPortfolioAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = scenarioCommentSchema.parse(input)
    const project = await requireActiveProjectForMutation()
    const result = await commentQualityJourneyScenarioPortfolio(
      {
        ...value,
        targetProjectId: project.id,
        actor: 'USER',
      },
      undefined,
      trustedHumanCoordinatorSession,
    )
    revalidatePath(`/quality-journeys/${value.journeyId}`)
    return { status: 201, success: true, data: result }
  } catch (error) {
    return qualityJourneyActionError(error)
  }
}

export async function disposeQualityJourneyScenarioCommentAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = scenarioCommentDispositionSchema.parse(input)
    const project = await requireActiveProjectForMutation()
    const result = await disposeQualityJourneyScenarioComment(
      { ...value, targetProjectId: project.id, actor: 'USER' },
      undefined,
      trustedHumanCoordinatorSession,
    )
    revalidatePath(`/quality-journeys/${value.journeyId}`)
    return { status: 200, success: true, data: result }
  } catch (error) {
    return qualityJourneyActionError(error)
  }
}

export async function checkScenarioPagesAction(input: unknown) {
  const parsed = z
    .object({ journeyId: id, expectedStateHash: hash, expectedReviewHash: hash })
    .strict()
    .safeParse(input)
  if (!parsed.success) return { controls: [], issue: 'SCOPE', limitations: [] }
  const { journeyId, ...review } = parsed.data
  const project = await requireActiveProjectForMutation()
  const pages = await checkScenarioPages(prisma, { journeyId, targetProjectId: project.id, review })
  const available = pages?.filter(page => page.observed) ?? []
  const issue = !pages?.length
    ? 'SCOPE'
    : available.length
      ? pages.some(page => page.issue)
        ? 'PARTIAL'
        : null
      : pages[0].issue
  const limitations = [...new Set(available.flatMap(page => page.limitations))]
  if (available.length && available.length !== pages?.length) limitations.push('unavailable')
  return { controls: available.flatMap(page => page.controls), issue, limitations }
}

export async function requestQualityJourneyScenarioRevisionAction(input: unknown): Promise<ActionResponse> {
  try {
    const value = scenarioRevisionRequestSchema.parse(input)
    const project = await requireActiveProjectForMutation()
    const result = await requestQualityJourneyScenarioRevision(
      {
        expectedReviewHash: value.expectedReviewHash,
        command: {
          schemaVersion: 'appraise.quality-journey/v1',
          commandId: value.commandId,
          journeyId: value.journeyId,
          targetProjectId: project.id,
          actor: 'USER',
          command: 'REQUEST_SCENARIO_REVISION',
          expectedStateHash: value.expectedStateHash,
          idempotencyKey: value.idempotencyKey,
          inputArtifactRefs: [scenarioArtifactRef(value)],
          payload: {
            reviewedRevisionId: value.portfolioRevisionId,
            reviewedHash: value.portfolioHash,
            feedback: value.feedback,
          },
        },
      },
      undefined,
      trustedHumanCoordinatorSession,
    )
    return await continueAfterJourneyReview(value.journeyId, project.id, result)
  } catch (error) {
    return qualityJourneyActionError(error)
  }
}
