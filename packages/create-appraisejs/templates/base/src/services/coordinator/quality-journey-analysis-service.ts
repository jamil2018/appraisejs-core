import { memoryRef } from '@/lib/quality-journey/memory-scope'
import { regressionRef } from '@/lib/quality-journey/regression-scope'
import { readAppManagedAnalysisCorrectionIssuanceInTransaction } from './app-managed-analysis-correction'
import { parseAnalysisCriteriaFeedback } from '@/lib/quality-journey/analysis-feedback'
import {
  assertExternalAnalysisGeneration,
  assertCurrentExternalAnalysisAuthorization,
  assertManagedAnalysisAssignmentEvidence,
  assertManagedAnalysisRoleContract,
  assertManagedAnalysisArtifactBindings,
  assertManagedAnalysisCurrentInputs,
  assertManagedAnalysisSuccessorInputs,
  assertPublishableAnalysisLeaf,
  assertPublishableAnalysisWork,
  assertPublishableAnalysisAttempt,
} from './quality-journey-analysis-authority'
import { projectExternalQualityJourneySubmission } from './quality-journey-external-submission-input'
import {
  prepareManagedAnalysisDiscoveryTarget,
  readAnalysisDiscoveryTarget,
  type DiscoveryTargetBinding,
} from './quality-journey-managed-discovery-setup'
import { createHash } from 'node:crypto'
import type { Prisma, PrismaClient, QualityJourneyWorkItem, QualityJourneyWorkAttempt } from '@prisma/client'
import { z } from 'zod'
import prisma from '@/config/db-config'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import {
  analysisAnswerRequestSchema,
  analysisCharterSchema,
  analysisSubmissionSchema,
  createQualityJourneyKernelState,
  hashAnalysisAnswer,
  hashAnalysisCharter,
  hashAnalysisQuestion,
  hashCanonical,
  journeyCommandSchema,
  parseQualityJourneyRequirement,
  qualityJourneyContractVersion,
  type QualityJourneyStage,
} from '@/lib/quality-journey'
import { ServiceError } from '@/services/shared/errors'
import {
  assertCoordinatorMutationSession,
  trustedHumanCoordinatorSession,
  type CoordinatorSessionCredentials,
} from './quality-journey-coordinator-session'
import {
  assertJourneyBusinessGroupSupportsNoInvalidationInTransaction,
  withJourneyBusinessWriteJoinInTransaction,
  type AttemptTerminalInput,
  type BeforeJourneyBusinessWrite,
  type QueueAttemptTerminal,
} from './quality-journey-business-write-join'
import {
  ensureQualityJourneyAnalysisFollowupWithBusinessJoinInTransaction,
  readQualityJourneyAnalysisFollowupInTransaction,
  readQualityJourneyAnalysisFollowupIssuanceInTransaction,
  assertExternalAnalyzerAttemptPrincipal,
  acceptExternalQualityJourneySubmissionInTransaction,
  completeExternalAnalyzerWorkWithBusinessJoinInTransaction,
  completeQualityJourneyWorkWithBusinessJoinInTransaction,
  externalAnalyzerAdmissionProtocol,
  submitDurableQualityJourneyCommandWithBusinessJoinInTransaction,
  type ExternalAnalyzerProjectPrincipal,
  type WorkCompletionInput,
} from './quality-journey-service'
import { assertCriteriaCanBeChecked } from './journey-design-preflight'
import { ensureQualityJourneyDiscoveryForApprovedAnalysis } from './quality-journey-discovery-service'

type Db = PrismaClient | Prisma.TransactionClient
const json = (value: unknown) => canonicalContractJson(value)
const hash = (value: unknown) => hashCanonical(value)
const artifactRecordId = (journeyId: string, identityKey: string) =>
  `qja_${createHash('sha256').update(`${journeyId}:${identityKey}`).digest('hex').slice(0, 24)}`

async function journeyOrThrow(journeyId: string, targetProjectId: string, db: Db) {
  const journey = await db.qualityJourney.findFirst({ where: { id: journeyId, targetProjectId } })
  if (!journey) throw new ServiceError('Quality Journey not found.', 'NOT_FOUND')
  return journey
}

function nextStateHash(
  row: {
    id: string
    targetProjectId: string
    activeCycleId: string
    stage: string
    activeRevisionIdsJson: string
    analysisReviewHash: string | null
    blockerIdsJson: string
    activeWorkItemIdsJson: string
  },
  unresolvedQuestionIds: readonly string[],
  analysisReviewHash: string,
) {
  return createQualityJourneyKernelState({
    journeyId: row.id,
    targetProjectId: row.targetProjectId,
    activeCycleId: row.activeCycleId,
    stage: row.stage as QualityJourneyStage,
    activeRevisionIds: JSON.parse(row.activeRevisionIdsJson),
    analysisReviewHash,
    unresolvedQuestionIds,
    blockerIds: JSON.parse(row.blockerIdsJson),
    activeWorkItemIds: JSON.parse(row.activeWorkItemIdsJson),
  }).stateHash
}

async function setAnalysisReviewProjection(
  row: Awaited<ReturnType<typeof journeyOrThrow>>,
  input: { unresolvedQuestionIds: readonly string[]; reviewHash: string },
  eventType: 'ANALYSIS_SUBMITTED' | 'ANALYSIS_ANSWERED',
  payload: unknown,
  tx: Prisma.TransactionClient,
) {
  const normalized = [...new Set(input.unresolvedQuestionIds)].sort()
  if (
    json((JSON.parse(row.unresolvedQuestionIdsJson) as string[]).sort()) === json(normalized) &&
    row.analysisReviewHash === input.reviewHash
  )
    return row
  const successorStateHash = nextStateHash(row, normalized, input.reviewHash)
  const updated = await tx.qualityJourney.updateMany({
    where: { id: row.id, version: row.version, stateHash: row.stateHash },
    data: {
      analysisReviewHash: input.reviewHash,
      unresolvedQuestionIdsJson: json(normalized),
      stateHash: successorStateHash,
      version: { increment: 1 },
    },
  })
  if (updated.count !== 1)
    throw new ServiceError('Quality Journey changed while reconciling analysis questions.', 'CONFLICT')
  const sequence = (await tx.qualityJourneyEvent.count({ where: { journeyId: row.id } })) + 1
  await tx.qualityJourneyEvent.create({
    data: {
      id: `qje_analysis_${createHash('sha256').update(`${row.id}:${eventType}:${sequence}:${successorStateHash}`).digest('hex').slice(0, 24)}`,
      journeyId: row.id,
      targetProjectId: row.targetProjectId,
      sequence,
      eventType,
      predecessorStateHash: row.stateHash,
      successorStateHash,
      payloadJson: json(payload),
    },
  })
  return tx.qualityJourney.findUniqueOrThrow({ where: { id: row.id } })
}

function analysisArtifactIdentity(charter: ReturnType<typeof analysisCharterSchema.parse>) {
  return `ANALYSIS_CHARTER_REVISION:${charter.charterId}:${charter.analysisRevisionId}`
}

function questionArtifactIdentity(questionId: string, analysisRevisionId: string) {
  return `ANALYSIS_QUESTION:${questionId}:${analysisRevisionId}`
}

function answerArtifactIdentity(answerId: string) {
  return `ANALYSIS_ANSWER:${answerId}:unrevisioned`
}

async function createImmutableArtifact(
  input: {
    journeyId: string
    targetProjectId: string
    cycleId: string
    identityKey: string
    kind: 'ANALYSIS_CHARTER_REVISION' | 'ANALYSIS_QUESTION' | 'ANALYSIS_ANSWER' | 'JOURNEY_APPROVAL'
    artifactId: string
    revisionId?: string
    contentHash: string
    payload: unknown
  },
  tx: Prisma.TransactionClient,
) {
  const id = artifactRecordId(input.journeyId, input.identityKey)
  const existing = await tx.qualityJourneyArtifact.findUnique({
    where: { journeyId_identityKey: { journeyId: input.journeyId, identityKey: input.identityKey } },
  })
  if (existing) {
    if (existing.contentHash !== input.contentHash || existing.artifactJson !== json(input.payload))
      throw new ServiceError(
        'Quality Journey immutable artifact identity conflicts with different payload.',
        'CONFLICT',
      )
    return existing
  }
  return tx.qualityJourneyArtifact.create({
    data: {
      id,
      identityKey: input.identityKey,
      journeyId: input.journeyId,
      targetProjectId: input.targetProjectId,
      cycleId: input.cycleId,
      kind: input.kind,
      artifactId: input.artifactId,
      revisionId: input.revisionId,
      contentHash: input.contentHash,
      artifactJson: json(input.payload),
    },
  })
}

function exactCharterRef(charter: ReturnType<typeof analysisCharterSchema.parse>, contentHash: string) {
  return {
    kind: 'ANALYSIS_CHARTER_REVISION' as const,
    artifactId: charter.charterId,
    revisionId: charter.analysisRevisionId,
    contentHash,
  }
}

/** Review identity is deliberately content-addressed from the charter and
 * append-only Q&A payloads. It contains no timestamps or database row IDs. */
async function currentAnalysisReviewHash(analysisRevisionId: string, tx: Prisma.TransactionClient) {
  const revision = await tx.qualityJourneyAnalysisRevision.findUniqueOrThrow({
    where: { id: analysisRevisionId },
    include: { questions: { include: { answers: true } } },
  })
  return hash({
    domain: 'appraise.quality-journey-analysis-review/v1',
    analysisRevisionId: revision.id,
    charterHash: revision.contentHash,
    questions: revision.questions
      .map(question => ({
        questionId: question.questionId,
        contentHash: question.contentHash,
        required: question.required,
        answers: question.answers
          .map(answer => ({ answerId: answer.answerId, contentHash: answer.contentHash }))
          .sort((left, right) => left.answerId.localeCompare(right.answerId)),
      }))
      .sort((left, right) => left.questionId.localeCompare(right.questionId)),
  })
}

/** Returns the control plane plus immutable payload records. It intentionally
 * has no UI or MCP envelope; wrappers are a later Phase 3 increment. */
export async function getQualityJourneyAnalysis(
  input: { journeyId: string; targetProjectId: string },
  client: PrismaClient = prisma,
) {
  await journeyOrThrow(input.journeyId, input.targetProjectId, client)
  const revisions = await client.qualityJourneyAnalysisRevision.findMany({
    where: { journeyId: input.journeyId },
    orderBy: { createdAt: 'asc' },
    include: {
      artifact: true,
      questions: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        include: {
          artifact: true,
          answers: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { artifact: true } },
        },
      },
      publication: true,
      decision: { include: { artifact: true } },
    },
  })
  const feedbacks = await client.qualityJourneyArtifact.findMany({
    where: {
      journeyId: input.journeyId,
      targetProjectId: input.targetProjectId,
      kind: 'ANALYSIS_REVISION_FEEDBACK',
    },
  })
  return {
    revisions: revisions.map(revision => {
      const matching = feedbacks.filter(artifact => artifact.revisionId === revision.artifactRevisionId)
      if (matching.length !== 1) return revision
      const artifact = matching[0]!
      try {
        const payload = JSON.parse(artifact.artifactJson)
        if (
          hash(payload) !== artifact.contentHash ||
          payload.reviewedHash !== revision.contentHash ||
          payload.reviewedRevisionId !== revision.artifactRevisionId ||
          typeof payload.feedback !== 'string'
        )
          return revision
        const charter = analysisCharterSchema.parse(JSON.parse(revision.artifact.artifactJson))
        return { ...revision, criteriaFeedback: parseAnalysisCriteriaFeedback(charter, payload.feedback) }
      } catch {
        return revision
      }
    }),
  }
}

type AnalysisSubmission = ReturnType<typeof analysisSubmissionSchema.parse>
type AnalysisCharter = ReturnType<typeof analysisCharterSchema.parse>
type ExternalAnalysisSubmission = Omit<AnalysisSubmission, 'ownerToken'> & {
  ownerToken: string
  external: {
    principal: ExternalAnalyzerProjectPrincipal
    assignmentId: string
    assignmentGeneration: number
    clientIdempotencyKey: string
  }
}
type AnyAnalysisSubmission = AnalysisSubmission | ExternalAnalysisSubmission

export function assertStructuredRequirementTraceability(requirementInput: unknown, charterInput: unknown) {
  const charter = analysisCharterSchema.parse(charterInput)
  const requirement = parseQualityJourneyRequirement(requirementInput)
  const suppliedFields = [
    'context',
    'coverageRigor',
    'testDimensions',
    'includedScope',
    'excludedScope',
    'environmentIds',
    'actors',
    'testDataNeeds',
    'constraints',
    'risks',
    'desiredEvidenceSignals',
  ].filter(field => requirement[field as keyof typeof requirement] !== undefined)
  const refsForLine = (line: string) => regressionRef(line) ?? memoryRef(line)
  const selected = new Set(requirement.includedScope?.map(refsForLine).filter((ref): ref is string => !!ref))
  const seen = new Set<string>()
  for (const item of charter.requirements) {
    const refs = item.sourceRefs.filter(ref => /^(?:regression\.[a-f0-9]{24}$|memory\.)/.test(ref))
    if (!refs.length) continue
    const ref = refs[0]
    if (
      refs.length !== 1 ||
      !selected.has(ref) ||
      seen.has(ref) ||
      !item.sourceRefs.includes('intake.includedScope') ||
      item.sourceRefs.includes('intake.objective') ||
      !charter.obligations.some(row => row.requirementId === item.requirementId)
    )
      throw new ServiceError('Each selected regression or memory item needs its own requirement and check.', 'CONFLICT')
    seen.add(ref)
  }
  if (seen.size !== selected.size)
    throw new ServiceError('Analysis omitted a selected regression check or memory item.', 'CONFLICT')
  const isStructured = requirement.schemaVersion !== undefined || suppliedFields.length > 0
  if (!isStructured) return
  const sourceRefs = new Set(charter.requirements.flatMap(item => item.sourceRefs))
  const missing = ['objective', ...suppliedFields].filter(field => !sourceRefs.has(`intake.${field}`))
  if (missing.length)
    throw new ServiceError(`Analysis charter does not trace supplied intake fields: ${missing.join(', ')}.`, 'CONFLICT')
}

async function assertStructuredIntakeTraceability(
  charter: AnalysisCharter,
  journeyId: string,
  tx: Prisma.TransactionClient,
) {
  const revision = await tx.qualityJourneyRevision.findFirst({
    where: { id: charter.requirementRevisionId, journeyId },
    select: { contentJson: true },
  })
  if (!revision) throw new ServiceError('Analysis charter references an unknown requirement revision.', 'CONFLICT')
  assertStructuredRequirementTraceability(JSON.parse(revision.contentJson), charter)
}
type AnalysisOutputReference = {
  kind: 'ANALYSIS_CHARTER_REVISION' | 'ANALYSIS_QUESTION'
  artifactId: string
  revisionId: string
  contentHash: string
}

async function replayedAnalysisSubmission(
  submission: AnyAnalysisSubmission,
  submissionHash: string,
  tx: Prisma.TransactionClient,
) {
  const existing = await tx.qualityJourneyAnalysisRevision.findUnique({
    where: {
      journeyId_submissionIdempotencyKey: {
        journeyId: submission.journeyId,
        submissionIdempotencyKey: submission.idempotencyKey,
      },
    },
  })
  if (!existing) return null
  if (existing.submissionHash !== submissionHash)
    throw new ServiceError('Analysis submission idempotency key was reused with different input.', 'CONFLICT')
  return { replayed: true, analysisRevision: existing }
}

function assertAnalysisSubmissionMatchesJourney(
  submission: AnyAnalysisSubmission,
  charter: AnalysisCharter,
  journey: Awaited<ReturnType<typeof journeyOrThrow>>,
) {
  if (journey.stage !== 'ANALYSIS')
    throw new ServiceError('Analysis can only be submitted during the analysis stage.', 'CONFLICT')
  if (charter.cycleId !== journey.activeCycleId)
    throw new ServiceError('Analysis charter cycle is not the active journey cycle.', 'CONFLICT')
  const activeIds = JSON.parse(journey.activeRevisionIdsJson) as Record<string, string>
  if (charter.requirementRevisionId !== activeIds.journey)
    throw new ServiceError('Analysis charter does not bind the active requirement revision.', 'CONFLICT')
}

function assertAnalyzerAttemptAuthority(
  submission: AnyAnalysisSubmission,
  item: { id: string; role: string; status: string; inputHash: string },
  attempt: { id: string; workItemId: string; ownerTokenHash: string; leaseExpiresAt: Date; status: string },
) {
  if (attempt.id !== submission.attemptId || attempt.workItemId !== item.id)
    throw new ServiceError('Analysis submission does not bind a current work attempt.', 'UNAUTHORIZED')
  if (item.role !== 'REQUIREMENT_ANALYZER')
    throw new ServiceError('Only the Requirement Analyzer assignment may submit an Analysis Charter.', 'UNAUTHORIZED')
  if (
    !('external' in submission) &&
    attempt.ownerTokenHash !== createHash('sha256').update(submission.ownerToken).digest('hex')
  )
    throw new ServiceError('Analysis submission lease authority is invalid.', 'UNAUTHORIZED')
  if (attempt.leaseExpiresAt <= new Date() || item.status !== 'IN_PROGRESS' || attempt.status !== 'IN_PROGRESS')
    throw new ServiceError('Analysis submission work attempt is stale.', 'CONFLICT')
}

async function assertCurrentExternalAnalysisAuthority(
  submission: Extract<AnyAnalysisSubmission, { external: unknown }>,
  item: QualityJourneyWorkItem,
  attempt: QualityJourneyWorkAttempt,
  tx: Prisma.TransactionClient,
) {
  assertExternalAnalysisGeneration(submission.attemptId, submission.external, attempt)
  assertExternalAnalyzerAttemptPrincipal(attempt, submission.external.principal, submission.ownerToken)
  const authorization = attempt.authorizationId
    ? await tx.qualityJourneyWorkAuthorization.findUnique({ where: { id: attempt.authorizationId } })
    : null
  const currentAuthorization = await tx.qualityJourneyWorkAuthorization.findFirst({
    where: { workItemId: item.id, successorAuthorization: { is: null } },
    select: { id: true },
  })
  assertCurrentExternalAnalysisAuthorization(
    authorization,
    currentAuthorization,
    submission.external.principal,
    externalAnalyzerAdmissionProtocol,
  )
}

async function validatedAnalysisSubmissionContext(
  submission: AnyAnalysisSubmission,
  charter: AnalysisCharter,
  tx: Prisma.TransactionClient,
) {
  const journey = await journeyOrThrow(submission.journeyId, submission.targetProjectId, tx)
  assertAnalysisSubmissionMatchesJourney(submission, charter, journey)
  const item = await tx.qualityJourneyWorkItem.findFirst({
    where: { id: submission.workItemId, journeyId: journey.id, targetProjectId: journey.targetProjectId },
  })
  const attempt = await tx.qualityJourneyWorkAttempt.findUnique({ where: { leaseId: submission.leaseId } })
  if (!item || !attempt)
    throw new ServiceError('Analysis submission does not bind a current work attempt.', 'UNAUTHORIZED')
  if ('external' in submission) await assertCurrentExternalAnalysisAuthority(submission, item, attempt, tx)
  assertAnalyzerAttemptAuthority(submission, item, attempt)
  const managedFollowup = await validatedManagedAnalysisFollowupContext(submission, charter, journey, item, attempt, tx)
  if (!managedFollowup) {
    if (item.inputHash !== journey.stateHash)
      throw new ServiceError('Analysis submission input hash is stale.', 'CONFLICT')
    const activeIds = JSON.parse(journey.activeRevisionIdsJson) as Record<string, string>
    if (
      submission.predecessorAnalysisRevisionId !== activeIds.analysis &&
      (activeIds.analysis || submission.predecessorAnalysisRevisionId)
    )
      throw new ServiceError('Analysis successor does not bind the current reviewed analysis revision.', 'CONFLICT')
  }
  return { journey, item, attempt }
}

type ManagedAnalysisIssuance = Pick<
  Awaited<ReturnType<typeof readQualityJourneyAnalysisFollowupIssuanceInTransaction>>,
  'descriptor' | 'causeHash' | 'inputHash' | 'inputArtifacts'
>
function assertManagedAnalysisAssignmentBindings(
  issued: ManagedAnalysisIssuance,
  item: QualityJourneyWorkItem,
  attempt: QualityJourneyWorkAttempt,
  authorization: { authorizationHash: string; roleContractDigest: string },
  manifest: Record<string, unknown>,
  authorized: Record<string, unknown>,
) {
  assertManagedAnalysisAssignmentEvidence(issued, attempt, authorization, manifest, authorized)
  assertManagedAnalysisRoleContract(issued, item, authorization, manifest)
  assertManagedAnalysisArtifactBindings(issued, item, manifest, authorized)
}

function assertManagedAnalysisFollowupAssignment(
  journey: Awaited<ReturnType<typeof journeyOrThrow>>,
  item: QualityJourneyWorkItem,
  attempt: QualityJourneyWorkAttempt,
): asserts attempt is QualityJourneyWorkAttempt & {
  authorizationId: string
  assignmentJson: string
  assignmentHash: string
} {
  if (
    !attempt.authorizationId ||
    journey.status !== 'ACTIVE' ||
    item.currentAttempt !== attempt.attempt ||
    item.cycleId !== journey.activeCycleId ||
    !attempt.externalAdmissionId ||
    !attempt.externalAdmittedAt ||
    !attempt.assignmentJson ||
    !attempt.assignmentHash
  )
    throw new ServiceError('Managed Analysis follow-up assignment requires recovery.', 'CONFLICT')
}

async function validatedManagedAnalysisFollowupContext(
  submission: AnyAnalysisSubmission,
  charter: AnalysisCharter,
  journey: Awaited<ReturnType<typeof journeyOrThrow>>,
  item: QualityJourneyWorkItem,
  attempt: QualityJourneyWorkAttempt,
  tx: Prisma.TransactionClient,
) {
  if (journey.hostingMode !== 'APP_SERVER_LOCAL_V1' || !('external' in submission)) return null
  const accepted = await tx.qualityJourneyAnalysisRevision.count({
    where: { journeyId: journey.id, cycleId: journey.activeCycleId },
  })
  const correction = await readAppManagedAnalysisCorrectionIssuanceInTransaction(
    { journeyId: journey.id, targetProjectId: journey.targetProjectId, workItemId: item.id },
    tx,
  )
  if (!accepted && !correction) return null
  assertManagedAnalysisFollowupAssignment(journey, item, attempt)
  if (correction && !accepted) {
    const authorization = await tx.qualityJourneyWorkAuthorization.findUniqueOrThrow({
      where: { id: attempt.authorizationId },
    })
    const manifest = JSON.parse(attempt.assignmentJson)
    const authorized = JSON.parse(authorization.authorizationJson)
    const requirement = (
      JSON.parse(correction.inputArtifactRefsJson) as Array<{ kind: string; artifactId: string; revisionId?: string }>
    ).filter(ref => ref.kind === 'JOURNEY_REVISION')
    if (
      authorization.id !== correction.authorizationId ||
      item.inputHash !== correction.inputHash ||
      manifest.inputHash !== correction.inputHash ||
      hashCanonical(manifest) !== attempt.assignmentHash ||
      hashCanonical(authorized) !== authorization.authorizationHash ||
      canonicalContractJson(manifest.inputArtifacts) !== correction.inputArtifactRefsJson ||
      canonicalContractJson(authorized.inputArtifacts) !== correction.inputArtifactRefsJson ||
      requirement.length !== 1 ||
      charter.requirementRevisionId !== requirement[0]!.revisionId ||
      submission.predecessorAnalysisRevisionId
    )
      throw new ServiceError('Initial Analysis correction does not bind its exact canonical grant.', 'CONFLICT')
    return correction
  }
  const snapshot = await readQualityJourneyAnalysisFollowupInTransaction(
    { journeyId: journey.id, targetProjectId: journey.targetProjectId },
    tx,
  )
  let issued: ManagedAnalysisIssuance
  if (correction) {
    if (
      !snapshot?.ready ||
      snapshot.inputHash !== correction.inputHash ||
      canonicalContractJson(snapshot.inputArtifacts) !== correction.inputArtifactRefsJson ||
      attempt.authorizationId !== correction.authorizationId
    )
      throw new ServiceError('Corrected Analysis input differs from its exact issued snapshot.', 'CONFLICT')
    issued = snapshot
  } else {
    issued = await readQualityJourneyAnalysisFollowupIssuanceInTransaction(
      {
        journeyId: journey.id,
        targetProjectId: journey.targetProjectId,
        workItemId: item.id,
        authorizationId: attempt.authorizationId,
      },
      tx,
    )
  }
  const authorization = await tx.qualityJourneyWorkAuthorization.findUniqueOrThrow({
    where: { id: attempt.authorizationId },
  })
  const manifest = JSON.parse(attempt.assignmentJson)
  const authorized = JSON.parse(authorization.authorizationJson)
  assertManagedAnalysisCurrentInputs(snapshot, issued, item)
  assertManagedAnalysisAssignmentBindings(issued, item, attempt, authorization, manifest, authorized)
  const resolved = new Set(charter.resolvedQuestionAnswerIds)
  if (issued.descriptor.questions.some(q => q.answer && !resolved.has(q.answer.artifactId)))
    throw new ServiceError('The revised criteria must incorporate every current answer.', 'CONFLICT')
  assertManagedAnalysisSuccessorInputs(
    submission.predecessorAnalysisRevisionId,
    charter.requirementRevisionId,
    journey,
    issued,
  )
  return issued
}

function assertStableRequirementLineage(charter: AnalysisCharter, predecessorCharter: AnalysisCharter) {
  const priorRequirementIds = new Set(predecessorCharter.requirements.map(requirement => requirement.requirementId))
  const currentRequirementIds = new Set(charter.requirements.map(requirement => requirement.requirementId))
  const priorRetiredRequirementIds = new Set(predecessorCharter.retiredRequirementIds)
  const restoredRetiredId = [...priorRetiredRequirementIds].some(id => !charter.retiredRequirementIds.includes(id))
  const silentlyRemovedId = [...priorRequirementIds].some(
    id => !currentRequirementIds.has(id) && !charter.retiredRequirementIds.includes(id),
  )
  const reusedRetiredId = [...currentRequirementIds].some(id => priorRetiredRequirementIds.has(id))
  if (restoredRetiredId || silentlyRemovedId || reusedRetiredId)
    throw new ServiceError('Analysis successor violates stable requirement ID lineage.', 'CONFLICT')
}

async function assertResolvedAnswersUseCurrentHeads(answers: readonly { id: string }[], tx: Prisma.TransactionClient) {
  if (answers.length === 0) return
  const superseded = await tx.qualityJourneyAnalysisAnswer.findMany({
    where: { correctionOfAnswerId: { in: answers.map(answer => answer.id) } },
    select: { answerId: true },
  })
  if (superseded.length > 0)
    throw new ServiceError(
      'Analysis successor must reference the current answer head for every resolved question.',
      'CONFLICT',
    )
}

async function validatedAnalysisSuccessorLineage(
  submission: AnalysisSubmission,
  charter: AnalysisCharter,
  journeyId: string,
  tx: Prisma.TransactionClient,
) {
  const predecessor = submission.predecessorAnalysisRevisionId
    ? await tx.qualityJourneyAnalysisRevision.findFirst({
        where: { id: submission.predecessorAnalysisRevisionId, journeyId },
        include: { artifact: true },
      })
    : null
  if (submission.predecessorAnalysisRevisionId && !predecessor)
    throw new ServiceError('Analysis predecessor is outside the journey.', 'CONFLICT')
  const resolvedAnswers = await tx.qualityJourneyAnalysisAnswer.findMany({
    where: { journeyId, answerId: { in: charter.resolvedQuestionAnswerIds } },
    include: { question: true },
  })
  const hasForeignAnswer = resolvedAnswers.some(
    answer => !predecessor || answer.question.analysisRevisionId !== predecessor.id,
  )
  if (resolvedAnswers.length !== charter.resolvedQuestionAnswerIds.length || hasForeignAnswer)
    throw new ServiceError('Analysis successor references answers outside its immediate predecessor.', 'CONFLICT')
  await assertResolvedAnswersUseCurrentHeads(resolvedAnswers, tx)
  if (!predecessor) return { predecessor, resolvedAnswers }
  assertStableRequirementLineage(charter, analysisCharterSchema.parse(JSON.parse(predecessor.artifact.artifactJson)))
  const predecessorQuestions = await tx.qualityJourneyAnalysisQuestion.findMany({
    where: { analysisRevisionId: predecessor.id, required: true },
  })
  const carriedQuestionIds = new Set(charter.questions.map(question => question.questionId))
  const resolvedQuestionIds = new Set(resolvedAnswers.map(answer => answer.question.questionId))
  if (
    predecessorQuestions.some(
      question => !carriedQuestionIds.has(question.questionId) && !resolvedQuestionIds.has(question.questionId),
    )
  )
    throw new ServiceError('A required predecessor question cannot be silently withdrawn from a successor.', 'CONFLICT')
  return { predecessor, resolvedAnswers }
}

async function createAnalysisRevision(
  input: {
    submission: AnyAnalysisSubmission
    charter: AnalysisCharter
    submissionHash: string
    journey: Awaited<ReturnType<typeof journeyOrThrow>>
    predecessorRevisionId?: string
    workItemId: string
    attemptId: string
    inputHash: string
  },
  tx: Prisma.TransactionClient,
) {
  const contentHash = hashAnalysisCharter(input.charter)
  const artifact = await createImmutableArtifact(
    {
      journeyId: input.journey.id,
      targetProjectId: input.journey.targetProjectId,
      cycleId: input.journey.activeCycleId,
      identityKey: analysisArtifactIdentity(input.charter),
      kind: 'ANALYSIS_CHARTER_REVISION',
      artifactId: input.charter.charterId,
      revisionId: input.charter.analysisRevisionId,
      contentHash,
      payload: input.charter,
    },
    tx,
  )
  const revision = await tx.qualityJourneyAnalysisRevision.create({
    data: {
      id: input.charter.analysisRevisionId,
      journeyId: input.journey.id,
      targetProjectId: input.journey.targetProjectId,
      cycleId: input.journey.activeCycleId,
      artifactRecordId: artifact.id,
      artifactId: input.charter.charterId,
      artifactRevisionId: input.charter.analysisRevisionId,
      revision: (await tx.qualityJourneyAnalysisRevision.count({ where: { journeyId: input.journey.id } })) + 1,
      contentHash,
      predecessorRevisionId: input.predecessorRevisionId,
      submissionIdempotencyKey: input.submission.idempotencyKey,
      submissionHash: input.submissionHash,
      submittedWorkItemId: input.workItemId,
      submittedAttemptId: input.attemptId,
      inputHash: input.inputHash,
    },
  })
  return { revision, contentHash }
}

async function createAnalysisQuestions(
  charter: AnalysisCharter,
  revision: { id: string },
  journey: Awaited<ReturnType<typeof journeyOrThrow>>,
  tx: Prisma.TransactionClient,
) {
  const outputRefs: AnalysisOutputReference[] = []
  for (const question of charter.questions) {
    const contentHash = hashAnalysisQuestion(question)
    const artifact = await createImmutableArtifact(
      {
        journeyId: journey.id,
        targetProjectId: journey.targetProjectId,
        cycleId: journey.activeCycleId,
        identityKey: questionArtifactIdentity(question.questionId, charter.analysisRevisionId),
        kind: 'ANALYSIS_QUESTION',
        artifactId: question.questionId,
        revisionId: charter.analysisRevisionId,
        contentHash,
        payload: question,
      },
      tx,
    )
    await tx.qualityJourneyAnalysisQuestion.create({
      data: {
        id: `qjaq_${createHash('sha256').update(`${revision.id}:${question.questionId}`).digest('hex').slice(0, 24)}`,
        journeyId: journey.id,
        analysisRevisionId: revision.id,
        artifactRecordId: artifact.id,
        questionId: question.questionId,
        contentHash,
        required: question.required,
      },
    })
    outputRefs.push({
      kind: 'ANALYSIS_QUESTION',
      artifactId: question.questionId,
      revisionId: charter.analysisRevisionId,
      contentHash,
    })
  }
  return outputRefs
}

async function completeAnalysisSubmission(
  input: {
    submission: AnyAnalysisSubmission
    charter: AnalysisCharter
    journey: Awaited<ReturnType<typeof journeyOrThrow>>
    item: { id: string; roleContractDigest: string; inputHash: string }
    attempt: { id: string }
    outputRefs: AnalysisOutputReference[]
  },
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  queueAttemptTerminal: QueueAttemptTerminal,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const result: WorkCompletionInput['result'] = {
    schemaVersion: qualityJourneyContractVersion,
    assignmentId: `qjma_${input.attempt.id}`,
    workItemId: input.item.id,
    attemptId: input.attempt.id,
    roleContractDigest: input.item.roleContractDigest,
    inputHash: input.item.inputHash,
    role: 'REQUIREMENT_ANALYZER',
    status: 'COMPLETED',
    outputs: input.outputRefs,
    evidenceReceipts: [],
    assumptions: input.charter.assumptions,
    blockers: [],
    unresolvedQuestions: input.charter.questions.map(question => ({
      questionId: question.questionId,
      prompt: question.prompt,
      required: question.required,
    })),
    submittedAt: new Date().toISOString(),
  }
  const completionInput = {
    ...(typeof coordinatorSession === 'object' ? coordinatorSession : {}),
    journeyId: input.journey.id,
    targetProjectId: input.journey.targetProjectId,
    workItemId: input.item.id,
    leaseId: input.submission.leaseId,
    ownerToken: input.submission.ownerToken,
    result,
  }
  return 'external' in input.submission
    ? completeExternalAnalyzerWorkWithBusinessJoinInTransaction(completionInput, tx, beforeWrite, queueAttemptTerminal)
    : completeQualityJourneyWorkWithBusinessJoinInTransaction(completionInput, tx, beforeWrite, queueAttemptTerminal)
}

async function reconcileSubmittedAnalysisReview(
  journey: Awaited<ReturnType<typeof journeyOrThrow>>,
  charter: AnalysisCharter,
  revisionId: string,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  terminal: AttemptTerminalInput | undefined,
) {
  const unresolvedQuestionIds = charter.questions
    .filter(question => question.required)
    .map(question => question.questionId)
  // Only the finite review projection and ANALYSIS_SUBMITTED event follow
  // terminal completion. This helper never issues follow-up work.
  await beforeWrite(
    tx,
    { journeyId: journey.id, targetProjectId: journey.targetProjectId },
    terminal && {
      kind: 'ROLE_OUTPUT_FINALIZATION',
      terminalAttemptId: terminal.attemptId,
      terminalResultHash: terminal.resultHash,
    },
  )
  await setAnalysisReviewProjection(
    journey,
    { unresolvedQuestionIds, reviewHash: await currentAnalysisReviewHash(revisionId, tx) },
    'ANALYSIS_SUBMITTED',
    { analysisRevisionId: revisionId, unresolvedQuestionIds },
    tx,
  )
}

async function submitQualityJourneyAnalysisSuccessorInTransaction(
  submission: AnyAnalysisSubmission,
  charter: AnalysisCharter,
  submissionHash: string,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  queueAttemptTerminal: QueueAttemptTerminal,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const replay = await replayedAnalysisSubmission(submission, submissionHash, tx)
  if (replay) return replay
  const { journey, item, attempt } = await validatedAnalysisSubmissionContext(submission, charter, tx)
  await assertStructuredIntakeTraceability(charter, journey.id, tx)
  const lineage = await validatedAnalysisSuccessorLineage(submission, charter, journey.id, tx)
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, submission)
  await beforeWrite(tx, submission)
  // Model-generated revision names are not globally unique. After acquiring the write fence,
  // resolve collisions before hashing any published references. Replay still authenticates the
  // original submission, including the original name, and returns the already assigned revision.
  if (
    journey.hostingMode === 'APP_SERVER_LOCAL_V1' &&
    attempt.dispatchAdapterId === 'APP_SERVER_LOCAL_V1_ANALYSIS' &&
    (await tx.qualityJourneyAnalysisRevision.findUnique({
      where: { id: charter.analysisRevisionId },
      select: { id: true },
    }))
  ) {
    charter = {
      ...charter,
      analysisRevisionId:
        'qjar_' + hashCanonical({ journeyId: journey.id, attemptId: attempt.id, submissionHash }).slice(7),
    }
  }
  const { revision, contentHash } = await createAnalysisRevision(
    {
      submission,
      charter,
      submissionHash,
      journey,
      predecessorRevisionId: lineage.predecessor?.id,
      workItemId: item.id,
      attemptId: attempt.id,
      inputHash: item.inputHash,
    },
    tx,
  )
  const outputRefs: AnalysisOutputReference[] = [exactCharterRef(charter, contentHash)]
  outputRefs.push(...(await createAnalysisQuestions(charter, revision, journey, tx)))
  let terminal: AttemptTerminalInput | undefined
  const queueAnalysisTerminal: QueueAttemptTerminal = async (actualTx, scope, input) => {
    const exact = Object.freeze({ ...input })
    await queueAttemptTerminal(actualTx, scope, exact)
    terminal = exact
  }
  const completion = await completeAnalysisSubmission(
    { submission, charter, journey, item, attempt, outputRefs },
    tx,
    beforeWrite,
    queueAnalysisTerminal,
    coordinatorSession,
  )
  await reconcileSubmittedAnalysisReview(
    await journeyOrThrow(journey.id, journey.targetProjectId, tx),
    charter,
    revision.id,
    tx,
    beforeWrite,
    terminal,
  )
  return { replayed: completion.replayed, analysisRevision: revision }
}

/** The Analyzer may only submit against its current, receipt-validated work
 * attempt. The atomic completion records the normal Phase 1 work event. */
export async function submitQualityJourneyAnalysisSuccessor(
  input: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const submission = analysisSubmissionSchema.parse(input)
  const charter = submission.charter
  if (charter.journeyId !== submission.journeyId || charter.targetProjectId !== submission.targetProjectId)
    throw new ServiceError('Analysis charter identity does not match its assignment scope.', 'CONFLICT')
  const submissionHash = hash({ ...submission, ownerToken: undefined })
  return client.$transaction(async tx => {
    await assertCoordinatorMutationSession(coordinatorSession, submission, tx)
    return withJourneyBusinessWriteJoinInTransaction(
      tx,
      submission,
      coordinatorSession,
      (beforeWrite, queueAttemptTerminal) =>
        submitQualityJourneyAnalysisSuccessorInTransaction(
          submission,
          charter,
          submissionHash,
          tx,
          beforeWrite,
          queueAttemptTerminal,
          coordinatorSession,
        ),
    )
  })
}

const externalAnalysisSubmissionSchema = z
  .object({
    journeyId: z.string().min(1).max(200),
    targetProjectId: z.string().min(1).max(200),
    workItemId: z.string().min(1).max(200),
    attemptId: z.string().min(1).max(200),
    assignmentId: z.string().min(1).max(200),
    assignmentGeneration: z.number().int().positive(),
    leaseId: z.string().min(1).max(200),
    assignmentSecret: z.string().min(32).max(2_000),
    idempotencyKey: z.string().min(1).max(200),
    predecessorAnalysisRevisionId: z.string().min(1).max(200).optional(),
    charter: analysisCharterSchema,
  })
  .strict()

async function authenticateExternalAnalysisReplay(
  submission: ExternalAnalysisSubmission,
  tx: Prisma.TransactionClient,
) {
  const journey = await journeyOrThrow(submission.journeyId, submission.targetProjectId, tx)
  const item = await tx.qualityJourneyWorkItem.findFirst({
    where: { id: submission.workItemId, journeyId: journey.id, targetProjectId: journey.targetProjectId },
  })
  const attempt = await tx.qualityJourneyWorkAttempt.findUnique({ where: { id: submission.attemptId } })
  if (!item || !attempt || attempt.workItemId !== item.id || attempt.leaseId !== submission.leaseId)
    throw new ServiceError('External Analysis submission does not bind its assignment.', 'UNAUTHORIZED')
  if (
    attempt.assignmentId !== submission.external.assignmentId ||
    attempt.assignmentGeneration !== submission.external.assignmentGeneration
  )
    throw new ServiceError('External Analysis submission generation is stale.', 'CONFLICT')
  assertExternalAnalyzerAttemptPrincipal(attempt, submission.external.principal, submission.ownerToken)
}

/**
 * Versioned external ingress. A route-derived project principal and the
 * one-time assignment secret authenticate replay before an expired or revoked
 * attempt may disclose its own committed outcome. New writes still pass the
 * full current-authority check in the shared canonical transaction below.
 */
export async function submitExternalQualityJourneyAnalysisSuccessor(
  input: unknown,
  principal: ExternalAnalyzerProjectPrincipal,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  if (principal.assurance !== 'PROJECT_CREDENTIAL_ONLY')
    throw new ServiceError('External Analysis principal assurance is invalid.', 'UNAUTHORIZED')
  const parsed = externalAnalysisSubmissionSchema.parse(input)
  if (parsed.charter.journeyId !== parsed.journeyId || parsed.charter.targetProjectId !== parsed.targetProjectId)
    throw new ServiceError('Analysis charter identity does not match its assignment scope.', 'CONFLICT')
  const { canonical, acceptance } = projectExternalQualityJourneySubmission(
    parsed,
    { role: 'REQUIREMENT_ANALYZER', operation: 'ANALYSIS_SUBMIT' },
    principal,
    coordinatorSession,
  )
  const submission: ExternalAnalysisSubmission = {
    ...canonical,
    external: {
      principal,
      assignmentId: parsed.assignmentId,
      assignmentGeneration: parsed.assignmentGeneration,
      clientIdempotencyKey: parsed.idempotencyKey,
    },
  }
  const submissionHash = hash({ ...submission, ownerToken: undefined })
  return client.$transaction(async tx => {
    const accepted = await acceptExternalQualityJourneySubmissionInTransaction(
      acceptance,
      tx,
      async (beforeWrite, queueAttemptTerminal) => {
        await assertCoordinatorMutationSession(coordinatorSession, submission, tx)
        await authenticateExternalAnalysisReplay(submission, tx)
        const replay = await replayedAnalysisSubmission(submission, submissionHash, tx)
        if (replay) return replay
        return submitQualityJourneyAnalysisSuccessorInTransaction(
          submission,
          parsed.charter,
          submissionHash,
          tx,
          beforeWrite,
          queueAttemptTerminal,
          coordinatorSession,
        )
      },
    )
    return { ...accepted.outcome, replayed: accepted.replayed || accepted.outcome.replayed }
  })
}

type AnalysisAnswerRequest = ReturnType<typeof analysisAnswerRequestSchema.parse>
type AnalysisAnswer = AnalysisAnswerRequest['answer']

async function replayedAnalysisAnswer(
  request: AnalysisAnswerRequest,
  requestHash: string,
  tx: Prisma.TransactionClient,
) {
  const existing = await tx.qualityJourneyAnalysisAnswer.findUnique({
    where: {
      journeyId_idempotencyKey: { journeyId: request.answer.journeyId, idempotencyKey: request.idempotencyKey },
    },
  })
  if (!existing) return null
  if (existing.requestHash !== requestHash)
    throw new ServiceError('Answer idempotency key was reused with different input.', 'CONFLICT')
  return { replayed: true, answer: existing }
}

async function assertAnswerBindsCurrentAcceptedLeaf(
  answer: AnalysisAnswer,
  journey: Awaited<ReturnType<typeof journeyOrThrow>>,
  tx: Prisma.TransactionClient,
) {
  const leaves = await tx.qualityJourneyAnalysisRevision.findMany({
    where: {
      journeyId: journey.id,
      targetProjectId: journey.targetProjectId,
      cycleId: journey.activeCycleId,
      successors: { none: {} },
    },
    select: { id: true },
  })
  if (leaves.length !== 1 || leaves[0]!.id !== answer.analysisRevisionId)
    throw new ServiceError('Analysis answer must bind the current accepted leaf in the active cycle.', 'CONFLICT')
}

async function assertAnswerTargetsUnreplacedCandidate(
  answer: AnalysisAnswer,
  journey: Awaited<ReturnType<typeof journeyOrThrow>>,
  tx: Prisma.TransactionClient,
) {
  const pendingAnalyzer = await tx.qualityJourneyWorkItem.findFirst({
    where: {
      journeyId: journey.id,
      cycleId: journey.activeCycleId,
      role: 'REQUIREMENT_ANALYZER',
      ...(journey.hostingMode === 'APP_SERVER_LOCAL_V1'
        ? { id: { in: JSON.parse(journey.activeWorkItemIdsJson) as string[] } }
        : {}),
      status: { not: 'COMPLETED' },
    },
    select: { id: true },
  })
  if (pendingAnalyzer)
    throw new ServiceError(
      'Analysis answers are frozen while a requested successor Analyzer submission is pending.',
      'CONFLICT',
    )
  const candidate = await tx.qualityJourneyAnalysisRevision.findFirst({
    where: { id: answer.analysisRevisionId, journeyId: journey.id },
  })
  const hasSuccessor = candidate
    ? (await tx.qualityJourneyAnalysisRevision.count({ where: { predecessorRevisionId: candidate.id } })) > 0
    : true
  if (hasSuccessor) throw new ServiceError('Analysis answer is not for the current submitted successor.', 'CONFLICT')
}

async function assertAnswerTargetsCurrentAnalysis(
  answer: AnalysisAnswer,
  journey: Awaited<ReturnType<typeof journeyOrThrow>>,
  tx: Prisma.TransactionClient,
) {
  if (journey.stage !== 'ANALYSIS' && journey.stage !== 'ANALYSIS_REVIEW')
    throw new ServiceError('Analysis questions may only be answered before or during review.', 'CONFLICT')
  if (['CANCELLED', 'CLOSED'].includes(journey.status))
    throw new ServiceError('Inactive Analysis cannot accept new answers.', 'CONFLICT')
  if (journey.hostingMode === 'APP_SERVER_LOCAL_V1') await assertAnswerBindsCurrentAcceptedLeaf(answer, journey, tx)
  const activeIds = JSON.parse(journey.activeRevisionIdsJson) as Record<string, string>
  if (journey.stage === 'ANALYSIS_REVIEW' && activeIds.analysis !== answer.analysisRevisionId)
    throw new ServiceError('Analysis answer is not for the current exact review revision.', 'CONFLICT')
  if (journey.stage !== 'ANALYSIS') return
  await assertAnswerTargetsUnreplacedCandidate(answer, journey, tx)
}

async function answerQuestionOrThrow(answer: AnalysisAnswer, journeyId: string, tx: Prisma.TransactionClient) {
  const question = await tx.qualityJourneyAnalysisQuestion.findFirst({
    where: { journeyId, analysisRevisionId: answer.analysisRevisionId, questionId: answer.questionId },
  })
  if (!question) throw new ServiceError('Analysis question not found for the exact revision.', 'NOT_FOUND')
  const decision = await tx.qualityJourneyAnalysisDecision.findUnique({
    where: { analysisRevisionId: answer.analysisRevisionId },
  })
  if (decision) throw new ServiceError('Approved analysis cannot be changed; submit a successor revision.', 'CONFLICT')
  const answers = await tx.qualityJourneyAnalysisAnswer.findMany({
    where: { questionRecordId: question.id },
    select: { id: true, answerId: true, correctionOfAnswerId: true },
  })
  if (!answer.correctionOfAnswerId) {
    if (answers.length > 0)
      throw new ServiceError(
        'An analysis question already has an answer head; submit a correction instead.',
        'CONFLICT',
      )
    return { question, corrected: null }
  }
  const correctedIds = new Set(
    answers.flatMap(existing => (existing.correctionOfAnswerId ? [existing.correctionOfAnswerId] : [])),
  )
  const heads = answers.filter(existing => !correctedIds.has(existing.id))
  if (heads.length !== 1 || heads[0]!.answerId !== answer.correctionOfAnswerId)
    throw new ServiceError('Answer correction must extend the current answer head for the exact question.', 'CONFLICT')
  return { question, corrected: heads[0] }
}

async function persistAnalysisAnswer(
  input: {
    request: AnalysisAnswerRequest
    requestHash: string
    journey: Awaited<ReturnType<typeof journeyOrThrow>>
    question: { id: string; questionId: string }
    correctedId?: string
  },
  tx: Prisma.TransactionClient,
) {
  const answer = input.request.answer
  const contentHash = hashAnalysisAnswer(answer)
  const artifact = await createImmutableArtifact(
    {
      journeyId: input.journey.id,
      targetProjectId: input.journey.targetProjectId,
      cycleId: input.journey.activeCycleId,
      identityKey: answerArtifactIdentity(answer.answerId),
      kind: 'ANALYSIS_ANSWER',
      artifactId: answer.answerId,
      contentHash,
      payload: answer,
    },
    tx,
  )
  return tx.qualityJourneyAnalysisAnswer.create({
    data: {
      id: `qjaa_${createHash('sha256').update(`${input.journey.id}:${answer.answerId}`).digest('hex').slice(0, 24)}`,
      journeyId: input.journey.id,
      questionRecordId: input.question.id,
      artifactRecordId: artifact.id,
      answerId: answer.answerId,
      contentHash,
      actor: answer.actor,
      correctionOfAnswerId: input.correctedId,
      idempotencyKey: input.request.idempotencyKey,
      requestHash: input.requestHash,
    },
  })
}

async function answerQualityJourneyAnalysisQuestionInTransaction(
  request: AnalysisAnswerRequest,
  requestHash: string,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  const replay = await replayedAnalysisAnswer(request, requestHash, tx)
  if (replay) return replay
  const answer = request.answer
  const journey = await journeyOrThrow(answer.journeyId, answer.targetProjectId, tx)
  await assertAnswerTargetsCurrentAnalysis(answer, journey, tx)
  const { question, corrected } = await answerQuestionOrThrow(answer, journey.id, tx)
  await beforeWrite(tx, answer)
  const persisted = await persistAnalysisAnswer(
    { request, requestHash, journey, question, correctedId: corrected?.id },
    tx,
  )
  const unresolvedQuestionIds = (JSON.parse(journey.unresolvedQuestionIdsJson) as string[]).filter(
    id => id !== question.questionId,
  )
  await setAnalysisReviewProjection(
    journey,
    { unresolvedQuestionIds, reviewHash: await currentAnalysisReviewHash(answer.analysisRevisionId, tx) },
    'ANALYSIS_ANSWERED',
    { analysisRevisionId: answer.analysisRevisionId, questionId: question.questionId, answerId: persisted.answerId },
    tx,
  )
  await ensureQualityJourneyAnalysisFollowupWithBusinessJoinInTransaction(
    { journeyId: journey.id, targetProjectId: journey.targetProjectId },
    tx,
    beforeWrite,
  )
  return { replayed: false, answer: persisted }
}

/** Answers are immutable payloads. A correction appends a new answer and is
 * prohibited after exact approval; a changed charter still needs a successor. */
export async function answerQualityJourneyAnalysisQuestion(
  input: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  return client.$transaction(tx => recordQualityJourneyAnalysisAnswerInTransaction(input, tx, coordinatorSession))
}

export async function recordQualityJourneyAnalysisAnswerInTransaction(
  input: unknown,
  tx: Prisma.TransactionClient,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const request = analysisAnswerRequestSchema.parse(input)
  const requestHash = hash(request)
  await assertCoordinatorMutationSession(coordinatorSession, request.answer, tx)
  return withJourneyBusinessWriteJoinInTransaction(tx, request.answer, coordinatorSession, beforeWrite =>
    answerQualityJourneyAnalysisQuestionInTransaction(request, requestHash, tx, beforeWrite),
  )
}

function assertExactCommandArtifact(
  command: ReturnType<typeof journeyCommandSchema.parse>,
  revision: { artifactId: string; artifactRevisionId: string; contentHash: string },
) {
  const expected = {
    kind: 'ANALYSIS_CHARTER_REVISION',
    artifactId: revision.artifactId,
    revisionId: revision.artifactRevisionId,
    contentHash: revision.contentHash,
  }
  if (command.inputArtifactRefs.length !== 1 || json(command.inputArtifactRefs[0]) !== json(expected))
    throw new ServiceError('Analysis command must bind exactly the reviewed Analysis Charter revision.', 'CONFLICT')
}

type JourneyCommand = ReturnType<typeof journeyCommandSchema.parse>
type PublishAnalysisCommand = Extract<JourneyCommand, { command: 'PUBLISH_ANALYSIS' }>
type DecideAnalysisCommand = Extract<JourneyCommand, { command: 'DECIDE_ANALYSIS' }>

async function replayedAnalysisPublication(
  command: PublishAnalysisCommand,
  journeyId: string,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const existingCommand = await tx.qualityJourneyCommand.findUnique({
    where: { journeyId_idempotencyKey: { journeyId, idempotencyKey: command.idempotencyKey } },
  })
  if (!existingCommand) return null
  const replay = await submitDurableQualityJourneyCommandWithBusinessJoinInTransaction(
    command,
    tx,
    beforeWrite,
    true,
    true,
    coordinatorSession,
  )
  if (replay.outcome !== 'COMMITTED' || !replay.replayed) return replay
  const publication = await tx.qualityJourneyAnalysisPublication.findUnique({ where: { commandId: command.commandId } })
  if (!publication) return null
  return { ...replay, publication }
}

async function publicationRevisionOrThrow(
  command: PublishAnalysisCommand,
  journeyId: string,
  tx: Prisma.TransactionClient,
) {
  const revision = await tx.qualityJourneyAnalysisRevision.findFirst({
    where: { journeyId, artifactRevisionId: command.payload.artifactRevisionId },
  })
  if (!revision || revision.contentHash !== command.payload.artifactHash)
    throw new ServiceError('Analysis publication does not bind an exact immutable charter revision.', 'CONFLICT')
  assertExactCommandArtifact(command, revision)
  const journey = await tx.qualityJourney.findUniqueOrThrow({ where: { id: journeyId } })
  if (journey.hostingMode === 'APP_SERVER_LOCAL_V1') {
    const leaves = await tx.qualityJourneyAnalysisRevision.findMany({
      where: { journeyId, cycleId: journey.activeCycleId, successors: { none: {} } },
    })
    const work = await tx.qualityJourneyWorkItem.findUnique({ where: { id: revision.submittedWorkItemId } })
    const submittedAttempt = await tx.qualityJourneyWorkAttempt.findUnique({
      where: { id: revision.submittedAttemptId },
    })
    assertPublishableAnalysisLeaf(journey.activeCycleId, revision, leaves)
    assertPublishableAnalysisWork(journey.activeCycleId, revision, work)
    assertPublishableAnalysisAttempt(work, submittedAttempt)
  }
  const unanswered = await tx.qualityJourneyAnalysisQuestion.count({
    where: { analysisRevisionId: revision.id, required: true, answers: { none: {} } },
  })
  if (unanswered > 0) throw new ServiceError('Required analysis questions remain unresolved.', 'CONFLICT')
  return revision
}

async function ensureAnalysisPublication(
  input: {
    command: PublishAnalysisCommand
    journey: Awaited<ReturnType<typeof journeyOrThrow>>
    revision: { id: string; contentHash: string }
    reviewHash: string
  },
  tx: Prisma.TransactionClient,
) {
  const existing = await tx.qualityJourneyAnalysisPublication.findUnique({
    where: { commandId: input.command.commandId },
  })
  if (!existing)
    return tx.qualityJourneyAnalysisPublication.create({
      data: {
        id: `qjap_${input.command.commandId}`,
        journeyId: input.journey.id,
        analysisRevisionId: input.revision.id,
        commandId: input.command.commandId,
        artifactHash: input.revision.contentHash,
        reviewHash: input.reviewHash,
      },
    })
  if (
    existing.journeyId !== input.journey.id ||
    existing.analysisRevisionId !== input.revision.id ||
    existing.artifactHash !== input.revision.contentHash ||
    existing.reviewHash !== input.reviewHash
  )
    throw new ServiceError('Analysis publication replay conflicts with immutable publication identity.', 'CONFLICT')
  return existing
}

async function publishQualityJourneyAnalysisInTransaction(
  command: PublishAnalysisCommand,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const journey = await journeyOrThrow(command.journeyId, command.targetProjectId, tx)
  const replay = await replayedAnalysisPublication(command, journey.id, tx, beforeWrite, coordinatorSession)
  if (replay) return replay
  const revision = await publicationRevisionOrThrow(command, journey.id, tx)
  const reviewHash = await currentAnalysisReviewHash(revision.id, tx)
  if (journey.analysisReviewHash !== reviewHash)
    throw new ServiceError('Analysis review identity is stale; refresh the current charter and Q&A.', 'CONFLICT')
  const result = await submitDurableQualityJourneyCommandWithBusinessJoinInTransaction(
    command,
    tx,
    beforeWrite,
    true,
    true,
    coordinatorSession,
  )
  if (result.outcome !== 'COMMITTED') return result
  await beforeWrite(tx, command)
  const publication = await ensureAnalysisPublication({ command, journey, revision, reviewHash }, tx)
  return { ...result, publication }
}

export async function publishQualityJourneyAnalysis(
  value: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const command = journeyCommandSchema.parse(value)
  if (command.command !== 'PUBLISH_ANALYSIS' || command.actor !== 'RUNNER')
    throw new ServiceError('Only the Runner may publish an Analysis Charter.', 'UNAUTHORIZED')
  return client.$transaction(async tx => {
    await assertCoordinatorMutationSession(coordinatorSession, command, tx)
    return withJourneyBusinessWriteJoinInTransaction(tx, command, coordinatorSession, beforeWrite =>
      publishQualityJourneyAnalysisInTransaction(command, tx, beforeWrite, coordinatorSession),
    )
  })
}

async function decidableAnalysisRevisionOrThrow(
  command: DecideAnalysisCommand,
  journey: Awaited<ReturnType<typeof journeyOrThrow>>,
  tx: Prisma.TransactionClient,
) {
  const revision = await tx.qualityJourneyAnalysisRevision.findFirst({
    where: { journeyId: journey.id, artifactRevisionId: command.payload.revisionId },
  })
  if (!revision || revision.contentHash !== command.payload.contentHash)
    throw new ServiceError('Analysis decision does not bind an exact immutable charter revision.', 'CONFLICT')
  assertExactCommandArtifact(command, revision)
  const activeIds = JSON.parse(journey.activeRevisionIdsJson) as Record<string, string>
  if (activeIds.analysis !== revision.artifactRevisionId)
    throw new ServiceError('Analysis decision does not bind the active analysis revision.', 'CONFLICT')
  const reviewHash = await currentAnalysisReviewHash(revision.id, tx)
  if (journey.analysisReviewHash !== reviewHash)
    throw new ServiceError('Analysis decision review identity is stale; refresh the current Q&A.', 'CONFLICT')
  const publication = await tx.qualityJourneyAnalysisPublication.findUnique({
    where: { analysisRevisionId: revision.id },
  })
  if (!publication) throw new ServiceError('Analysis revision has not been published for review.', 'CONFLICT')
  if (publication.reviewHash !== reviewHash)
    throw new ServiceError('Analysis publication review identity is stale; submit a successor revision.', 'CONFLICT')
  const unanswered = await tx.qualityJourneyAnalysisQuestion.count({
    where: { analysisRevisionId: revision.id, required: true, answers: { none: {} } },
  })
  if (unanswered > 0) throw new ServiceError('Required analysis questions remain unresolved.', 'CONFLICT')
  return { revision, reviewHash }
}

function analysisApprovalPayload(
  command: DecideAnalysisCommand,
  journey: Awaited<ReturnType<typeof journeyOrThrow>>,
  revision: { id: string; contentHash: string },
  reviewHash: string,
  discoveryTarget?: DiscoveryTargetBinding,
) {
  return {
    schemaVersion: qualityJourneyContractVersion,
    approvalId: `analysis-approval:${revision.id}`,
    journeyId: journey.id,
    targetProjectId: journey.targetProjectId,
    analysisRevisionId: revision.id,
    contentHash: revision.contentHash,
    reviewHash,
    decision: 'APPROVED' as const,
    actor: 'USER' as const,
    commandId: command.commandId,
    ...(discoveryTarget ? { discoveryTarget } : {}),
  }
}

// Server-owned provenance only. It neither authorizes a decision nor changes a
// canonical artifact or command digest. Replays keep the original mode.
type ApprovalMode = 'DIRECT' | 'DELEGATED' | 'UNKNOWN'

async function ensureAnalysisDecision(
  input: {
    command: DecideAnalysisCommand
    approvalMode: ApprovalMode
    journey: Awaited<ReturnType<typeof journeyOrThrow>>
    revision: { id: string; contentHash: string }
    reviewHash: string
    discoveryTarget?: DiscoveryTargetBinding
  },
  tx: Prisma.TransactionClient,
) {
  const approval = analysisApprovalPayload(
    input.command,
    input.journey,
    input.revision,
    input.reviewHash,
    input.discoveryTarget,
  )
  const artifact = await createImmutableArtifact(
    {
      journeyId: input.journey.id,
      targetProjectId: input.journey.targetProjectId,
      cycleId: input.journey.activeCycleId,
      identityKey: `JOURNEY_APPROVAL:${approval.approvalId}:unrevisioned`,
      kind: 'JOURNEY_APPROVAL',
      artifactId: approval.approvalId,
      contentHash: hash(approval),
      payload: approval,
    },
    tx,
  )
  const existing = await tx.qualityJourneyAnalysisDecision.findUnique({ where: { commandId: input.command.commandId } })
  if (!existing)
    return tx.qualityJourneyAnalysisDecision.create({
      data: {
        id: `qjad_${input.command.commandId}`,
        journeyId: input.journey.id,
        analysisRevisionId: input.revision.id,
        artifactRecordId: artifact.id,
        commandId: input.command.commandId,
        contentHash: input.revision.contentHash,
        reviewHash: input.reviewHash,
        decision: 'APPROVED',
        actor: 'USER',
        approvalMode: input.approvalMode,
      },
    })
  if (
    existing.journeyId !== input.journey.id ||
    existing.analysisRevisionId !== input.revision.id ||
    existing.artifactRecordId !== artifact.id ||
    existing.contentHash !== input.revision.contentHash ||
    existing.reviewHash !== input.reviewHash ||
    existing.decision !== 'APPROVED' ||
    existing.actor !== 'USER'
  )
    throw new ServiceError('Analysis decision replay conflicts with immutable approval identity.', 'CONFLICT')
  return existing
}

async function decideQualityJourneyAnalysisInTransaction(
  command: DecideAnalysisCommand,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  approvalMode: ApprovalMode,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const journey = await journeyOrThrow(command.journeyId, command.targetProjectId, tx)
  const { revision, reviewHash } = await decidableAnalysisRevisionOrThrow(command, journey, tx)
  const priorCommand = await tx.qualityJourneyCommand.findUnique({
    where: { journeyId_idempotencyKey: { journeyId: journey.id, idempotencyKey: command.idempotencyKey } },
  })
  const priorDecision = priorCommand
    ? await tx.qualityJourneyAnalysisDecision.findUnique({ where: { commandId: command.commandId } })
    : null
  const priorArtifact = priorDecision
    ? await tx.qualityJourneyArtifact.findUnique({ where: { id: priorDecision.artifactRecordId } })
    : null
  const priorDiscovery = journey.activeDiscoveryRevisionId
    ? await tx.qualityJourneyDiscoveryRevision.findUnique({ where: { id: journey.activeDiscoveryRevisionId } })
    : null
  const pages = await assertCriteriaCanBeChecked(tx, command, command.payload.discoveryTargetUrl)
  // The generic command joins before its first write. An absent sidecar is a
  // protected repair even when the command itself is an exact durable replay.
  const result = await submitDurableQualityJourneyCommandWithBusinessJoinInTransaction(
    command,
    tx,
    beforeWrite,
    true,
    true,
    coordinatorSession,
  )
  if (result.outcome === 'COMMITTED') {
    if (!priorDecision || !priorArtifact || !priorDiscovery) await beforeWrite(tx, command)
    const discoveryTarget = priorArtifact
      ? readAnalysisDiscoveryTarget(priorArtifact.artifactJson)
      : await prepareManagedAnalysisDiscoveryTarget(journey, command.payload.discoveryTargetUrl, tx, pages)
    await ensureAnalysisDecision({ command, approvalMode, journey, revision, reviewHash, discoveryTarget }, tx)
    await ensureQualityJourneyDiscoveryForApprovedAnalysis(
      { journeyId: journey.id, targetProjectId: journey.targetProjectId },
      tx,
      beforeWrite,
    )
  }
  return result
}

export async function decideQualityJourneyAnalysis(
  value: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  return client.$transaction(tx =>
    submitQualityJourneyAnalysisDecisionInTransaction(value, tx, coordinatorSession, 'DIRECT'),
  )
}

export async function submitQualityJourneyAnalysisDecisionInTransaction(
  value: unknown,
  tx: Prisma.TransactionClient,
  coordinatorSession?: CoordinatorSessionCredentials,
  review: ApprovalMode = 'UNKNOWN',
) {
  const approvalMode = coordinatorSession === trustedHumanCoordinatorSession ? review : 'UNKNOWN'
  const command = journeyCommandSchema.parse(value)
  if (command.command !== 'DECIDE_ANALYSIS' || command.actor !== 'USER')
    throw new ServiceError('Only a user may approve an Analysis Charter.', 'UNAUTHORIZED')
  await assertCoordinatorMutationSession(coordinatorSession, command, tx)
  return withJourneyBusinessWriteJoinInTransaction(tx, command, coordinatorSession, beforeWrite =>
    decideQualityJourneyAnalysisInTransaction(command, tx, beforeWrite, approvalMode, coordinatorSession),
  )
}

const qualityJourneyAnalysisRevisionRequestSchema = z
  .object({ command: journeyCommandSchema, expectedReviewHash: z.string().regex(/^sha256:[a-f0-9]{64}$/) })
  .strict()

/** A user-requested revision is a new immutable Analyzer round. Public callers
 * cannot turn the generic command endpoint into an alternate approval path. */
export async function requestQualityJourneyAnalysisRevision(
  value: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  return client.$transaction(tx => requestQualityJourneyAnalysisRevisionInTransaction(value, tx, coordinatorSession))
}

export async function requestQualityJourneyAnalysisRevisionInTransaction(
  value: unknown,
  tx: Prisma.TransactionClient,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const request = qualityJourneyAnalysisRevisionRequestSchema.parse(value)
  const command = request.command
  if (command.command !== 'REQUEST_ANALYSIS_REVISION' || command.actor !== 'USER')
    throw new ServiceError('Only a user may request an Analysis Charter revision.', 'UNAUTHORIZED')
  await assertCoordinatorMutationSession(coordinatorSession, command, tx)
  return withJourneyBusinessWriteJoinInTransaction(tx, command, coordinatorSession, async beforeWrite => {
    const journey = await journeyOrThrow(command.journeyId, command.targetProjectId, tx)
    const revision = await tx.qualityJourneyAnalysisRevision.findFirst({
      where: { journeyId: journey.id, artifactRevisionId: command.payload.reviewedRevisionId },
    })
    if (!revision || revision.contentHash !== command.payload.reviewedHash)
      throw new ServiceError('Analysis revision request does not bind an exact immutable charter revision.', 'CONFLICT')
    assertExactCommandArtifact(command, revision)
    const activeIds = JSON.parse(journey.activeRevisionIdsJson) as Record<string, string>
    if (activeIds.analysis !== revision.artifactRevisionId)
      throw new ServiceError('Analysis revision request does not bind the active analysis revision.', 'CONFLICT')
    const publication = await tx.qualityJourneyAnalysisPublication.findUnique({
      where: { analysisRevisionId: revision.id },
    })
    if (!publication || publication.artifactHash !== revision.contentHash)
      throw new ServiceError('Analysis revision request requires an exact published analysis revision.', 'CONFLICT')
    const reviewHash = await currentAnalysisReviewHash(revision.id, tx)
    if (request.expectedReviewHash !== reviewHash)
      throw new ServiceError(
        'Analysis revision request review identity is stale; refresh the current charter and Q&A.',
        'CONFLICT',
      )
    return submitDurableQualityJourneyCommandWithBusinessJoinInTransaction(
      command,
      tx,
      beforeWrite,
      true,
      true,
      coordinatorSession,
    )
  })
}
