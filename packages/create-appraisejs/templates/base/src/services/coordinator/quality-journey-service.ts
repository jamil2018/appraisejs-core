import { grantAnalysisBrowser } from './analysis-browser-grant'
import type { AnalysisBrowserGrant } from '@/lib/quality-journey/analysis-browser'
import { appManagedAnalysisCorrectionIssuanceSchema } from './app-managed-analysis-correction-contract'
import { canRetryInterruptedDesign } from './app-managed-design-interruption'
import { rejectedCoverageCheck, isDesignerPreSubmissionRejection } from './managed-scenario-coverage'
import { readAssignedLeaseExpiry } from './ended-request-lease'
import { recordSubmissionPayloadIdentity } from './quality-journey-submission-payload-observation'
import { contendSharedResourceDomainsForJourneyCreation } from './quality-journey-shared-resource-guard-service'
import {
  assertJourneyBusinessGroupSupportsNoInvalidationInTransaction,
  readJourneyBusinessEnrollmentKindInTransaction,
  withJourneyBusinessWriteJoinInTransaction,
  type BeforeJourneyBusinessWrite,
  type AttemptTerminalInput,
  type QueueAttemptTerminal,
} from './quality-journey-business-write-join'
import { analysisMaxAttempts, readAnalysisFollowupAttemptBudget } from './quality-journey-analysis-followup-budget'
import {
  compileAnalysisFollowupDescriptor,
  assertAnalysisFollowupAttemptBudget,
  analysisFollowupExpectedWorkSchema,
  selectAnalysisFollowupIssuance,
  type AnalysisFollowupDescriptorV1,
  type AnalysisFollowupExpectedWork,
  type AnalysisFollowupIssuanceV1,
} from './quality-journey-analysis-followup'
import { readJourneyAutonomy, type JourneyAutonomy } from '@/lib/quality-journey/autonomy'
import {
  parseManagedWorkerPreferences,
  type ManagedWorkerPreferences,
} from '@/lib/quality-journey/managed-worker-preferences'
import {
  enqueueQualityJourneyWakeInTransaction,
  trustedQualityJourneyWakeProducer,
} from './quality-journey-wake-service'
import {
  hasUnreconciledProviderEffects,
  invalidateUnsentProviderIntents,
  assertProviderReplacementSafe,
  assertHistoricalHubQuiescent,
  assertManagedJourneyProviderQuiescent,
  assertNoManagedWorkerReservation,
} from './quality-journey-provider-recovery'
import type { AppManagedWorkerReservation } from './app-managed-worker-pool'
import { assertQualityJourneyMutable, assertQualityJourneyRecoverable } from './quality-journey-terminal'
import {
  assertCurrentCoordinatorSession,
  trustedHumanCoordinatorSession,
  assertCoordinatorMutationSession,
  assertCoordinatorRecoverySession,
  assertCoordinatorAttemptSession,
  bindCoordinatorAttemptSession,
  type CoordinatorSessionBinding,
  type CoordinatorSessionCredentials,
} from './quality-journey-coordinator-session'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { isE2Id } from '@/lib/quality-journey/provider-grant-contract'
import type {
  Prisma,
  PrismaClient,
  QualityJourney,
  QualityJourneyCommand,
  QualityJourneyDiscoveryRevision,
  QualityJourneyWorkAttempt,
  QualityJourneyWorkItem,
  QualityJourneyWorkAuthorization,
  QualityJourneyManagedWorkerProvider,
} from '@prisma/client'
import prisma from '@/config/db-config'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import {
  AgentFactoryDispatchNotStartedError,
  createQualityJourneyKernelState,
  createReplacementAssignment,
  createWorkerSpawnRequest,
  dispatchWorkerSpawnRequest,
  hashQualityJourneyState,
  journeyCommandResultSchema,
  journeyCommandSchema,
  journeyArtifactLinkSchema,
  qualityJourneyContractDigest,
  qualityJourneyRoleDefinitions,
  qualityJourneyRoleRegistryVersion,
  qualityJourneyWorkItemId,
  runnableQualityJourneyRoles,
  reconstructQualityJourneyRunner,
  resolveQualityJourneyCapabilityProfile,
  resolveQualityJourneyRoleDefinition,
  resolveAgentFactoryProviderAdapter,
  parseQualityJourneyRequirement,
  submitQualityJourneyCommand,
  validateWorkerResult,
  validateWorkerSpawnReceipt,
  workerResultEnvelopeSchema,
  type AssignmentManifest,
  type AdvisoryReuseInputReference,
  type QualityJourneyKernelState,
  type QualityJourneyRequirement,
  type QualityJourneyRole,
  type QualityJourneyStage,
} from '@/lib/quality-journey'
import { ServiceError } from '@/services/shared/errors'
import { getInternalTriagerReadiness } from './quality-journey-triage-readiness'
import { getInternalScenarioAutomationReadiness } from './quality-journey-scenario-automation-readiness'
import {
  getInternalDiscoveryReadiness,
  getQualityJourneyDiscoveryBootstrap,
} from './quality-journey-discovery-bootstrap'

type Db = PrismaClient | Prisma.TransactionClient
const json = (value: unknown) => canonicalContractJson(value)
const hash = (value: unknown) => `sha256:${createHash('sha256').update(json(value)).digest('hex')}`
const tokenHash = (value: string) => createHash('sha256').update(value).digest('hex')
export const externalAssignmentSecretHash = (value: string) =>
  createHash('sha256').update(`appraise.external-analyzer-assignment-secret/v1\0${value}`).digest('hex')
const tokenHashMatches = (expected: string, actual: string) => {
  const expectedBytes = Buffer.from(expected, 'hex')
  const actualBytes = Buffer.from(actual, 'hex')
  return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes)
}
const parseArray = (value: string): string[] => JSON.parse(value) as string[]
const parseRecord = (value: string): Record<string, string> => JSON.parse(value) as Record<string, string>

export const externalAnalyzerAdmissionProtocol = 'EXTERNAL_V1' as const
export type ExternalAnalyzerProjectPrincipal = {
  principalId: string
  assurance: 'PROJECT_CREDENTIAL_ONLY'
}

/**
 * The specialized external ingresses use this only to authenticate an
 * assignment before they disclose an already-durable outcome.  Their normal
 * canonical validators still re-read current authority immediately before an
 * effect.  Keeping this a binding (rather than a generic result payload)
 * prevents an external path from becoming a state-mutation dispatcher.
 */
export type ExternalQualityJourneySubmissionBinding = CoordinatorSessionBinding & {
  journeyId: string
  targetProjectId: string
  role: QualityJourneyRole
  workItemId: string
  attemptId: string
  assignmentId: string
  assignmentGeneration: number
  leaseId: string
  assignmentSecret: string
  principal: ExternalAnalyzerProjectPrincipal
}

async function authenticateExternalQualityJourneySubmission(
  input: ExternalQualityJourneySubmissionBinding,
  client: Db,
) {
  if (input.principal.assurance !== 'PROJECT_CREDENTIAL_ONLY')
    throw new ServiceError('External work principal assurance is invalid.', 'UNAUTHORIZED')
  assertExternalAssignmentSecretShape(input.assignmentSecret)
  const item = await client.qualityJourneyWorkItem.findFirst({
    where: { id: input.workItemId, journeyId: input.journeyId, targetProjectId: input.targetProjectId },
  })
  const attempt = await client.qualityJourneyWorkAttempt.findUnique({ where: { id: input.attemptId } })
  if (!item || !attempt || attempt.workItemId !== item.id || attempt.leaseId !== input.leaseId)
    throw new ServiceError('External work submission does not bind its assignment.', 'UNAUTHORIZED')
  if (
    item.role !== input.role ||
    attempt.executionMode !== externalAnalyzerAdmissionProtocol ||
    attempt.assignmentId !== input.assignmentId ||
    attempt.assignmentGeneration !== input.assignmentGeneration
  )
    throw new ServiceError('External work submission assignment generation is stale.', 'CONFLICT')
  assertExternalAnalyzerAttemptPrincipal(attempt, input.principal, input.assignmentSecret)
  return { item, attempt }
}

export type ExternalQualityJourneyAcceptanceInput = ExternalQualityJourneySubmissionBinding & {
  operation: string
  idempotencyKey: string
  payload: unknown
}

function assertExternalCoordinatorPrincipal(input: {
  coordinatorPrincipalId?: string
  principal: ExternalAnalyzerProjectPrincipal
}) {
  if (input.coordinatorPrincipalId && input.coordinatorPrincipalId !== input.principal.principalId)
    throw new ServiceError('External principal does not match coordinator ownership.', 'UNAUTHORIZED')
}

function assertExternalAuthorizationPrincipal(
  authorization: QualityJourneyWorkAuthorization | null,
  principal: ExternalAnalyzerProjectPrincipal,
  message: string,
): asserts authorization is QualityJourneyWorkAuthorization {
  if (
    !authorization ||
    authorization.externalAdmissionProtocol !== externalAnalyzerAdmissionProtocol ||
    authorization.externalPrincipalId !== principal.principalId ||
    authorization.externalPrincipalAssurance !== principal.assurance
  )
    throw new ServiceError(message, 'UNAUTHORIZED')
}

async function readAttemptAuthorization(
  attempt: Pick<QualityJourneyWorkAttempt, 'authorizationId'>,
  tx: Prisma.TransactionClient,
) {
  return attempt.authorizationId
    ? tx.qualityJourneyWorkAuthorization.findUnique({ where: { id: attempt.authorizationId } })
    : null
}

async function assertExternalSubmissionAuthority(
  input: ExternalQualityJourneySubmissionBinding,
  tx: Prisma.TransactionClient,
) {
  const { item, attempt } = await authenticateExternalQualityJourneySubmission(input, tx)
  assertExternalCoordinatorPrincipal(input)
  assertQualityJourneyMutable(await readJourney(input.journeyId, input.targetProjectId, tx))
  const authorization = await readAttemptAuthorization(attempt, tx)
  if (!authorization || authorization.revokedAt || authorization.cancelledAt)
    throw new ServiceError('External work submission authority is not current.', 'UNAUTHORIZED')
  assertExternalAuthorizationPrincipal(
    authorization,
    input.principal,
    'External work submission authority is not current.',
  )
  if (item.status !== 'IN_PROGRESS' || attempt.status !== 'IN_PROGRESS')
    throw new ServiceError('External work submission attempt is stale.', 'CONFLICT')
  if (attempt.leaseExpiresAt <= new Date())
    throw new ServiceError('External work submission lease has expired.', 'CONFLICT')
  return { item, attempt }
}

/** Read the active assignment without advancing the coordinator's ownership version. */
export async function readCurrentExternalWorkAuthority(
  input: ExternalQualityJourneySubmissionBinding,
  tx: Prisma.TransactionClient,
) {
  await assertCoordinatorAttemptSession(input, tx)
  return assertExternalSubmissionAuthority(input, tx)
}

/**
 * Executes only a role-specialized canonical effect in the caller's existing
 * transaction.  It authenticates before durable replay disclosure, rejects a
 * conflicting reuse, then rechecks current authority immediately before the
 * callback commits its artifact and graph transition.  There is deliberately
 * no generic mutation payload or dispatcher here.
 */
export async function acceptExternalQualityJourneySubmissionInTransaction<T>(
  input: ExternalQualityJourneyAcceptanceInput,
  tx: Prisma.TransactionClient,
  effect: (beforeWrite: BeforeJourneyBusinessWrite, queueAttemptTerminal: QueueAttemptTerminal) => Promise<T>,
) {
  return withJourneyBusinessWriteJoinInTransaction(tx, input, input, async (beforeWrite, queueAttemptTerminal) => {
    const payloadHash = hash(input.payload)
    recordSubmissionPayloadIdentity(input, payloadHash)
    const existing = await tx.qualityJourneyExternalSubmissionAcceptance.findUnique({
      where: {
        journeyId_targetProjectId_principalId_operation_attemptId_idempotencyKey: {
          journeyId: input.journeyId,
          targetProjectId: input.targetProjectId,
          principalId: input.principal.principalId,
          operation: input.operation,
          attemptId: input.attemptId,
          idempotencyKey: input.idempotencyKey,
        },
      },
    })
    // Authenticate the exact assignment before returning any durable result,
    // including one whose lease has since expired or been revoked.
    await authenticateExternalQualityJourneySubmission(input, tx)
    if (existing) {
      if (existing.payloadHash !== payloadHash)
        throw new ServiceError('External submission idempotency key was reused with different input.', 'CONFLICT')
      if (existing.outcomeHash !== hash(JSON.parse(existing.outcomeJson)))
        throw new ServiceError('External submission acceptance lineage is invalid.', 'UNAUTHORIZED')
      return { replayed: true as const, outcome: JSON.parse(existing.outcomeJson) as T }
    }
    await assertCoordinatorMutationSession(input, input, tx)
    await assertExternalSubmissionAuthority(input, tx)
    let queuedTerminal: AttemptTerminalInput | undefined
    const queueForAcceptance: QueueAttemptTerminal = async (actualTx, actualScope, terminal) => {
      const snapshot = Object.freeze({ ...terminal })
      await queueAttemptTerminal(actualTx, actualScope, snapshot)
      queuedTerminal = snapshot
    }
    const outcome = await effect(beforeWrite, queueForAcceptance)
    await beforeWrite(
      tx,
      input,
      queuedTerminal
        ? {
            kind: 'EXTERNAL_ACCEPTANCE',
            terminalAttemptId: queuedTerminal.attemptId,
            terminalResultHash: queuedTerminal.resultHash,
          }
        : undefined,
    )
    await tx.qualityJourneyExternalSubmissionAcceptance.create({
      data: {
        id: `qjesa_${randomUUID()}`,
        journeyId: input.journeyId,
        targetProjectId: input.targetProjectId,
        workItemId: input.workItemId,
        attemptId: input.attemptId,
        assignmentId: input.assignmentId,
        assignmentGeneration: input.assignmentGeneration,
        leaseId: input.leaseId,
        role: input.role,
        operation: input.operation,
        principalId: input.principal.principalId,
        principalAssurance: input.principal.assurance,
        idempotencyKey: input.idempotencyKey,
        payloadHash,
        outcomeJson: json(outcome),
        outcomeHash: hash(outcome),
      },
    })
    return { replayed: false as const, outcome }
  })
}

export async function readExternalQualityJourneySubmissionOutcome(
  input: Pick<ExternalQualityJourneyAcceptanceInput, 'operation' | 'idempotencyKey'> &
    ExternalQualityJourneySubmissionBinding & { expectedPayloadHash?: string },
  client: PrismaClient = prisma,
) {
  const result = await client.$transaction(async tx => {
    await authenticateExternalQualityJourneySubmission(input, tx)
    const receipt = await tx.qualityJourneyExternalSubmissionAcceptance.findUnique({
      where: {
        journeyId_targetProjectId_principalId_operation_attemptId_idempotencyKey: {
          journeyId: input.journeyId,
          targetProjectId: input.targetProjectId,
          principalId: input.principal.principalId,
          operation: input.operation,
          attemptId: input.attemptId,
          idempotencyKey: input.idempotencyKey,
        },
      },
    })
    if (!receipt) return null
    if (
      input.expectedPayloadHash !== undefined &&
      (!/^sha256:[a-f0-9]{64}$/.test(input.expectedPayloadHash) || receipt.payloadHash !== input.expectedPayloadHash)
    )
      throw new ServiceError('External submission payload does not match the original canonical call.', 'CONFLICT')
    if (receipt.outcomeHash !== hash(JSON.parse(receipt.outcomeJson)))
      throw new ServiceError('External submission acceptance lineage is invalid.', 'UNAUTHORIZED')
    return { replayed: true, outcome: JSON.parse(receipt.outcomeJson) }
  })
  // A receipt is absent before the first submission. Keep that expected read separate from a failed transaction.
  if (!result) throw new ServiceError('External submission outcome is not available.', 'NOT_FOUND')
  return result
}

/** A managed gateway confirms acceptance after the canonical write closes the active assignment. */
export async function assertManagedWorkerSubmissionOutcome(
  input: ExternalQualityJourneySubmissionBinding & { operation: string; idempotencyKey: string },
  client: PrismaClient,
) {
  await assertCoordinatorAttemptSession(input, client)
  await readExternalQualityJourneySubmissionOutcome(input, client)
}

type FactoryAuthorization = Pick<
  AssignmentManifest,
  | 'schemaVersion'
  | 'journeyId'
  | 'targetProjectId'
  | 'workItemId'
  | 'roleDefinition'
  | 'capabilityProfile'
  | 'inputArtifacts'
  | 'advisoryInputRefs'
  | 'allowedTargetRoutes'
  | 'allowedResourceIds'
  | 'targetEnvironmentBindings'
  | 'writableArtifactKinds'
  | 'scope'
  | 'completionCriteria'
> & { authorizationId: string }

function roleAuthority(role: QualityJourneyRole, version: string = qualityJourneyRoleRegistryVersion) {
  const roleDefinition = resolveQualityJourneyRoleDefinition(version, role)
  if (!roleDefinition) throw new ServiceError('Quality Journey role authority is unavailable.', 'CONFLICT')
  const capabilityProfile = resolveQualityJourneyCapabilityProfile(version, roleDefinition.capabilityProfileId)
  if (!capabilityProfile) throw new ServiceError('Quality Journey capability profile is unavailable.', 'CONFLICT')
  return { roleDefinition, capabilityProfile }
}

function factoryAuthorization(
  authorizationId: string,
  journey: Pick<QualityJourney, 'id' | 'targetProjectId'>,
  item: Pick<
    QualityJourneyWorkItem,
    | 'id'
    | 'role'
    | 'inputArtifactRefsJson'
    | 'allowedOutputsJson'
    | 'completionCriteriaJson'
    | 'authorizationScopeJson'
    | 'advisoryInputRefsJson'
  >,
  registryVersion: string = qualityJourneyRoleRegistryVersion,
): FactoryAuthorization {
  const { roleDefinition, capabilityProfile } = roleAuthority(item.role as QualityJourneyRole, registryVersion)
  const persistedScope = JSON.parse(item.authorizationScopeJson) as Partial<
    Pick<FactoryAuthorization, 'allowedTargetRoutes' | 'allowedResourceIds' | 'targetEnvironmentBindings' | 'scope'>
  >
  return {
    schemaVersion: 'appraise.quality-journey/v1',
    authorizationId,
    journeyId: journey.id,
    targetProjectId: journey.targetProjectId,
    workItemId: item.id,
    roleDefinition: {
      role: roleDefinition.role,
      version: registryVersion,
      digest: qualityJourneyContractDigest(roleDefinition),
    },
    capabilityProfile: {
      profileId: capabilityProfile.profileId,
      version: registryVersion,
      digest: qualityJourneyContractDigest(capabilityProfile),
    },
    inputArtifacts: JSON.parse(item.inputArtifactRefsJson),
    ...(JSON.parse(item.advisoryInputRefsJson).length
      ? { advisoryInputRefs: JSON.parse(item.advisoryInputRefsJson) }
      : {}),
    allowedTargetRoutes: persistedScope.allowedTargetRoutes ?? [],
    allowedResourceIds: persistedScope.allowedResourceIds ?? [],
    ...(persistedScope.targetEnvironmentBindings
      ? { targetEnvironmentBindings: persistedScope.targetEnvironmentBindings }
      : {}),
    writableArtifactKinds: JSON.parse(item.allowedOutputsJson),
    scope: persistedScope.scope ?? {
      permittedTools: [...roleDefinition.permittedTools],
      permittedCommands: [...roleDefinition.permittedCommands],
      filesystemPaths: [],
      networkOrigins: [],
      credentialGrantIds: [],
      targetAccess: item.role === 'SCOUT' ? 'READ_ONLY' : 'NONE',
    },
    completionCriteria: JSON.parse(item.completionCriteriaJson),
  }
}

function validateFactoryAuthorization(
  authorization: {
    id: string
    journeyId: string
    targetProjectId: string
    workItemId: string
    role: QualityJourneyRole
    roleContractDigest: string
    capabilityProfileId: string
    capabilityProfileHash: string
    authorizationJson: string
    authorizationHash: string
  },
  journey: Pick<QualityJourney, 'id' | 'targetProjectId'>,
  item: QualityJourneyWorkItem,
): FactoryAuthorization {
  const persisted = JSON.parse(authorization.authorizationJson) as FactoryAuthorization
  const canonical = factoryAuthorization(authorization.id, journey, item, persisted.roleDefinition.version)
  const bindings = [
    [authorization.authorizationHash, hash(persisted)],
    [json(persisted), json(canonical)],
    [authorization.journeyId, journey.id],
    [authorization.targetProjectId, journey.targetProjectId],
    [authorization.workItemId, item.id],
    [authorization.role, item.role],
    [authorization.roleContractDigest, canonical.roleDefinition.digest],
    [persisted.roleDefinition.digest, canonical.roleDefinition.digest],
    [persisted.roleDefinition.version, canonical.roleDefinition.version],
    [authorization.capabilityProfileId, canonical.capabilityProfile.profileId],
    [authorization.capabilityProfileHash, canonical.capabilityProfile.digest],
    [persisted.capabilityProfile.version, canonical.capabilityProfile.version],
  ]
  if (bindings.some(([actual, expected]) => actual !== expected))
    throw new ServiceError('Quality Journey work authorization is invalid.', 'UNAUTHORIZED')
  return canonical
}

function assignmentFromAuthorization(
  authorization: FactoryAuthorization,
  item: QualityJourneyWorkItem,
  attempt: { id: string; leaseId: string; leaseExpiresAt: Date; heartbeatSeconds: number },
  inputArtifacts = authorization.inputArtifacts,
): AssignmentManifest {
  return {
    schemaVersion: authorization.schemaVersion,
    journeyId: authorization.journeyId,
    targetProjectId: authorization.targetProjectId,
    workItemId: authorization.workItemId,
    roleDefinition: authorization.roleDefinition,
    capabilityProfile: authorization.capabilityProfile,
    inputArtifacts,
    ...(authorization.advisoryInputRefs?.length ? { advisoryInputRefs: authorization.advisoryInputRefs } : {}),
    allowedTargetRoutes: authorization.allowedTargetRoutes,
    allowedResourceIds: authorization.allowedResourceIds,
    ...(authorization.targetEnvironmentBindings
      ? { targetEnvironmentBindings: authorization.targetEnvironmentBindings }
      : {}),
    writableArtifactKinds: authorization.writableArtifactKinds,
    scope: authorization.scope,
    completionCriteria: authorization.completionCriteria,
    assignmentId: `qjma_${attempt.id}`,
    stateHash: item.inputHash,
    inputHash: item.inputHash,
    lease: {
      leaseId: attempt.leaseId,
      expiresAt: attempt.leaseExpiresAt.toISOString(),
      heartbeatSeconds: attempt.heartbeatSeconds,
    },
    idempotencyKey: `assignment_${attempt.id}`,
  }
}

function projection(row: QualityJourney) {
  const activeRevisionIds = parseRecord(row.activeRevisionIdsJson)
  const analysisReviewHash = row.analysisReviewHash ?? undefined
  const unresolvedQuestionIds = parseArray(row.unresolvedQuestionIdsJson)
  const blockerIds = parseArray(row.blockerIdsJson)
  const activeWorkItemIds = parseArray(row.activeWorkItemIdsJson)
  const permittedCommands = createQualityJourneyKernelState({
    journeyId: row.id,
    targetProjectId: row.targetProjectId,
    activeCycleId: row.activeCycleId,
    stage: row.stage as QualityJourneyStage,
    activeRevisionIds,
    analysisReviewHash,
    unresolvedQuestionIds,
    blockerIds,
    activeWorkItemIds,
  }).permittedCommands
  return {
    journeyId: row.id,
    targetProjectId: row.targetProjectId,
    stage: row.stage as QualityJourneyStage,
    status: row.status,
    hostingMode: row.hostingMode,
    managedWorkerProvider: row.managedWorkerProvider,
    managedWorkerModel: row.managedWorkerModel ?? undefined,
    managedWorkerEffort: row.managedWorkerEffort ?? undefined,
    autonomy: readJourneyAutonomy(row.autonomy),
    hostingProvenance: row.hostingProvenance,
    currentCoordinatorSessionId: row.currentCoordinatorSessionId,
    ownershipVersion: row.ownershipVersion,
    activeCycleId: row.activeCycleId,
    activeRevisionIds,
    analysisReviewHash,
    unresolvedQuestionIds,
    blockerIds,
    activeWorkItemIds,
    permittedCommands,
    stateHash: row.stateHash,
    version: row.version,
  }
}

async function readJourney(journeyId: string, targetProjectId: string, db: Db) {
  const row = await db.qualityJourney.findFirst({ where: { id: journeyId, targetProjectId } })
  if (!row) throw new ServiceError('Quality Journey not found.', 'NOT_FOUND')
  return row
}

async function createWorkAuthorization(
  row: Pick<QualityJourney, 'id' | 'targetProjectId'>,
  item: QualityJourneyWorkItem,
  db: Db,
  maxAttempts = 3,
  supersedesAuthorizationId?: string,
) {
  const authorizationId = `qjwa_${createHash('sha256')
    .update(`${row.id}:${item.id}:${supersedesAuthorizationId ?? 'initial'}`)
    .digest('hex')
    .slice(0, 24)}`
  const authorization = factoryAuthorization(authorizationId, row, item)
  await db.qualityJourneyWorkAuthorization.create({
    data: {
      id: authorizationId,
      journeyId: row.id,
      targetProjectId: row.targetProjectId,
      workItemId: item.id,
      ...(supersedesAuthorizationId ? { supersedesAuthorizationId } : {}),
      role: item.role,
      roleContractDigest: item.roleContractDigest,
      capabilityProfileId: authorization.capabilityProfile.profileId,
      capabilityProfileHash: authorization.capabilityProfile.digest,
      authorizationJson: json(authorization),
      authorizationHash: hash(authorization),
      maxAttempts,
    },
  })
}

/** An explicit retry of the exact rejected selection can renew only that exhausted resource assignment. */
export async function renewRejectedResourceAuthorization(
  item: QualityJourneyWorkItem,
  attemptId: string,
  tx: Prisma.TransactionClient,
) {
  const previous = await currentWorkAuthorization(item.id, tx)
  const failed = await tx.qualityJourneyWorkAttempt.findUniqueOrThrow({ where: { id: attemptId } })
  if (
    !previous ||
    previous.revokedAt ||
    previous.cancelledAt ||
    item.role !== 'RESOURCE_EXPLORER' ||
    failed.status !== 'FAILED' ||
    failed.attempt !== item.currentAttempt ||
    failed.authorizationId !== previous.id ||
    !(await isClaimBudgetExhausted(previous, tx))
  )
    throw new ServiceError('Resource retry authority changed.', 'CONFLICT')
  await tx.qualityJourneyWorkAuthorization.update({
    where: { id: previous.id },
    data: {
      revokedAt: new Date(),
      revokedBy: 'RUNNER',
      revocationReason: 'Explicit resource review retry after validation exhaustion.',
    },
  })
  await createWorkAuthorization({ id: item.journeyId, targetProjectId: item.targetProjectId }, item, tx, 3, previous.id)
}

async function currentWorkAuthorization(workItemId: string, db: Db) {
  return db.qualityJourneyWorkAuthorization.findFirst({
    where: { workItemId, successorAuthorization: { is: null } },
  })
}

type FollowupScope = { journeyId: string; targetProjectId: string }

/** Exact immutable current leaf snapshot. No published-pointer or timestamp selection. */
type AnalysisFollowupLeaf = Prisma.QualityJourneyAnalysisRevisionGetPayload<{
  include: {
    artifact: true
    submittedAttempt: true
    decision: true
    questions: { include: { artifact: true; answers: { include: { artifact: true } } } }
  }
}>

async function readCurrentAnalysisFollowupLeaf(journey: QualityJourney, tx: Db) {
  const leaves = await tx.qualityJourneyAnalysisRevision.findMany({
    where: {
      journeyId: journey.id,
      targetProjectId: journey.targetProjectId,
      cycleId: journey.activeCycleId,
      successors: { none: {} },
    },
    include: {
      artifact: true,
      submittedAttempt: true,
      decision: true,
      questions: { include: { artifact: true, answers: { include: { artifact: true } } } },
    },
  })
  if (!leaves.length) return null
  if (leaves.length !== 1) throw new ServiceError('Analysis follow-up has ambiguous accepted leaves.', 'CONFLICT')
  const predecessor = leaves[0]!
  // Approved criteria stay closed unless the person asked to change them, which returns the Journey to Analysis.
  return predecessor.decision && journey.stage !== 'ANALYSIS' ? null : predecessor
}

function assertAnalysisPredecessorWorkScope(
  journey: QualityJourney,
  item: QualityJourneyWorkItem | null,
): asserts item is QualityJourneyWorkItem {
  if (
    !item ||
    item.journeyId !== journey.id ||
    item.targetProjectId !== journey.targetProjectId ||
    item.cycleId !== journey.activeCycleId ||
    item.role !== 'REQUIREMENT_ANALYZER'
  )
    throw new ServiceError('Analysis follow-up predecessor completion lineage is invalid.', 'CONFLICT')
}
function assertAnalysisPredecessorCompletionEvidence(
  prior: AnalysisFollowupLeaf['submittedAttempt'],
  predecessor: AnalysisFollowupLeaf,
) {
  if (
    prior.status !== 'COMPLETED' ||
    !prior.assignmentJson ||
    !prior.assignmentHash ||
    hash(JSON.parse(prior.assignmentJson)) !== prior.assignmentHash ||
    JSON.parse(prior.assignmentJson).inputHash !== predecessor.inputHash
  )
    throw new ServiceError('Analysis follow-up predecessor completion lineage is invalid.', 'CONFLICT')
}
async function readAnalysisPredecessorAuthorization(
  journey: QualityJourney,
  item: QualityJourneyWorkItem,
  prior: AnalysisFollowupLeaf['submittedAttempt'],
  tx: Db,
) {
  if (prior.workItemId !== item.id || !prior.authorizationId)
    throw new ServiceError('Analysis follow-up predecessor completion lineage is invalid.', 'CONFLICT')
  if (item.id !== qualityJourneyWorkItemId(journey.id, journey.activeCycleId, 'REQUIREMENT_ANALYZER'))
    await assertAnalysisCorrectionWorkIdentity(item, tx)
  if (item.status === 'COMPLETED' && item.currentAttempt !== prior.attempt)
    throw new ServiceError(
      'Completed Analysis work has no matching accepted attempt; recovery is required.',
      'CONFLICT',
    )
  const priorAuthorization = await tx.qualityJourneyWorkAuthorization.findUnique({
    where: { id: prior.authorizationId },
  })
  if (!priorAuthorization || priorAuthorization.workItemId !== item.id || priorAuthorization.journeyId !== journey.id)
    throw new ServiceError('Analysis follow-up predecessor authorization is unavailable.', 'CONFLICT')
  return prior.authorizationId
}
async function readAnalysisPredecessorWork(journey: QualityJourney, predecessor: AnalysisFollowupLeaf, tx: Db) {
  const item = await tx.qualityJourneyWorkItem.findUnique({ where: { id: predecessor.submittedWorkItemId } })
  const prior = predecessor.submittedAttempt
  assertAnalysisPredecessorWorkScope(journey, item)
  assertAnalysisPredecessorCompletionEvidence(prior, predecessor)
  const predecessorAuthorizationId = await readAnalysisPredecessorAuthorization(journey, item, prior, tx)
  return { item, prior, predecessorAuthorizationId }
}

async function readAnalysisFollowupRequirement(journey: QualityJourney, predecessor: AnalysisFollowupLeaf, tx: Db) {
  const activeRequirement = parseRecord(journey.activeRevisionIdsJson).journey
  const requirement = activeRequirement
    ? await tx.qualityJourneyRevision.findFirst({ where: { id: activeRequirement, journeyId: journey.id } })
    : null
  const charter = JSON.parse(predecessor.artifact.artifactJson)
  if (
    !requirement ||
    hash(JSON.parse(requirement.contentJson)) !== requirement.contentHash ||
    charter.requirementRevisionId !== requirement.id ||
    charter.cycleId !== journey.activeCycleId
  )
    throw new ServiceError('Analysis follow-up requirement identity is stale.', 'CONFLICT')

  return { requirement, charter }
}

function analysisFollowupArtifactReference(
  journey: QualityJourney,
  artifact: {
    journeyId: string
    targetProjectId: string
    cycleId: string
    kind: string
    artifactId: string
    revisionId: string | null
    contentHash: string
    artifactJson: string
  },
) {
  if (
    artifact.journeyId !== journey.id ||
    artifact.targetProjectId !== journey.targetProjectId ||
    artifact.cycleId !== journey.activeCycleId ||
    hash(JSON.parse(artifact.artifactJson)) !== artifact.contentHash
  )
    throw new ServiceError('Analysis follow-up artifact identity is invalid.', 'CONFLICT')
  return {
    kind: artifact.kind,
    artifactId: artifact.artifactId,
    ...(artifact.revisionId ? { revisionId: artifact.revisionId } : {}),
    contentHash: artifact.contentHash,
  }
}

function readAnalysisCurrentQuestionHeads(
  journey: QualityJourney,
  predecessor: AnalysisFollowupLeaf,
  charter: Record<string, unknown>,
) {
  if (
    predecessor.contentHash !== predecessor.artifact.contentHash ||
    charter.analysisRevisionId !== predecessor.artifactRevisionId
  )
    throw new ServiceError('Analysis follow-up predecessor artifact is invalid.', 'CONFLICT')
  const heads: string[] = []
  const questions = predecessor.questions.map(question => {
    const corrected = new Set(question.answers.flatMap(a => (a.correctionOfAnswerId ? [a.correctionOfAnswerId] : [])))
    const current = question.answers.filter(a => !corrected.has(a.id))
    if (
      (question.answers.length && current.length !== 1) ||
      question.contentHash !== question.artifact.contentHash ||
      question.artifact.artifactId !== question.questionId
    )
      throw new ServiceError('Analysis follow-up answer heads are ambiguous.', 'CONFLICT')
    const answer = current[0]
    if (answer) {
      if (answer.contentHash !== answer.artifact.contentHash || answer.artifact.artifactId !== answer.answerId)
        throw new ServiceError('Analysis follow-up answer hash is invalid.', 'CONFLICT')
      heads.push(answer.answerId)
    }
    return {
      questionId: question.questionId,
      required: question.required,
      question: analysisFollowupArtifactReference(journey, question.artifact),
      answer: answer ? analysisFollowupArtifactReference(journey, answer.artifact) : null,
    }
  })

  return { questions, heads }
}

async function readCommittedAnalysisFeedbackCommand(
  journey: QualityJourney,
  predecessor: AnalysisFollowupLeaf,
  commandId: string,
  reviewedHash: unknown,
  tx: Db,
) {
  const command = await tx.qualityJourneyCommand.findUnique({ where: { id: commandId } })
  if (
    !command ||
    command.journeyId !== journey.id ||
    hash(JSON.parse(command.requestJson)) !== command.requestHash ||
    JSON.parse(command.requestJson).command !== 'REQUEST_ANALYSIS_REVISION' ||
    JSON.parse(command.resultJson).outcome !== 'COMMITTED' ||
    reviewedHash !== predecessor.contentHash
  )
    throw new ServiceError('Analysis follow-up feedback has no exact committed command.', 'CONFLICT')
  return command
}

async function readAnalysisFollowupFeedback(journey: QualityJourney, predecessor: AnalysisFollowupLeaf, tx: Db) {
  const feedbacks = await tx.qualityJourneyArtifact.findMany({
    where: {
      journeyId: journey.id,
      cycleId: journey.activeCycleId,
      kind: 'ANALYSIS_REVISION_FEEDBACK',
      revisionId: predecessor.artifactRevisionId,
    },
  })
  if (feedbacks.length > 1) throw new ServiceError('Analysis follow-up feedback identity is ambiguous.', 'CONFLICT')
  const feedbackArtifact = feedbacks[0]
  let feedback: AnalysisFollowupDescriptorV1['feedback'] = null
  if (feedbackArtifact) {
    const payload = JSON.parse(feedbackArtifact.artifactJson)
    const command = await readCommittedAnalysisFeedbackCommand(
      journey,
      predecessor,
      payload.commandId,
      payload.reviewedHash,
      tx,
    )
    const request = journeyCommandSchema.parse(JSON.parse(command.requestJson))
    if (
      request.command !== 'REQUEST_ANALYSIS_REVISION' ||
      request.actor !== 'USER' ||
      request.payload.reviewedRevisionId !== predecessor.artifactRevisionId ||
      json(revisionFeedbackPayload(request, journey, null)) !== feedbackArtifact.artifactJson
    )
      throw new ServiceError('Analysis follow-up feedback differs from its committed command.', 'CONFLICT')
    feedback = { commandId: command.id, artifact: analysisFollowupArtifactReference(journey, feedbackArtifact) }
  }

  return feedback
}

async function readAnalysisFollowupHumanCause(
  journey: QualityJourney,
  predecessor: AnalysisFollowupLeaf,
  heads: string[],
  feedback: AnalysisFollowupDescriptorV1['feedback'],
  tx: Db,
) {
  const causes = await tx.qualityJourneyEvent.findMany({
    where: { journeyId: journey.id, eventType: { in: ['ANALYSIS_ANSWERED', 'COMMAND_REQUEST_ANALYSIS_REVISION'] } },
    orderBy: { sequence: 'asc' },
  })
  const causal = causes
    .filter(event => {
      const payload = JSON.parse(event.payloadJson)
      return event.eventType === 'ANALYSIS_ANSWERED'
        ? payload.analysisRevisionId === predecessor.id && heads.includes(payload.answerId)
        : Boolean(feedback && event.commandId === feedback.commandId)
    })
    .at(-1)
  return causal ?? null
}

export async function readQualityJourneyAnalysisFollowupInTransaction(scope: FollowupScope, tx: Db) {
  const journey = await readJourney(scope.journeyId, scope.targetProjectId, tx)
  if (journey.hostingMode !== 'APP_SERVER_LOCAL_V1') return null
  const predecessor = await readCurrentAnalysisFollowupLeaf(journey, tx)
  if (!predecessor) return null
  const { item, prior, predecessorAuthorizationId } = await readAnalysisPredecessorWork(journey, predecessor, tx)
  const { requirement, charter } = await readAnalysisFollowupRequirement(journey, predecessor, tx)
  const { questions, heads } = readAnalysisCurrentQuestionHeads(journey, predecessor, charter)
  const feedback = await readAnalysisFollowupFeedback(journey, predecessor, tx)
  const causal = await readAnalysisFollowupHumanCause(journey, predecessor, heads, feedback, tx)
  if (!causal) return null
  const advisoryInputRefs = await advisoryInputRefsForJourneyRole(journey, 'REQUIREMENT_ANALYZER', tx)
  const compiled = compileAnalysisFollowupDescriptor({
    schemaVersion: 'appraise.analysis-followup-descriptor/v1',
    journeyId: journey.id,
    targetProjectId: journey.targetProjectId,
    cycleId: journey.activeCycleId,
    workItemId: item.id,
    predecessor: {
      revisionId: predecessor.id,
      artifact: analysisFollowupArtifactReference(journey, predecessor.artifact),
      attemptId: prior.id,
      authorizationId: predecessorAuthorizationId,
      inputHash: predecessor.inputHash,
    },
    requirement: {
      kind: 'JOURNEY_REVISION',
      artifactId: requirement.id,
      revisionId: requirement.id,
      contentHash: requirement.contentHash,
    },
    questions,
    feedback,
    cause: { eventId: causal.id, sequence: causal.sequence },
    advisoryInputRefs,
    advisoryDigest: hash(advisoryInputRefs),
    roleContractDigest: item.roleContractDigest,
  })
  return { journey, item, predecessor, ...compiled }
}

/** One canonical issuance event per authorization. Duplicates are conflicts, never latest-wins. */
export async function readQualityJourneyAnalysisFollowupIssuanceInTransaction(
  scope: FollowupScope & { workItemId: string; authorizationId: string },
  tx: Db,
) {
  const events = await tx.qualityJourneyEvent.findMany({
    where: {
      journeyId: scope.journeyId,
      targetProjectId: scope.targetProjectId,
      eventType: 'ANALYSIS_FOLLOWUP_ISSUED',
    },
  })
  return selectAnalysisFollowupIssuance(
    events.map(event => JSON.parse(event.payloadJson)),
    scope,
  )
}

/** Transaction-only producer. A hint, descriptor or logical eligibility never authorizes dispatch. */
type AnalysisFollowupSnapshot = NonNullable<Awaited<ReturnType<typeof readQualityJourneyAnalysisFollowupInTransaction>>>

async function observeIssuedAnalysisFollowup(
  scope: FollowupScope,
  snapshot: AnalysisFollowupSnapshot,
  authorization: QualityJourneyWorkAuthorization,
  tx: Db,
) {
  const { item, inputHash, causeHash } = snapshot
  const issued = await readQualityJourneyAnalysisFollowupIssuanceInTransaction(
    { ...scope, workItemId: item.id, authorizationId: authorization.id },
    tx,
  )
  if (issued.inputHash !== inputHash || item.inputHash !== inputHash)
    throw new ServiceError('Pending Analysis follow-up input changed.', 'CONFLICT')
  if (item.status === 'ELIGIBLE') {
    const budget = await readAnalysisFollowupAttemptBudget(item, authorization, tx)
    try {
      assertAnalysisFollowupAttemptBudget(budget)
    } catch (error) {
      if (error instanceof ServiceError) return { status: 'AUTHORITY_BLOCKED' as const, expected: null }
      throw error
    }
  }
  return {
    status: 'ISSUED' as const,
    expected: {
      workItemId: item.id,
      cycleId: item.cycleId,
      version: issued.issuance.issuedWorkItemVersion,
      inputHash,
      authorizationId: authorization.id,
      causeHash,
    },
  }
}

async function issueAnalysisFollowupSnapshot(
  scope: FollowupScope,
  snapshot: AnalysisFollowupSnapshot,
  authorization: QualityJourneyWorkAuthorization,
  tx: Db,
) {
  const { journey, item, descriptor, causeHash, inputHash } = snapshot
  // Lifecycle commands reconstruct the canonical role ID. Retired predecessors cannot remain active beside an explicitly linked correction lineage.
  const activeIds = parseArray(journey.activeWorkItemIdsJson)
  const retired = await tx.qualityJourneyWorkItem.findMany({
    where: {
      id: { in: activeIds },
      journeyId: journey.id,
      cycleId: journey.activeCycleId,
      role: 'REQUIREMENT_ANALYZER',
      status: 'SUPERSEDED',
    },
    select: { id: true },
  })
  const retiredIds = new Set(retired.map(row => row.id))
  const state = createQualityJourneyKernelState({
    journeyId: journey.id,
    targetProjectId: journey.targetProjectId,
    activeCycleId: journey.activeCycleId,
    stage: 'ANALYSIS',
    activeRevisionIds: parseRecord(journey.activeRevisionIdsJson),
    analysisReviewHash: journey.analysisReviewHash ?? undefined,
    unresolvedQuestionIds: [],
    blockerIds: [],
    activeWorkItemIds: [...new Set([...activeIds.filter(id => !retiredIds.has(id)), item.id])].sort(),
  })
  const changed = await tx.qualityJourney.updateMany({
    where: { id: journey.id, version: journey.version, stateHash: journey.stateHash, status: 'ACTIVE' },
    data: {
      stage: 'ANALYSIS',
      activeWorkItemIdsJson: json(state.activeWorkItemIds),
      stateHash: state.stateHash,
      version: { increment: 1 },
    },
  })
  if (changed.count !== 1) throw new ServiceError('Analysis follow-up state changed concurrently.', 'CONFLICT')
  const claimed = await tx.qualityJourneyWorkItem.updateMany({
    where: {
      id: item.id,
      version: item.version,
      status: 'COMPLETED',
      currentAttempt: item.currentAttempt,
      inputHash: item.inputHash,
    },
    data: {
      status: 'ELIGIBLE',
      inputHash,
      inputArtifactRefsJson: json(snapshot.inputArtifacts),
      advisoryInputRefsJson: json(descriptor.advisoryInputRefs),
      version: { increment: 1 },
    },
  })
  if (claimed.count !== 1) throw new ServiceError('Analysis follow-up issuance changed concurrently.', 'CONFLICT')
  const reissued = await tx.qualityJourneyWorkItem.findUniqueOrThrow({ where: { id: item.id } })
  await createWorkAuthorization(journey, reissued, tx, analysisMaxAttempts, authorization.id)
  const successor = await currentWorkAuthorization(item.id, tx)
  if (!successor || successor.id === authorization.id)
    throw new ServiceError('Analysis follow-up authorization was not issued.', 'CONFLICT')
  const issuance: AnalysisFollowupIssuanceV1 = {
    schemaVersion: 'appraise.analysis-followup-issuance/v1',
    descriptor,
    causeHash,
    inputHash,
    workItemId: item.id,
    authorizationId: successor.id,
    issuedWorkItemVersion: reissued.version,
  }
  const sequence = (await tx.qualityJourneyEvent.count({ where: { journeyId: journey.id } })) + 1
  await tx.qualityJourneyEvent.create({
    data: {
      id: `qje_followup_${hash({ journeyId: journey.id, causeHash }).slice(7, 31)}`,
      ...scope,
      sequence,
      eventType: 'ANALYSIS_FOLLOWUP_ISSUED',
      predecessorStateHash: journey.stateHash,
      successorStateHash: state.stateHash,
      payloadJson: json(issuance),
    },
  })
  return {
    status: 'ISSUED' as const,
    expected: {
      workItemId: item.id,
      cycleId: item.cycleId,
      version: reissued.version,
      inputHash,
      authorizationId: successor.id,
      causeHash,
    },
  }
}

async function hasAnalysisFollowupIssuanceSession(journey: AnalysisFollowupSnapshot['journey'], tx: Db) {
  const session = journey.currentCoordinatorSessionId
    ? await tx.qualityJourneyCoordinatorSession.findUnique({ where: { id: journey.currentCoordinatorSessionId } })
    : null
  if (
    !session ||
    session.status !== 'ACTIVE' ||
    session.fencedAt ||
    !session.generation ||
    session.journeyId !== journey.id ||
    session.targetProjectId !== journey.targetProjectId ||
    session.hostKind !== journey.hostingMode
  )
    return false
  return true
}

/** Exact existing issuance observation only: no wake, work or authorization write. */
export async function observeQualityJourneyAnalysisFollowupInTransaction(scope: FollowupScope, tx: Db) {
  const snapshot = await readQualityJourneyAnalysisFollowupInTransaction(scope, tx)
  if (!snapshot) return { status: 'OBSERVED' as const, expected: null }
  const { journey, item } = snapshot
  const authorization = await currentWorkAuthorization(item.id, tx)
  if (journey.status !== 'ACTIVE' || !['ANALYSIS', 'ANALYSIS_REVIEW'].includes(journey.stage))
    return { status: 'INACTIVE' as const, expected: null }
  if (!authorization || authorization.revokedAt || authorization.cancelledAt)
    return { status: 'AUTHORITY_BLOCKED' as const, expected: null }
  if (item.status !== 'COMPLETED') return observeIssuedAnalysisFollowup(scope, snapshot, authorization, tx)
  if (
    !snapshot.ready ||
    parseArray(journey.unresolvedQuestionIdsJson).length ||
    parseArray(journey.blockerIdsJson).length
  )
    return { status: 'WAITING_FOR_HUMAN' as const, expected: null }
  return {
    status: 'AUTHORITY_BLOCKED' as const,
    expected: null,
    reason: 'E2_FOLLOWUP_ISSUANCE_REQUIRES_SUCCESSOR' as const,
  }
}

export async function ensureQualityJourneyAnalysisFollowupInTransaction(
  scope: FollowupScope,
  tx: Prisma.TransactionClient,
) {
  return withJourneyBusinessWriteJoinInTransaction(tx, scope, undefined, beforeWrite =>
    ensureQualityJourneyAnalysisFollowupWithBusinessJoinInTransaction(scope, tx, beforeWrite),
  )
}

export async function ensureQualityJourneyAnalysisFollowupWithBusinessJoinInTransaction(
  scope: FollowupScope,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  const snapshot = await readQualityJourneyAnalysisFollowupInTransaction(scope, tx)
  if (!snapshot) return { status: 'OBSERVED' as const, expected: null }
  const { journey, item, descriptor, causeHash } = snapshot
  await enqueueQualityJourneyWakeInTransaction(
    {
      ...scope,
      causeKey: `analysis-followup:${causeHash}`,
      reason: 'STATE_CHANGED',
      highWaterSequence: descriptor.cause.sequence,
    },
    tx,
    trustedQualityJourneyWakeProducer,
  )
  const authorization = await currentWorkAuthorization(item.id, tx)
  if (journey.status !== 'ACTIVE' || !['ANALYSIS', 'ANALYSIS_REVIEW'].includes(journey.stage))
    return { status: 'INACTIVE' as const, expected: null }
  if (!authorization || authorization.revokedAt || authorization.cancelledAt)
    return { status: 'AUTHORITY_BLOCKED' as const, expected: null }
  if (item.status !== 'COMPLETED') return observeIssuedAnalysisFollowup(scope, snapshot, authorization, tx)
  if (
    !snapshot.ready ||
    parseArray(journey.unresolvedQuestionIdsJson).length ||
    parseArray(journey.blockerIdsJson).length
  )
    return { status: 'WAITING_FOR_HUMAN' as const, expected: null }
  if (!(await hasAnalysisFollowupIssuanceSession(journey, tx)))
    return { status: 'AUTHORITY_BLOCKED' as const, expected: null }
  const budget = await readAnalysisFollowupAttemptBudget(item, authorization, tx)
  try {
    const answeredLocalRound =
      authorization.maxAttempts === analysisMaxAttempts &&
      snapshot.predecessor.submittedAttempt.authorizationId === authorization.id &&
      budget.lastClarificationAttempt === item.currentAttempt &&
      item.currentAttempt > 0 &&
      (Boolean(descriptor.feedback) || descriptor.questions.some(question => question.answer))
    if (answeredLocalRound || (await isNewHumanCauseAfterCompletedCorrection(snapshot, authorization, tx))) {
      // Eligibility for a NEW cause-specific authorization: never reuse or extend the consumed one-send grant.
      assertAnalysisFollowupAttemptBudget({
        ...budget,
        authorizationAttempts: 0,
        authorizationMaxAttempts: analysisMaxAttempts,
      })
    } else assertAnalysisFollowupAttemptBudget(budget)
  } catch (error) {
    if (error instanceof ServiceError) return { status: 'AUTHORITY_BLOCKED' as const, expected: null }
    throw error
  }
  try {
    await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, scope)
  } catch (error) {
    if (
      error instanceof ServiceError &&
      error.details?.protocol === 'M06_E2_BUSINESS_GROUP_V1' &&
      error.details.reason === 'UNSUPPORTED_E2_INVALIDATION'
    )
      return {
        status: 'AUTHORITY_BLOCKED' as const,
        expected: null,
        reason: 'E2_FOLLOWUP_ISSUANCE_REQUIRES_SUCCESSOR' as const,
      }
    throw error
  }
  await beforeWrite(tx, scope)
  return issueAnalysisFollowupSnapshot(scope, snapshot, authorization, tx)
}

/** Internal issuance repair for a specialized stage compiler that has just
 * persisted its bounded input artifacts and scope before the work is claimed. */
export async function refreshQualityJourneyWorkAuthorizationInTransaction(
  journeyId: string,
  workItemId: string,
  tx: Prisma.TransactionClient,
) {
  const journey = await tx.qualityJourney.findUniqueOrThrow({ where: { id: journeyId } })
  assertQualityJourneyMutable(journey)
  const item = await tx.qualityJourneyWorkItem.findUniqueOrThrow({ where: { id: workItemId } })
  const predecessor = await currentWorkAuthorization(item.id, tx)
  if (!predecessor) throw new ServiceError('Specialized work issuance has no authorization to supersede.', 'CONFLICT')
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, {
    journeyId,
    targetProjectId: journey.targetProjectId,
  })
  // Reinspection must not reset an exhausted Designer's correction budget.
  const correction = item.role === 'TEST_SCENARIO_DESIGNER' && item.status === 'REPLACEMENT_REQUESTED'
  await createWorkAuthorization(journey, item, tx, correction ? 1 : 3, predecessor.id)
}

async function isNewHumanCauseAfterCompletedCorrection(
  snapshot: AnalysisFollowupSnapshot,
  authorization: QualityJourneyWorkAuthorization,
  tx: Db,
) {
  if (
    authorization.maxAttempts !== 1 ||
    snapshot.item.status !== 'COMPLETED' ||
    snapshot.predecessor.submittedAttempt.authorizationId !== authorization.id
  )
    return false
  const canonicalId = qualityJourneyWorkItemId(
    snapshot.journey.id,
    snapshot.journey.activeCycleId,
    'REQUIREMENT_ANALYZER',
  )
  if (snapshot.item.id === canonicalId) return false
  await assertAnalysisCorrectionWorkIdentity(snapshot.item, tx)
  const events = await tx.qualityJourneyEvent.findMany({
    where: { journeyId: snapshot.journey.id, eventType: 'ANALYSIS_CORRECTION_ISSUED' },
  })
  const matches = events.filter(event => {
    const grant = appManagedAnalysisCorrectionIssuanceSchema.parse(JSON.parse(event.payloadJson))
    return grant.workItemId === snapshot.item.id && grant.authorizationId === authorization.id
  })
  return matches.length === 1 && snapshot.descriptor.cause.sequence > matches[0]!.sequence
}

/** Internal constructor for one user-requested correction grant; the original work's ceilings never change. */
export async function createQualityJourneyAnalysisCorrectionWorkInTransaction(
  input: {
    journeyId: string
    targetProjectId: string
    predecessorWorkItemId: string
    predecessorAttemptId: string
    inputHash: string
  },
  tx: Prisma.TransactionClient,
) {
  const journey = await readJourney(input.journeyId, input.targetProjectId, tx)
  const prior = await tx.qualityJourneyWorkItem.findUniqueOrThrow({ where: { id: input.predecessorWorkItemId } })
  if (
    prior.journeyId !== journey.id ||
    prior.targetProjectId !== journey.targetProjectId ||
    prior.cycleId !== journey.activeCycleId ||
    prior.role !== 'REQUIREMENT_ANALYZER' ||
    prior.status !== 'SUPERSEDED' ||
    prior.inputHash !== input.inputHash
  )
    throw new ServiceError('Correction work does not bind the exact retired Analyzer inputs.', 'CONFLICT')
  const work = await tx.qualityJourneyWorkItem.create({
    data: {
      id: `qjw_correction_${hash(input).slice(7, 31)}`,
      journeyId: journey.id,
      targetProjectId: journey.targetProjectId,
      cycleId: prior.cycleId,
      role: prior.role,
      status: 'ELIGIBLE',
      inputHash: prior.inputHash,
      roleContractDigest: prior.roleContractDigest,
      inputArtifactRefsJson: prior.inputArtifactRefsJson,
      advisoryInputRefsJson: prior.advisoryInputRefsJson,
      allowedOutputsJson: prior.allowedOutputsJson,
      completionCriteriaJson: prior.completionCriteriaJson,
      authorizationScopeJson: prior.authorizationScopeJson,
    },
  })
  await createWorkAuthorization(journey, work, tx, 1)
  const authorization = await currentWorkAuthorization(work.id, tx)
  if (!authorization) throw new ServiceError('Correction work authorization was not issued.', 'CONFLICT')
  return { work, authorization }
}

async function assertAnalysisCorrectionWorkIdentity(item: QualityJourneyWorkItem, tx: Db) {
  const events = await tx.qualityJourneyEvent.findMany({
    where: {
      journeyId: item.journeyId,
      targetProjectId: item.targetProjectId,
      eventType: 'ANALYSIS_CORRECTION_ISSUED',
    },
  })
  const matches = events
    .map(event => appManagedAnalysisCorrectionIssuanceSchema.parse(JSON.parse(event.payloadJson)))
    .filter(event => event.workItemId === item.id)
  if (matches.length !== 1) throw new ServiceError('Analyzer successor work has no exact correction grant.', 'CONFLICT')
  const grant = matches[0]!
  const [prior, authorization] = await Promise.all([
    tx.qualityJourneyWorkAttempt.findUnique({ where: { id: grant.predecessorAttemptId }, include: { workItem: true } }),
    tx.qualityJourneyWorkAuthorization.findUnique({ where: { id: grant.authorizationId } }),
  ])
  if (
    !prior ||
    prior.workItemId !== grant.predecessorWorkItemId ||
    prior.workItem.journeyId !== item.journeyId ||
    prior.workItem.targetProjectId !== item.targetProjectId ||
    prior.workItem.cycleId !== item.cycleId ||
    prior.workItem.status !== 'SUPERSEDED' ||
    prior.status !== 'FAILED' ||
    prior.dispatchReservedAt ||
    prior.dispatchStartedAt ||
    prior.failureJson !== grant.failureJson ||
    hash(JSON.parse(prior.failureJson!)) !== grant.failureHash ||
    prior.assignmentHash !== grant.predecessorAssignmentHash ||
    prior.authorizationId !== grant.predecessorAuthorizationId ||
    !authorization ||
    authorization.workItemId !== item.id ||
    authorization.maxAttempts !== 1 ||
    grant.cycleId !== item.cycleId ||
    item.id !==
      `qjw_correction_${hash({ journeyId: item.journeyId, targetProjectId: item.targetProjectId, predecessorWorkItemId: grant.predecessorWorkItemId, predecessorAttemptId: grant.predecessorAttemptId, inputHash: grant.inputHash }).slice(7, 31)}`
  )
    throw new ServiceError('Analyzer correction grant lineage is invalid.', 'CONFLICT')
}

/**
 * A coordinator takeover fences a concrete predecessor attempt but must not
 * erase the logical work item. Reissue equivalent Factory authority with the
 * same hard attempt budget, then revoke the predecessor authorization so its
 * secrets and owner cannot be reused.
 */
export async function replaceQualityJourneyWorkAuthorizationForTakeoverInTransaction(
  journeyId: string,
  workItemId: string,
  tx: Prisma.TransactionClient,
  handoffId: string,
) {
  const journey = await tx.qualityJourney.findUniqueOrThrow({ where: { id: journeyId } })
  const item = await tx.qualityJourneyWorkItem.findUniqueOrThrow({ where: { id: workItemId } })
  const predecessor = await currentWorkAuthorization(item.id, tx)
  if (!predecessor)
    throw new ServiceError(
      'Coordinator takeover cannot reissue work without current Factory authorization.',
      'CONFLICT',
    )
  const consumedByPredecessor = await tx.qualityJourneyWorkAttempt.count({
    where: { authorizationId: predecessor.id },
  })
  // A takeover reissues only the remaining immutable lineage budget; it never
  // turns an already-used authorization ceiling into a fresh allowance.
  const remainingAttempts = Math.max(0, predecessor.maxAttempts - consumedByPredecessor)
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, {
    journeyId,
    targetProjectId: journey.targetProjectId,
  })
  await createWorkAuthorization(journey, item, tx, remainingAttempts, predecessor.id)
  const revoked = await tx.qualityJourneyWorkAuthorization.updateMany({
    where: { id: predecessor.id, revokedAt: null },
    data: {
      revokedAt: new Date(),
      revokedBy: `COORDINATOR_TAKEOVER:${handoffId}`,
      revocationReason: 'Superseded by an explicitly approved coordinator takeover replacement.',
    },
  })
  if (revoked.count !== 1)
    throw new ServiceError('Coordinator takeover work authorization changed concurrently.', 'CONFLICT')
  return tx.qualityJourneyWorkAuthorization.findFirstOrThrow({
    where: { workItemId, supersedesAuthorizationId: predecessor.id },
    select: { id: true },
  })
}

/** A revision request is a new, transcript-free Analyzer authorization. Its
 * input is derived only from immutable predecessor artifacts, not coordinator
 * memory or a prior worker's transcript. */
async function predecessorAnalysisInputArtifacts(
  row: QualityJourney,
  db: Db,
): Promise<AssignmentManifest['inputArtifacts']> {
  const predecessorRevisionId = parseRecord(row.activeRevisionIdsJson).analysis
  if (!predecessorRevisionId)
    throw new ServiceError(
      'Analysis revision work cannot be reissued without an active predecessor charter.',
      'CONFLICT',
    )
  const predecessor = await db.qualityJourneyAnalysisRevision.findFirst({
    where: { journeyId: row.id, artifactRevisionId: predecessorRevisionId },
    include: {
      artifact: true,
      questions: { include: { artifact: true, answers: { include: { artifact: true } } } },
    },
  })
  if (!predecessor)
    throw new ServiceError('Analysis revision work cannot be reissued without durable predecessor lineage.', 'CONFLICT')
  const feedback = await db.qualityJourneyArtifact.findFirst({
    where: {
      journeyId: row.id,
      kind: 'ANALYSIS_REVISION_FEEDBACK',
      revisionId: predecessorRevisionId,
    },
    orderBy: { createdAt: 'desc' },
  })
  if (!feedback)
    throw new ServiceError('Analysis revision work cannot be reissued without durable user feedback.', 'CONFLICT')
  const artifacts = [
    predecessor.artifact,
    ...predecessor.questions.flatMap(question => [
      question.artifact,
      ...question.answers.map(answer => answer.artifact),
    ]),
    feedback,
  ]
  return artifacts
    .map(artifact => ({
      kind: artifact.kind,
      artifactId: artifact.artifactId,
      ...(artifact.revisionId ? { revisionId: artifact.revisionId } : {}),
      contentHash: artifact.contentHash,
    }))
    .sort((left, right) =>
      canonicalContractJson(left).localeCompare(canonicalContractJson(right)),
    ) as AssignmentManifest['inputArtifacts']
}

/** A successor Designer sees canonical predecessor revisions, accumulated
 * decisions and feedback—not a prior worker's private transcript. */
async function completedDiscoveryScenarioInputs(
  row: QualityJourney,
  db: Db,
): Promise<AssignmentManifest['inputArtifacts']> {
  const discovery = row.activeDiscoveryRevisionId
    ? await db.qualityJourneyDiscoveryRevision.findUnique({ where: { id: row.activeDiscoveryRevisionId } })
    : null
  if (
    !discovery ||
    discovery.status !== 'COMPLETED' ||
    !discovery.targetObservationHash ||
    !discovery.resourceResolutionHash
  )
    throw new ServiceError(
      'Scenario revision work cannot be reissued without exact completed discovery authority.',
      'CONFLICT',
    )
  const analysis = await db.qualityJourneyAnalysisRevision.findUniqueOrThrow({
    where: { id: discovery.analysisRevisionId },
  })
  return [
    {
      kind: 'ANALYSIS_CHARTER_REVISION',
      artifactId: analysis.artifactId,
      revisionId: analysis.artifactRevisionId,
      contentHash: discovery.analysisRevisionContentHash,
    },
    { kind: 'TARGET_OBSERVATION_BUNDLE', artifactId: discovery.id, contentHash: discovery.targetObservationHash },
    { kind: 'RESOURCE_RESOLUTION_BUNDLE', artifactId: discovery.id, contentHash: discovery.resourceResolutionHash },
  ] as AssignmentManifest['inputArtifacts']
}

async function predecessorScenarioPortfolioInputArtifacts(
  row: QualityJourney,
  db: Db,
): Promise<AssignmentManifest['inputArtifacts']> {
  const predecessorRevisionId = parseRecord(row.activeRevisionIdsJson).scenarioPortfolio
  if (!predecessorRevisionId)
    throw new ServiceError(
      'Scenario revision work cannot be reissued without an active predecessor portfolio.',
      'CONFLICT',
    )
  const predecessor = await db.qualityJourneyScenarioPortfolioRevision.findFirst({
    where: { journeyId: row.id, artifactRevisionId: predecessorRevisionId },
    include: { scenarios: { include: { decisions: true } } },
  })
  if (!predecessor || !(await isRequestedScenarioPredecessor(predecessor, db)))
    throw new ServiceError('Scenario revision work cannot be reissued without durable predecessor lineage.', 'CONFLICT')
  const feedback = await db.qualityJourneyArtifact.findFirst({
    where: { journeyId: row.id, kind: 'SCENARIO_REVISION_FEEDBACK', revisionId: predecessorRevisionId },
    orderBy: { createdAt: 'desc' },
  })
  if (!feedback)
    throw new ServiceError('Scenario revision work cannot be reissued without durable user feedback.', 'CONFLICT')
  const discoveryInputs = await completedDiscoveryScenarioInputs(row, db)
  const artifacts = [
    ...discoveryInputs,
    {
      kind: 'SCENARIO_PORTFOLIO_REVISION',
      artifactId: predecessor.artifactId,
      revisionId: predecessor.artifactRevisionId,
      contentHash: predecessor.contentHash,
    },
    ...predecessor.scenarios.map(scenario => ({
      kind: 'SCENARIO_REVISION',
      artifactId: scenario.stableScenarioId,
      revisionId: scenario.scenarioRevisionId,
      contentHash: scenario.contentHash,
    })),
    {
      kind: feedback.kind,
      artifactId: feedback.artifactId,
      ...(feedback.revisionId ? { revisionId: feedback.revisionId } : {}),
      contentHash: feedback.contentHash,
    },
  ]
  return artifacts.sort((left, right) =>
    canonicalContractJson(left).localeCompare(canonicalContractJson(right)),
  ) as AssignmentManifest['inputArtifacts']
}

function isCompletedActiveWorkItem(
  item: QualityJourneyWorkItem | null,
  role: QualityJourneyRole,
  stage: QualityJourneyStage,
  row: QualityJourney,
  activeWorkItemIds: readonly string[],
): item is QualityJourneyWorkItem {
  return Boolean(
    item &&
    item.role === role &&
    row.stage === stage &&
    item.status === 'COMPLETED' &&
    activeWorkItemIds.includes(item.id),
  )
}

function advisoryRefsFromSeeds(
  seeds: Array<{
    id: string
    kind: 'ANALYSIS' | 'SCENARIO'
    assetPortableId: string
    sourceVersion: number
    sourcePayloadHash: string
    contentHash: string
  }>,
): AdvisoryReuseInputReference[] {
  return seeds
    .map(seed => ({
      kind: seed.kind,
      seedId: seed.id,
      assetPortableId: seed.assetPortableId,
      sourceVersion: seed.sourceVersion,
      sourcePayloadHash: seed.sourcePayloadHash,
      contentHash: seed.contentHash,
    }))
    .sort((left, right) => canonicalContractJson(left).localeCompare(canonicalContractJson(right)))
}

async function advisoryInputRefsForJourneyRole(
  row: Pick<QualityJourney, 'id' | 'targetProjectId'>,
  role: QualityJourneyRole,
  db: Db,
) {
  const seedKind = role === 'REQUIREMENT_ANALYZER' ? 'ANALYSIS' : role === 'TEST_SCENARIO_DESIGNER' ? 'SCENARIO' : null
  if (!seedKind) return []
  const draft = await db.qualityJourneyDraft.findFirst({
    where: { confirmedJourneyId: row.id, targetProjectId: row.targetProjectId },
    select: {
      reuseSeeds: {
        where: { kind: seedKind },
        select: {
          id: true,
          kind: true,
          assetPortableId: true,
          sourceVersion: true,
          sourcePayloadHash: true,
          contentHash: true,
        },
      },
    },
  })
  return advisoryRefsFromSeeds(draft?.reuseSeeds ?? [])
}

function workInputHash(stateHash: string, advisoryInputRefs: readonly AdvisoryReuseInputReference[]) {
  return advisoryInputRefs.length ? hash({ stateHash, advisoryInputRefs }) : stateHash
}

async function reissueCompletedAnalysisWorkItem(
  row: QualityJourney,
  item: QualityJourneyWorkItem | null,
  activeWorkItemIds: readonly string[],
  roleContractDigest: string,
  db: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  if (row.hostingMode === 'APP_SERVER_LOCAL_V1') return item
  if (!isCompletedActiveWorkItem(item, 'REQUIREMENT_ANALYZER', 'ANALYSIS', row, activeWorkItemIds)) return item
  const [inputArtifacts, authorization, advisoryInputRefs] = await Promise.all([
    predecessorAnalysisInputArtifacts(row, db),
    currentWorkAuthorization(item.id, db),
    advisoryInputRefsForJourneyRole(row, item.role as QualityJourneyRole, db),
  ])
  if (!authorization)
    throw new ServiceError('Analysis revision work has no predecessor Factory authorization to supersede.', 'CONFLICT')
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(db, {
    journeyId: row.id,
    targetProjectId: row.targetProjectId,
  })
  await beforeWrite(db, { journeyId: row.id, targetProjectId: row.targetProjectId })
  const reissued = await db.qualityJourneyWorkItem.update({
    where: { id: item.id },
    data: {
      status: 'ELIGIBLE',
      inputHash: workInputHash(row.stateHash, advisoryInputRefs),
      inputArtifactRefsJson: json(inputArtifacts),
      advisoryInputRefsJson: json(advisoryInputRefs),
      roleContractDigest,
      version: { increment: 1 },
    },
  })
  await createWorkAuthorization(row, reissued, db, 3, authorization.id)
  return reissued
}

async function reissueCompletedScenarioDesignerWorkItem(
  row: QualityJourney,
  item: QualityJourneyWorkItem | null,
  activeWorkItemIds: readonly string[],
  roleContractDigest: string,
  db: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  if (!isCompletedActiveWorkItem(item, 'TEST_SCENARIO_DESIGNER', 'SCENARIO_DESIGN', row, activeWorkItemIds)) return item
  const criteriaChange = !row.activeScenarioPortfolioRevisionId
    ? await db.qualityJourneyScenarioPortfolioRevision.findFirst({
        where: {
          journeyId: row.id,
          targetProjectId: row.targetProjectId,
          cycleId: row.activeCycleId,
          submittedWorkItemId: item.id,
          status: 'REVISION_REQUIRED',
        },
        orderBy: { revision: 'desc' },
      })
    : null
  if (criteriaChange) {
    const command = await db.qualityJourneyCommand.findUnique({
      where: { id: 'review-criteria-change:' + criteriaChange.id },
    })
    const discovery = row.activeDiscoveryRevisionId
      ? await db.qualityJourneyDiscoveryRevision.findUnique({ where: { id: row.activeDiscoveryRevisionId } })
      : null
    if (
      !command ||
      !discovery ||
      discovery.status !== 'COMPLETED' ||
      discovery.id === criteriaChange.discoveryRevisionId ||
      discovery.analysisRevisionId ===
        (
          await db.qualityJourneyDiscoveryRevision.findUniqueOrThrow({
            where: { id: criteriaChange.discoveryRevisionId },
          })
        ).analysisRevisionId
    )
      throw new ServiceError('The reviewed criteria change has no distinct approved Discovery.', 'CONFLICT')
    const [inputArtifacts, authorization, advisoryInputRefs] = await Promise.all([
      completedDiscoveryScenarioInputs(row, db),
      currentWorkAuthorization(item.id, db),
      advisoryInputRefsForJourneyRole(row, item.role as QualityJourneyRole, db),
    ])
    if (!authorization) throw new ServiceError('The prior Scenario Designer authorization is unavailable.', 'CONFLICT')
    await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(db, {
      journeyId: row.id,
      targetProjectId: row.targetProjectId,
    })
    await beforeWrite(db, { journeyId: row.id, targetProjectId: row.targetProjectId })
    const reissued = await db.qualityJourneyWorkItem.update({
      where: { id: item.id },
      data: {
        status: 'ELIGIBLE',
        inputHash: workInputHash(row.stateHash, advisoryInputRefs),
        inputArtifactRefsJson: json(inputArtifacts),
        advisoryInputRefsJson: json(advisoryInputRefs),
        roleContractDigest,
        version: { increment: 1 },
      },
    })
    await createWorkAuthorization(row, reissued, db, 3, authorization.id)
    return reissued
  }
  const [inputArtifacts, authorization, advisoryInputRefs] = await Promise.all([
    predecessorScenarioPortfolioInputArtifacts(row, db),
    currentWorkAuthorization(item.id, db),
    advisoryInputRefsForJourneyRole(row, item.role as QualityJourneyRole, db),
  ])
  if (!authorization)
    throw new ServiceError('Scenario revision work has no predecessor Factory authorization to supersede.', 'CONFLICT')
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(db, {
    journeyId: row.id,
    targetProjectId: row.targetProjectId,
  })
  await beforeWrite(db, { journeyId: row.id, targetProjectId: row.targetProjectId })
  const reissued = await db.qualityJourneyWorkItem.update({
    where: { id: item.id },
    data: {
      status: 'ELIGIBLE',
      inputHash: workInputHash(row.stateHash, advisoryInputRefs),
      inputArtifactRefsJson: json(inputArtifacts),
      advisoryInputRefsJson: json(advisoryInputRefs),
      roleContractDigest,
      version: { increment: 1 },
    },
  })
  await createWorkAuthorization(row, reissued, db, 3, authorization.id)
  return reissued
}

async function ensureEligibleWorkItems(
  row: QualityJourney,
  db: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  if (row.hostingMode === 'APP_SERVER_LOCAL_V1')
    await ensureQualityJourneyAnalysisFollowupWithBusinessJoinInTransaction(
      { journeyId: row.id, targetProjectId: row.targetProjectId },
      db,
      beforeWrite,
    )
  if (row.status === 'PAUSED') return
  const roles = eligibleRolesForAutomaticIssuance(row.stage as QualityJourneyStage)
  const activeWorkItemIds = parseArray(row.activeWorkItemIdsJson)
  for (const role of roles) {
    const definition = qualityJourneyRoleDefinitions.find(item => item.role === role)!
    const id = qualityJourneyWorkItemId(row.id, row.activeCycleId, role)
    const existingItem = await db.qualityJourneyWorkItem.findUnique({ where: { id } })
    let item = existingItem
    const roleContractDigest = qualityJourneyContractDigest(definition)
    item = await reissueCompletedAnalysisWorkItem(row, item, activeWorkItemIds, roleContractDigest, db, beforeWrite)
    item = await reissueCompletedScenarioDesignerWorkItem(
      row,
      item,
      activeWorkItemIds,
      roleContractDigest,
      db,
      beforeWrite,
    )
    if (!item) {
      const requirementRevision =
        role === 'REQUIREMENT_ANALYZER'
          ? await db.qualityJourneyRevision.findFirst({
              where: { journeyId: row.id },
              orderBy: { revision: 'desc' },
            })
          : null
      if (role === 'REQUIREMENT_ANALYZER' && !requirementRevision)
        throw new ServiceError('Requirement Analyzer work requires an immutable requirement revision.', 'CONFLICT')
      const inputArtifacts = requirementRevision
        ? [
            {
              kind: 'JOURNEY_REVISION' as const,
              artifactId: requirementRevision.id,
              revisionId: requirementRevision.id,
              contentHash: requirementRevision.contentHash,
            },
          ]
        : []
      const advisoryInputRefs = await advisoryInputRefsForJourneyRole(row, role, db)
      await beforeWrite(db, { journeyId: row.id, targetProjectId: row.targetProjectId })
      item = await db.qualityJourneyWorkItem.create({
        data: {
          id,
          journeyId: row.id,
          targetProjectId: row.targetProjectId,
          cycleId: row.activeCycleId,
          role,
          status: 'ELIGIBLE',
          inputHash: workInputHash(row.stateHash, advisoryInputRefs),
          inputArtifactRefsJson: json(inputArtifacts),
          advisoryInputRefsJson: json(advisoryInputRefs),
          roleContractDigest,
          allowedOutputsJson: json(definition.writableArtifacts),
          completionCriteriaJson: json([`Submit a contract-valid ${role} result envelope.`]),
        },
      })
      await createWorkAuthorization(row, item, db)
    }
  }
}

/**
 * Confirmation creates the first Analyzer work item before the draft becomes
 * CONFIRMED. Bind its selected advisory reuse inputs immediately afterwards,
 * superseding the pre-selection authorization before any worker can claim it.
 */
export async function bindQualityJourneyAdvisoryReuseInputsInTransaction(
  input: { journeyId: string; targetProjectId: string; draftId: string },
  tx: Prisma.TransactionClient,
) {
  const [journey, draft] = await Promise.all([
    readJourney(input.journeyId, input.targetProjectId, tx),
    tx.qualityJourneyDraft.findFirst({
      where: { id: input.draftId, targetProjectId: input.targetProjectId, status: 'ACTIVE' },
      select: {
        id: true,
        reuseSeeds: {
          where: { kind: 'ANALYSIS' },
          select: {
            id: true,
            kind: true,
            assetPortableId: true,
            sourceVersion: true,
            sourcePayloadHash: true,
            contentHash: true,
          },
        },
      },
    }),
  ])
  if (!draft) throw new ServiceError('The draft is unavailable for advisory reuse binding.', 'CONFLICT')
  const advisoryInputRefs = advisoryRefsFromSeeds(draft.reuseSeeds)
  if (!advisoryInputRefs.length) return
  const item = await tx.qualityJourneyWorkItem.findFirst({
    where: {
      journeyId: journey.id,
      cycleId: journey.activeCycleId,
      role: 'REQUIREMENT_ANALYZER',
      status: 'ELIGIBLE',
    },
  })
  if (!item)
    throw new ServiceError('The initial Analyzer work item is unavailable for advisory reuse binding.', 'CONFLICT')
  const authorization = await currentWorkAuthorization(item.id, tx)
  if (!authorization) throw new ServiceError('The initial Analyzer authorization is unavailable.', 'CONFLICT')
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
  const updated = await tx.qualityJourneyWorkItem.update({
    where: { id: item.id },
    data: {
      advisoryInputRefsJson: json(advisoryInputRefs),
      inputHash: workInputHash(journey.stateHash, advisoryInputRefs),
      version: { increment: 1 },
    },
  })
  await createWorkAuthorization(journey, updated, tx, 3, authorization.id)
}

function eligibleRolesForAutomaticIssuance(stage: QualityJourneyStage) {
  // Discovery assignments have immutable, role-specific scopes compiled from
  // the approved analysis. They are issued only by the discovery service.
  // Discovery and Automation both have compiler-owned assignments. Their
  // scope must be frozen from approved artifacts before Factory authorization.
  return stage === 'DISCOVERY' || stage === 'AUTOMATION' || stage === 'TRIAGE'
    ? []
    : runnableQualityJourneyRoles(stage, [])
}

export type DiscoveryWorkItemSpec = {
  id: string
  role: Extract<QualityJourneyRole, 'SCOUT' | 'RESOURCE_EXPLORER'>
  inputHash: string
  inputArtifacts: AssignmentManifest['inputArtifacts']
  authorizationScope: Pick<
    FactoryAuthorization,
    'allowedTargetRoutes' | 'allowedResourceIds' | 'targetEnvironmentBindings' | 'scope'
  >
  completionCriteria: readonly string[]
}

export async function issueQualityJourneyDiscoveryWorkItemsWithBusinessJoinInTransaction(
  row: QualityJourney,
  specs: readonly DiscoveryWorkItemSpec[],
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  for (const spec of specs)
    await issueQualityJourneySpecializedWorkItemWithBusinessJoinInTransaction(
      row,
      { ...spec, conflictLabel: 'Discovery' },
      tx,
      beforeWrite,
    )
}

export async function issueQualityJourneySpecializedWorkItemWithBusinessJoinInTransaction(
  row: Pick<QualityJourney, 'id' | 'targetProjectId' | 'activeCycleId'>,
  spec: {
    id: string
    role: QualityJourneyRole
    inputHash: string
    inputArtifacts: AssignmentManifest['inputArtifacts']
    authorizationScope: Pick<
      FactoryAuthorization,
      'allowedTargetRoutes' | 'allowedResourceIds' | 'targetEnvironmentBindings' | 'scope'
    >
    completionCriteria: readonly string[]
    conflictLabel?: string
  },
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  assertQualityJourneyMutable(await readJourney(row.id, row.targetProjectId, tx))
  const definition = qualityJourneyRoleDefinitions.find(candidate => candidate.role === spec.role)
  if (!definition) throw new ServiceError('Quality Journey role authority is unavailable.', 'CONFLICT')
  const existing = await tx.qualityJourneyWorkItem.findUnique({ where: { id: spec.id } })
  if (existing) {
    if (
      existing.journeyId !== row.id ||
      existing.role !== spec.role ||
      existing.inputHash !== spec.inputHash ||
      existing.inputArtifactRefsJson !== json(spec.inputArtifacts) ||
      existing.authorizationScopeJson !== json(spec.authorizationScope)
    )
      throw new ServiceError(
        `${spec.conflictLabel ?? 'Specialized'} work item identity conflicts with frozen authority.`,
        'CONFLICT',
      )
    return existing
  }
  await beforeWrite(tx, { journeyId: row.id, targetProjectId: row.targetProjectId })
  const item = await tx.qualityJourneyWorkItem.create({
    data: {
      id: spec.id,
      journeyId: row.id,
      targetProjectId: row.targetProjectId,
      cycleId: row.activeCycleId,
      role: spec.role,
      status: 'ELIGIBLE',
      inputHash: spec.inputHash,
      roleContractDigest: qualityJourneyContractDigest(definition),
      inputArtifactRefsJson: json(spec.inputArtifacts),
      allowedOutputsJson: json(definition.writableArtifacts),
      completionCriteriaJson: json(spec.completionCriteria),
      authorizationScopeJson: json(spec.authorizationScope),
    },
  })
  await createWorkAuthorization(row, item, tx)
  return item
}

export async function setQualityJourneyActiveWorkItems(
  journeyId: string,
  workItemIds: readonly string[],
  tx: Prisma.TransactionClient,
) {
  const row = await tx.qualityJourney.findUniqueOrThrow({ where: { id: journeyId } })
  return withJourneyBusinessWriteJoinInTransaction(
    tx,
    { journeyId: row.id, targetProjectId: row.targetProjectId },
    undefined,
    beforeWrite =>
      setQualityJourneyActiveWorkItemsWithBusinessJoinInTransaction(journeyId, workItemIds, tx, beforeWrite),
  )
}

export async function setQualityJourneyActiveWorkItemsWithBusinessJoinInTransaction(
  journeyId: string,
  workItemIds: readonly string[],
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  const journey = await tx.qualityJourney.findUniqueOrThrow({ where: { id: journeyId } })
  assertQualityJourneyMutable(journey)
  const current = projection(journey)
  const activeWorkItemIds = [...workItemIds]
  const stateHash = hashQualityJourneyState({ ...current, activeWorkItemIds })
  await beforeWrite(tx, { journeyId: journey.id, targetProjectId: journey.targetProjectId })
  await tx.qualityJourney.update({
    where: { id: journey.id },
    data: { activeWorkItemIdsJson: json(activeWorkItemIds), stateHash, version: { increment: 1 } },
  })
}

async function recoverLegacyFactoryAuthorizations(row: QualityJourney, db: Db) {
  const items = await db.qualityJourneyWorkItem.findMany({
    where: {
      journeyId: row.id,
      authorizations: { none: {} },
      status: { notIn: ['COMPLETED', 'CANCELLED', 'SUPERSEDED'] },
    },
  })
  for (const item of items) await createWorkAuthorization(row, item, db, 1)
  return items.map(item => item.id)
}

type CreateQualityJourneyInput = {
  targetProjectId: string
  idempotencyKey: string
  requirement: QualityJourneyRequirement
  predecessorJourneyId?: string
  hostingMode?: 'EXTERNAL_LEGACY' | 'APP_SERVER_LOCAL_V1'
  managedWorkerProvider?: QualityJourneyManagedWorkerProvider
  managedChatGptAccountKey?: string
  autonomy?: JourneyAutonomy
} & ManagedWorkerPreferences

function normalizedJourneyCreation(input: CreateQualityJourneyInput) {
  const requirement = parseQualityJourneyRequirement(input.requirement)
  const {
    hostingMode: requestedHostingMode,
    managedWorkerProvider = 'CODEX',
    managedWorkerModel,
    managedWorkerEffort,
    ...legacyInput
  } = input
  const hostingMode = requestedHostingMode ?? 'EXTERNAL_LEGACY'
  if (requestedHostingMode !== undefined && !['EXTERNAL_LEGACY', 'APP_SERVER_LOCAL_V1'].includes(requestedHostingMode))
    throw new ServiceError('Quality Journey hosting mode is invalid.', 'VALIDATION')
  if (
    managedWorkerProvider !== 'CODEX' &&
    managedWorkerProvider !== 'CHATGPT' &&
    managedWorkerProvider !== 'CLAUDE_CODE' &&
    managedWorkerProvider !== 'CURSOR'
  )
    throw new ServiceError('Quality Journey managed worker is invalid.', 'VALIDATION')
  if (
    managedWorkerProvider === 'CHATGPT'
      ? !/^[a-f0-9]{64}$/.test(input.managedChatGptAccountKey ?? '')
      : input.managedChatGptAccountKey !== undefined
  )
    throw new ServiceError('The Journey requires an exact authorized ChatGPT account binding.', 'CONFLICT')

  let preferences: ReturnType<typeof parseManagedWorkerPreferences>
  try {
    preferences = parseManagedWorkerPreferences(managedWorkerProvider, { managedWorkerModel, managedWorkerEffort })
  } catch {
    throw new ServiceError('The selected model or effort is unavailable for this provider.', 'VALIDATION')
  }
  // Keep pre-M03 and explicitly compatible requests on their original hash.
  const requestHash = hash({
    ...legacyInput,
    requirement,
    ...(hostingMode === 'APP_SERVER_LOCAL_V1' ? { hostingMode } : {}),
    ...(managedWorkerProvider !== 'CODEX' ? { managedWorkerProvider } : {}),
    ...(preferences.managedWorkerModel ? { managedWorkerModel: preferences.managedWorkerModel } : {}),
    ...(preferences.managedWorkerEffort ? { managedWorkerEffort: preferences.managedWorkerEffort } : {}),
  })
  return { requirement, requestHash, managedWorkerProvider, preferences }
}

function assertJourneyCreationReplay(
  existing: QualityJourney,
  input: CreateQualityJourneyInput,
  hostingMode: string,
  requestHash: string,
) {
  if (
    existing.rootRequestHash !== requestHash ||
    existing.managedWorkerProvider !== (input.managedWorkerProvider ?? 'CODEX') ||
    (existing.managedChatGptAccountKey ?? undefined) !== input.managedChatGptAccountKey ||
    (existing.managedWorkerModel ?? undefined) !== (input.managedWorkerModel ?? undefined) ||
    (existing.managedWorkerEffort ?? undefined) !== (input.managedWorkerEffort ?? undefined) ||
    (input.hostingMode && existing.hostingMode !== hostingMode)
  )
    throw new ServiceError('Quality Journey idempotency key was reused with different input.', 'CONFLICT')
}

export async function createQualityJourneyInTransaction(
  input: CreateQualityJourneyInput,
  tx: Prisma.TransactionClient,
  defaultHostingMode: 'EXTERNAL_LEGACY' | 'APP_SERVER_LOCAL_V1' = 'EXTERNAL_LEGACY',
  browserGrant?: AnalysisBrowserGrant,
) {
  const { requirement, requestHash, managedWorkerProvider, preferences } = normalizedJourneyCreation(input)
  // Exact retries retain the original caller intent across server default changes.
  const hostingMode = input.hostingMode ?? defaultHostingMode
  if (managedWorkerProvider !== 'CODEX' && hostingMode !== 'APP_SERVER_LOCAL_V1')
    throw new ServiceError('The selected provider requires an Appraise-managed Journey.', 'VALIDATION')
  if (hostingMode !== 'APP_SERVER_LOCAL_V1' && (preferences.managedWorkerModel || preferences.managedWorkerEffort))
    throw new ServiceError('Model and effort choices require an Appraise-managed Journey.', 'VALIDATION')
  const existing = await tx.qualityJourney.findUnique({
    where: {
      targetProjectId_rootIdempotencyKey: {
        targetProjectId: input.targetProjectId,
        rootIdempotencyKey: input.idempotencyKey,
      },
    },
  })
  if (existing) {
    assertJourneyCreationReplay(existing, input, hostingMode, requestHash)
    return { replayed: true, journey: projection(existing) }
  }
  if (defaultHostingMode === 'APP_SERVER_LOCAL_V1' && hostingMode !== defaultHostingMode)
    throw new ServiceError('New Journeys require Appraise-managed browser exploration.', 'VALIDATION')
  if (requirement.environmentIds?.length) {
    const environmentCount = await tx.environment.count({
      where: { id: { in: requirement.environmentIds }, targetProjectId: input.targetProjectId },
    })
    if (environmentCount !== requirement.environmentIds.length)
      throw new ServiceError('Requirement intake references an environment outside the Journey target.', 'CONFLICT')
  }
  const journeyId = `qjy_${randomUUID()}`
  const cycleId = `qjc_${randomUUID()}`
  const revisionId = `qjr_${randomUUID()}`
  const revisionHash = hash(requirement)
  const initial = createQualityJourneyKernelState({
    journeyId,
    targetProjectId: input.targetProjectId,
    activeCycleId: cycleId,
    activeRevisionIds: { journey: revisionId },
  })
  const predecessor = input.predecessorJourneyId
    ? await tx.qualityJourneyClosure.findFirst({
        where: {
          journeyId: input.predecessorJourneyId,
          journey: { targetProjectId: input.targetProjectId, stage: 'CLOSED' },
        },
      })
    : null
  if (input.predecessorJourneyId && !predecessor)
    throw new ServiceError('Follow-up requires a closed journey in the same target.', 'CONFLICT')
  await contendSharedResourceDomainsForJourneyCreation(tx, input.targetProjectId)
  const row = await tx.qualityJourney.create({
    data: {
      id: journeyId,
      targetProjectId: input.targetProjectId,
      rootIdempotencyKey: input.idempotencyKey,
      rootRequestHash: requestHash,
      hostingMode,
      managedWorkerProvider,
      managedChatGptAccountKey: input.managedChatGptAccountKey,
      autonomy: input.autonomy && readJourneyAutonomy(input.autonomy),
      ...preferences,
      hostingProvenance: hostingMode === 'APP_SERVER_LOCAL_V1' ? 'EXPLICIT_INTERNAL_V1' : 'CREATED_COMPATIBILITY_V1',
      activeCycleId: cycleId,
      activeRevisionIdsJson: json(initial.activeRevisionIds),
      stateHash: initial.stateHash,
    },
  })
  // Bind design atomically at creation. Exact retries keep the original Journey and approvals.
  if (hostingMode === 'APP_SERVER_LOCAL_V1') {
    const scope = { journeyId, targetProjectId: input.targetProjectId }
    await tx.journeyDesign.create({ data: scope })
    await grantAnalysisBrowser(tx, scope, requirement, revisionHash, browserGrant)
  }
  await tx.qualityJourneyRevision.create({
    data: { id: revisionId, journeyId, revision: 1, contentJson: json(requirement), contentHash: revisionHash },
  })
  await tx.qualityJourneyCycle.create({ data: { id: cycleId, journeyId, sequence: 1 } })
  await tx.qualityJourneyEvent.create({
    data: {
      id: `qje_${randomUUID()}`,
      journeyId,
      targetProjectId: input.targetProjectId,
      sequence: 1,
      eventType: 'JOURNEY_CREATED',
      predecessorStateHash: initial.stateHash,
      successorStateHash: initial.stateHash,
      payloadJson: json({ revisionId, revisionHash }),
    },
  })
  if (predecessor) {
    const source = { kind: 'JOURNEY_REVISION', artifactId: revisionId, revisionId, contentHash: revisionHash }
    const target = { kind: 'JOURNEY_CLOSURE', artifactId: predecessor.id, contentHash: predecessor.contentHash }
    const link = journeyArtifactLinkSchema.parse({
      schemaVersion: 'appraise.quality-journey/v1',
      linkId: `qjl_${randomUUID()}`,
      journeyId,
      targetProjectId: input.targetProjectId,
      cycleId,
      relation: 'FOLLOWS',
      source,
      target,
    })
    await tx.qualityJourneyArtifactLink.create({
      data: {
        id: link.linkId,
        journeyId,
        targetProjectId: input.targetProjectId,
        cycleId,
        relation: 'FOLLOWS',
        linkHash: hash(link),
        sourceJson: json(source),
        targetJson: json(target),
      },
    })
  }
  return { replayed: false, journey: projection(row) }
}

export async function createQualityJourney(input: CreateQualityJourneyInput, client: PrismaClient = prisma) {
  return client.$transaction(tx => createQualityJourneyInTransaction(input, tx))
}

export async function createAppManagedJourney(
  input: Omit<CreateQualityJourneyInput, 'hostingMode'>,
  client: PrismaClient = prisma,
) {
  return client.$transaction(tx => createQualityJourneyInTransaction(input, tx, 'APP_SERVER_LOCAL_V1'))
}

export async function getQualityJourney(
  input: { journeyId: string; targetProjectId: string },
  client: PrismaClient = prisma,
) {
  const row = await readJourney(input.journeyId, input.targetProjectId, client)
  const [workItems, blockers, events] = await Promise.all([
    client.qualityJourneyWorkItem.findMany({ where: { journeyId: row.id }, orderBy: { createdAt: 'asc' } }),
    client.qualityJourneyBlocker.findMany({
      where: { journeyId: row.id, status: 'ACTIVE' },
      orderBy: { createdAt: 'asc' },
    }),
    client.qualityJourneyEvent.findMany({ where: { journeyId: row.id }, orderBy: { sequence: 'asc' } }),
  ])
  return {
    journey: projection(row),
    runner: reconstructQualityJourneyRunner(
      row.stage as QualityJourneyStage,
      workItems.map(item => ({ workItemId: item.id, role: item.role, status: item.status })),
      blockers.map(item => item.id),
    ),
    workItems,
    blockers,
    events,
  }
}

type JourneyCommand = ReturnType<typeof journeyCommandSchema.parse>
type AppliedJourneyCommand = ReturnType<typeof submitQualityJourneyCommand>

function commandConflict(
  command: JourneyCommand,
  row: QualityJourney,
  code: 'IDEMPOTENCY_KEY_REUSED' | 'PRECONDITION_FAILED' | 'STALE_STATE_HASH',
  safeNextCommands = projection(row).permittedCommands,
) {
  return journeyCommandResultSchema.parse({
    schemaVersion: 'appraise.quality-journey/v1',
    outcome: 'CONFLICT',
    commandId: command.commandId,
    code,
    currentStateHash: row.stateHash,
    currentStage: row.stage,
    safeNextCommands,
  })
}

function replayCommand(command: JourneyCommand, row: QualityJourney, existing: QualityJourneyCommand) {
  if (existing.requestHash !== hash(command)) return commandConflict(command, row, 'IDEMPOTENCY_KEY_REUSED')
  const replay = journeyCommandResultSchema.parse(JSON.parse(existing.resultJson))
  return replay.outcome === 'COMMITTED' ? { ...replay, replayed: true } : replay
}

async function runnerPreconditionConflict(command: JourneyCommand, row: QualityJourney, tx: Prisma.TransactionClient) {
  if (command.actor !== 'RUNNER') return null
  if (['RETRY_DISCOVERY', 'RETRY_AUTOMATION'].includes(command.command)) return null
  if (command.command === 'START_SCENARIO_DESIGN') {
    const discovery = row.activeDiscoveryRevisionId
      ? await tx.qualityJourneyDiscoveryRevision.findUnique({ where: { id: row.activeDiscoveryRevisionId } })
      : null
    if (!discovery || discovery.status !== 'COMPLETED') return commandConflict(command, row, 'PRECONDITION_FAILED')
  }
  const activeIds = parseArray(row.activeWorkItemIdsJson)
  if (activeIds.length === 0) return null
  const incomplete = await tx.qualityJourneyWorkItem.count({
    where: { id: { in: activeIds }, status: { not: 'COMPLETED' } },
  })
  return incomplete ? commandConflict(command, row, 'PRECONDITION_FAILED') : null
}

async function requirementSubmissionConflict(
  command: JourneyCommand,
  row: QualityJourney,
  tx: Prisma.TransactionClient,
) {
  if (command.command !== 'SUBMIT_REQUIREMENT') return null
  const activeRevisionId = parseRecord(row.activeRevisionIdsJson).journey
  if (activeRevisionId !== command.payload.journeyRevisionId)
    return commandConflict(command, row, 'PRECONDITION_FAILED')
  const revision = await tx.qualityJourneyRevision.findFirst({
    where: { id: command.payload.journeyRevisionId, journeyId: row.id },
  })
  return !revision || revision.contentHash !== command.payload.requirementHash
    ? commandConflict(command, row, 'PRECONDITION_FAILED')
    : null
}

async function loadKernelState(row: QualityJourney, tx: Prisma.TransactionClient) {
  const [commands, events] = await Promise.all([
    tx.qualityJourneyCommand.findMany({ where: { journeyId: row.id } }),
    tx.qualityJourneyEvent.findMany({ where: { journeyId: row.id }, orderBy: { sequence: 'asc' } }),
  ])
  const state: QualityJourneyKernelState = {
    ...projection(row),
    events: events.filter(event => event.commandId).map(event => JSON.parse(event.payloadJson)),
    committedCommands: Object.fromEntries(
      commands.map(receipt => [
        receipt.idempotencyKey,
        { requestHash: receipt.requestHash.replace(/^sha256:/, ''), result: JSON.parse(receipt.resultJson) },
      ]),
    ),
  }
  return { state, eventCount: events.length }
}

async function commitAppliedCommand(
  command: JourneyCommand,
  row: QualityJourney,
  applied: AppliedJourneyCommand,
  eventCount: number,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  issueEligibleWorkItems = true,
) {
  if (applied.result.outcome !== 'COMMITTED') return applied.result
  await beforeWrite(tx, { journeyId: row.id, targetProjectId: row.targetProjectId })
  const claimed = await tx.qualityJourney.updateMany({
    where: { id: row.id, version: row.version, stateHash: row.stateHash, status: 'ACTIVE' },
    data: {
      stage: applied.state.stage,
      activeRevisionIdsJson: json(applied.state.activeRevisionIds),
      analysisReviewHash: applied.state.analysisReviewHash ?? null,
      blockerIdsJson: json(applied.state.blockerIds),
      activeWorkItemIdsJson: json(applied.state.activeWorkItemIds),
      activeCycleId: applied.state.activeCycleId,
      stateHash: applied.state.stateHash,
      version: { increment: 1 },
      status: applied.state.stage === 'CLOSED' ? 'CLOSED' : row.status,
    },
  })
  if (claimed.count !== 1) return commandConflict(command, row, 'STALE_STATE_HASH', projection(row).permittedCommands)
  const event = applied.state.events.at(-1)!
  await tx.qualityJourneyEvent.create({
    data: {
      id: event.eventId,
      journeyId: row.id,
      targetProjectId: row.targetProjectId,
      sequence: eventCount + 1,
      eventType: `COMMAND_${command.command}`,
      commandId: command.commandId,
      predecessorStateHash: event.predecessorStateHash,
      successorStateHash: event.successorStateHash,
      payloadJson: json(event),
    },
  })
  await tx.qualityJourneyCommand.create({
    data: {
      id: command.commandId,
      journeyId: row.id,
      targetProjectId: row.targetProjectId,
      idempotencyKey: command.idempotencyKey,
      requestHash: hash(command),
      requestJson: json(command),
      resultJson: json(applied.result),
      eventId: event.eventId,
    },
  })
  await persistRevisionFeedbackArtifact(command, row, tx)
  const updated = await tx.qualityJourney.findUniqueOrThrow({ where: { id: row.id } })
  if (issueEligibleWorkItems) await ensureEligibleWorkItems(updated, tx, beforeWrite)
  return applied.result
}

async function scenarioRevisionFeedbackReview(
  command: JourneyCommand,
  row: QualityJourney,
  tx: Prisma.TransactionClient,
) {
  if (command.command !== 'REQUEST_SCENARIO_REVISION') return null
  const review = await tx.qualityJourneyScenarioPortfolioRevision.findFirst({
    where: { journeyId: row.id, artifactRevisionId: command.payload.reviewedRevisionId },
    include: { scenarios: { include: { decisions: true } }, comments: true },
  })
  if (!review) throw new ServiceError('Scenario revision feedback requires the exact reviewed portfolio.', 'CONFLICT')
  return review
}

function carriedScenarioReviewInput(review: NonNullable<Awaited<ReturnType<typeof scenarioRevisionFeedbackReview>>>) {
  return {
    decisions: review.scenarios
      .flatMap(record => record.decisions)
      .map(decision => ({
        scenarioRevisionId: decision.scenarioRevisionId,
        decision: decision.decision,
        feedback: decision.feedback,
        contentHash: decision.contentHash,
      }))
      .sort((left, right) => left.scenarioRevisionId.localeCompare(right.scenarioRevisionId)),
    comments: review.comments
      .map(comment => ({
        id: comment.id,
        scenarioRevisionId: comment.scenarioRevisionId,
        comment: comment.comment,
        blocking: comment.blocking,
        disposition: comment.disposition,
        dispositionRequestHash: comment.dispositionRequestHash,
      }))
      .sort((left, right) => left.id.localeCompare(right.id)),
  }
}

function revisionFeedbackPayload(
  command: Extract<JourneyCommand, { command: 'REQUEST_ANALYSIS_REVISION' | 'REQUEST_SCENARIO_REVISION' }>,
  row: QualityJourney,
  scenarioReview: Awaited<ReturnType<typeof scenarioRevisionFeedbackReview>>,
) {
  return {
    schemaVersion: 'appraise.quality-journey/v1' as const,
    feedbackId: `${command.command === 'REQUEST_SCENARIO_REVISION' ? 'scenario' : 'analysis'}-revision-feedback:${command.commandId}`,
    journeyId: row.id,
    targetProjectId: row.targetProjectId,
    reviewedRevisionId: command.payload.reviewedRevisionId,
    reviewedHash: command.payload.reviewedHash,
    feedback: command.payload.feedback,
    commandId: command.commandId,
    ...(scenarioReview ? carriedScenarioReviewInput(scenarioReview) : {}),
  }
}

/** Revision feedback is Appraise-owned durable input: a fresh Analyzer gets a
 * reference it may read, never a prior worker transcript or hidden state. */
async function persistRevisionFeedbackArtifact(
  command: JourneyCommand,
  row: QualityJourney,
  tx: Prisma.TransactionClient,
) {
  if (command.command !== 'REQUEST_ANALYSIS_REVISION' && command.command !== 'REQUEST_SCENARIO_REVISION') return
  const scenario = command.command === 'REQUEST_SCENARIO_REVISION'
  const scenarioReview = await scenarioRevisionFeedbackReview(command, row, tx)
  const payload = revisionFeedbackPayload(command, row, scenarioReview)
  const identityKey = `${scenario ? 'SCENARIO' : 'ANALYSIS'}_REVISION_FEEDBACK:${command.commandId}:unrevisioned`
  const contentHash = hash(payload)
  const existing = await tx.qualityJourneyArtifact.findUnique({
    where: { journeyId_identityKey: { journeyId: row.id, identityKey } },
  })
  if (existing) {
    if (existing.contentHash !== contentHash || existing.artifactJson !== json(payload))
      throw new ServiceError(
        'Analysis revision feedback artifact conflicts with immutable command identity.',
        'CONFLICT',
      )
    return existing
  }
  return tx.qualityJourneyArtifact.create({
    data: {
      id: `qjar_${createHash('sha256').update(`${row.id}:${identityKey}`).digest('hex').slice(0, 24)}`,
      identityKey,
      journeyId: row.id,
      targetProjectId: row.targetProjectId,
      cycleId: row.activeCycleId,
      kind: scenario ? 'SCENARIO_REVISION_FEEDBACK' : 'ANALYSIS_REVISION_FEEDBACK',
      artifactId: payload.feedbackId,
      revisionId: command.payload.reviewedRevisionId,
      contentHash,
      artifactJson: json(payload),
    },
  })
}

export async function submitDurableQualityJourneyCommandInTransaction(
  value: unknown,
  tx: Prisma.TransactionClient,
  allowSpecializedCommand = false,
  issueEligibleWorkItems = true,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const command = journeyCommandSchema.parse(value)
  return withJourneyBusinessWriteJoinInTransaction(tx, command, coordinatorSession, beforeWrite =>
    submitDurableQualityJourneyCommandWithBusinessJoinInTransaction(
      command,
      tx,
      beforeWrite,
      allowSpecializedCommand,
      issueEligibleWorkItems,
      coordinatorSession,
    ),
  )
}

/** Internal child of a closed owning group; never accepted from a route payload. */
export async function submitDurableQualityJourneyCommandWithBusinessJoinInTransaction(
  value: unknown,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  allowSpecializedCommand = false,
  issueEligibleWorkItems = true,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  return submitDurableQualityJourneyCommandCore(
    value,
    tx,
    beforeWrite,
    allowSpecializedCommand,
    issueEligibleWorkItems,
    coordinatorSession,
    'ORDINARY',
  )
}

/** Fixed internal report-publication child: no command selector or issuance option. */
export async function publishTriageReportWithBusinessJoinInTransaction(
  input: {
    journeyId: string
    targetProjectId: string
    commandId: string
    expectedStateHash: string
    idempotencyKey: string
    report: { kind: 'TEST_REPORT_ANALYSIS_REVISION'; artifactId: string; revisionId: string; contentHash: string }
  },
  tx: Prisma.TransactionClient,
  beforeReportFinalization: BeforeJourneyBusinessWrite,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const command = journeyCommandSchema.parse({
    schemaVersion: 'appraise.quality-journey/v1',
    command: 'PUBLISH_TRIAGE_REPORT',
    commandId: input.commandId,
    journeyId: input.journeyId,
    targetProjectId: input.targetProjectId,
    actor: 'RUNNER',
    expectedStateHash: input.expectedStateHash,
    idempotencyKey: input.idempotencyKey,
    inputArtifactRefs: [input.report],
    payload: { artifactRevisionId: input.report.revisionId, artifactHash: input.report.contentHash },
  })
  return submitDurableQualityJourneyCommandCore(
    command,
    tx,
    beforeReportFinalization,
    true,
    false,
    coordinatorSession,
    'TRIAGE_REPORT_PUBLICATION',
  )
}

type InternalRuntimePublicationCycle = Prisma.QualityJourneyExecutionCycleGetPayload<{
  include: { testRuns: { include: { testRun: true } }; evidenceReceipts: true }
}>

function matchesRuntimePublicationFields<T extends object>(actual: T, expected: Partial<T>) {
  return (Object.keys(expected) as Array<keyof T>).every(field => actual[field] === expected[field])
}

function assertInternalRuntimePublicationScope(journey: QualityJourney, cycle: InternalRuntimePublicationCycle) {
  if (
    !matchesRuntimePublicationFields(journey, {
      hostingMode: 'APP_SERVER_LOCAL_V1',
      status: 'ACTIVE',
      stage: 'EXECUTION',
      activeCycleId: cycle.cycleId,
    })
  )
    throw new ServiceError('Internal runtime publication requires the active sealed terminal cycle.', 'CONFLICT')
  if (
    !['COMPLETED', 'CANCELLED'].includes(cycle.status) ||
    !cycle.testRuns.length ||
    cycle.testRuns.length !== cycle.evidenceReceipts.length
  )
    throw new ServiceError('Internal runtime publication requires the active sealed terminal cycle.', 'CONFLICT')
}

function assertInternalRuntimeSealedResult(
  cycle: InternalRuntimePublicationCycle,
  binding: InternalRuntimePublicationCycle['testRuns'][number],
) {
  const invalid = () => new ServiceError('Internal runtime sealed result lineage is invalid.', 'CONFLICT')
  const receipt = cycle.evidenceReceipts.find(row => row.testRunId === binding.testRunId)
  if (!receipt) throw invalid()
  const evidence = JSON.parse(receipt.evidenceJson) as Record<string, unknown> | null
  if (!evidence) throw invalid()
  if (hash(evidence) !== receipt.receiptHash) throw invalid()
  if (hash(evidence.artifacts) !== receipt.runtimeBytesHash) throw invalid()
  const run = binding.testRun
  if (
    !matchesRuntimePublicationFields(run, {
      intent: 'QUALITY_JOURNEY',
      targetProjectId: cycle.targetProjectId,
      runId: binding.runId,
    }) ||
    !['COMPLETED', 'CANCELLED'].includes(run.status)
  )
    throw invalid()
  if (
    !matchesRuntimePublicationFields(evidence, {
      journeyId: cycle.journeyId,
      targetProjectId: cycle.targetProjectId,
      cycleId: cycle.cycleId,
      executionCycleId: cycle.id,
      testRunId: run.id,
      runId: run.runId,
      preparedCapsuleId: binding.preparedCapsuleId,
      preparedCapsulesHash: cycle.preparedCapsulesHash,
      environmentSnapshotHash: cycle.environmentSnapshotHash,
      status: run.status,
      result: run.result,
    })
  )
    throw invalid()
}

/** Fixed runtime-owned publication for disposable internal (non-E2) cycles.
 * Persisted session lineage selects a CAS fence; it never supplies worker credentials.
 * Only terminal bound TestRuns with a complete sealed receipt set can enter this child.
 */
export async function publishInternalRuntimeCycleResultInTransaction(
  executionCycleId: string,
  tx: Prisma.TransactionClient,
) {
  const cycle = await tx.qualityJourneyExecutionCycle.findUniqueOrThrow({
    where: { id: executionCycleId },
    include: { testRuns: { include: { testRun: true } }, evidenceReceipts: true },
  })
  const scope = { journeyId: cycle.journeyId, targetProjectId: cycle.targetProjectId }
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, scope)
  const journey = await readJourney(scope.journeyId, scope.targetProjectId, tx)
  assertInternalRuntimePublicationScope(journey, cycle)
  for (const binding of cycle.testRuns) assertInternalRuntimeSealedResult(cycle, binding)
  const command = journeyCommandSchema.parse({
    schemaVersion: 'appraise.quality-journey/v1',
    command: 'PUBLISH_RUN_RESULT',
    actor: 'MANAGED_RUNTIME',
    commandId: `qjc_result_${cycle.id.slice(-24)}`,
    ...scope,
    expectedStateHash: journey.stateHash,
    idempotencyKey: `execution-result:${cycle.id}`,
    inputArtifactRefs: [],
    payload: {
      testRunIds: cycle.testRuns.map(row => row.testRunId).sort(),
      evidenceReceiptIds: cycle.evidenceReceipts.map(row => row.id).sort(),
    },
  })
  return withJourneyBusinessWriteJoinInTransaction(tx, scope, undefined, beforeWrite =>
    submitDurableQualityJourneyCommandCore(
      command,
      tx,
      beforeWrite,
      true,
      false,
      undefined,
      'RUNTIME_RESULT_PUBLICATION',
    ),
  )
}

async function fenceInternalRuntimePublication(journey: QualityJourney, tx: Prisma.TransactionClient) {
  const session = journey.currentCoordinatorSessionId
    ? await tx.qualityJourneyCoordinatorSession.findUnique({ where: { id: journey.currentCoordinatorSessionId } })
    : null
  if (
    !session ||
    session.journeyId !== journey.id ||
    session.targetProjectId !== journey.targetProjectId ||
    session.hostKind !== 'APP_SERVER_LOCAL_V1' ||
    session.status !== 'ACTIVE' ||
    session.fencedAt
  )
    throw new ServiceError('Internal runtime publication requires current ownership lineage.', 'CONFLICT')
  const fenced = await tx.qualityJourney.updateMany({
    where: {
      id: journey.id,
      targetProjectId: journey.targetProjectId,
      ownershipVersion: journey.ownershipVersion,
      currentCoordinatorSessionId: session.id,
    },
    data: { ownershipVersion: { increment: 1 }, updatedAt: journey.updatedAt },
  })
  if (fenced.count !== 1) throw new ServiceError('Runtime publication ownership changed concurrently.', 'CONFLICT')
}

type InternalCommandHandling = 'ORDINARY' | 'TRIAGE_REPORT_PUBLICATION' | 'RUNTIME_RESULT_PUBLICATION'
const fixedPublicationCommands = {
  TRIAGE_REPORT_PUBLICATION: { command: 'PUBLISH_TRIAGE_REPORT', actor: 'RUNNER', label: 'Triage' },
  RUNTIME_RESULT_PUBLICATION: { command: 'PUBLISH_RUN_RESULT', actor: 'MANAGED_RUNTIME', label: 'Runtime' },
} as const

function assertFixedPublicationCommand(
  command: JourneyCommand,
  allowSpecializedCommand: boolean,
  issueEligibleWorkItems: boolean,
  handling: InternalCommandHandling,
) {
  if (handling === 'ORDINARY') return
  const expected = fixedPublicationCommands[handling]
  if (
    command.command !== expected.command ||
    command.actor !== expected.actor ||
    !allowSpecializedCommand ||
    issueEligibleWorkItems
  )
    throw new ServiceError(
      `${expected.label} publication requires its fixed internal command boundary.`,
      'UNAUTHORIZED',
    )
}

async function assertCommandReplayAuthority(
  handling: InternalCommandHandling,
  coordinatorSession: CoordinatorSessionCredentials | undefined,
  row: QualityJourney,
  tx: Prisma.TransactionClient,
) {
  if (handling === 'RUNTIME_RESULT_PUBLICATION') return fenceInternalRuntimePublication(row, tx)
  if (coordinatorSession === trustedHumanCoordinatorSession) return
  await assertCurrentCoordinatorSession(
    { ...coordinatorSession, journeyId: row.id, targetProjectId: row.targetProjectId },
    tx,
  )
}

async function assertCommandMutationAuthority(
  handling: InternalCommandHandling,
  coordinatorSession: CoordinatorSessionCredentials | undefined,
  command: JourneyCommand,
  row: QualityJourney,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  const scope = { journeyId: command.journeyId, targetProjectId: command.targetProjectId }
  if (handling === 'TRIAGE_REPORT_PUBLICATION') await beforeWrite(tx, scope)
  if (handling === 'RUNTIME_RESULT_PUBLICATION') return fenceInternalRuntimePublication(row, tx)
  await assertCoordinatorMutationSession(coordinatorSession, scope, tx)
}

async function submitDurableQualityJourneyCommandCore(
  value: unknown,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  allowSpecializedCommand: boolean,
  issueEligibleWorkItems: boolean,
  coordinatorSession: CoordinatorSessionCredentials | undefined,
  handling: InternalCommandHandling,
) {
  const command = journeyCommandSchema.parse(value)
  assertFixedPublicationCommand(command, allowSpecializedCommand, issueEligibleWorkItems, handling)
  if (
    !allowSpecializedCommand &&
    [
      'RETRY_DISCOVERY',
      'RETRY_AUTOMATION',
      'START_EXECUTION',
      'START_RERUN_CYCLE',
      'START_REMEDIATION_CYCLE',
      'PUBLISH_TRIAGE_REPORT',
      'REQUEST_REPORT_REVISION',
      'CLOSE_JOURNEY',
      'RISK_ACCEPT_AND_CLOSE',
      'PUBLISH_RUN_RESULT',
      'START_SCENARIO_DESIGN',
      'PUBLISH_SCENARIO_PORTFOLIO',
      'DECIDE_SCENARIOS',
      'REQUEST_SCENARIO_REVISION',
    ].includes(command.command)
  )
    throw new ServiceError('This Quality Journey command requires its specialized authority boundary.', 'UNAUTHORIZED')
  const row = await readJourney(command.journeyId, command.targetProjectId, tx)
  const existing = await tx.qualityJourneyCommand.findUnique({
    where: { journeyId_idempotencyKey: { journeyId: row.id, idempotencyKey: command.idempotencyKey } },
  })
  if (existing) {
    await assertCommandReplayAuthority(handling, coordinatorSession, row, tx)
    return replayCommand(command, row, existing)
  }
  await assertCommandMutationAuthority(handling, coordinatorSession, command, row, tx, beforeWrite)

  assertQualityJourneyMutable(row)
  const preconditionConflict = await runnerPreconditionConflict(command, row, tx)
  if (preconditionConflict) return preconditionConflict
  const requirementConflict = await requirementSubmissionConflict(command, row, tx)
  if (requirementConflict) return requirementConflict
  const { state, eventCount } = await loadKernelState(row, tx)
  const applied = submitQualityJourneyCommand(state, command, eventCount + 1)
  return commitAppliedCommand(command, row, applied, eventCount, tx, beforeWrite, issueEligibleWorkItems)
}

export async function ensureEligibleQualityJourneyWorkItemsWithBusinessJoinInTransaction(
  journeyId: string,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  const row = await tx.qualityJourney.findUniqueOrThrow({ where: { id: journeyId } })
  await ensureEligibleWorkItems(row, tx, beforeWrite)
}

export async function submitDurableQualityJourneyCommand(
  value: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  return client.$transaction(tx =>
    submitDurableQualityJourneyCommandInTransaction(value, tx, false, true, coordinatorSession),
  )
}

async function blockExpiredQualityJourneyWork(
  tx: Prisma.TransactionClient,
  attempt: QualityJourneyWorkAttempt,
  status: 'DISPATCH_UNRESOLVED' | 'LEASE_EXPIRED',
  completedAt: Date,
) {
  await tx.qualityJourneyWorkAttempt.update({
    where: { id: attempt.id },
    data: { status, completedAt },
  })
  await tx.qualityJourneyWorkItem.updateMany({
    where: { id: attempt.workItemId, status: { in: ['WORKER_REQUESTED', 'IN_PROGRESS'] } },
    data: { status: 'BLOCKED', version: { increment: 1 } },
  })
}

async function createAttemptBudgetBlocker(
  tx: Prisma.TransactionClient,
  row: QualityJourney,
  attempt: QualityJourneyWorkAttempt,
) {
  const authorization = await tx.qualityJourneyWorkAuthorization.findUnique({ where: { id: attempt.authorizationId! } })
  if (!authorization) return
  const authorizationAttemptCount = await tx.qualityJourneyWorkAttempt.count({
    where: { authorizationId: authorization.id },
  })
  await tx.qualityJourneyBlocker.upsert({
    where: { id: `qjb_attempt_budget_${attempt.workItemId}` },
    update: {},
    create: {
      id: `qjb_attempt_budget_${attempt.workItemId}`,
      journeyId: row.id,
      targetProjectId: row.targetProjectId,
      reasonCode: 'ATTEMPT_BUDGET_EXHAUSTED',
      summary: 'The work authorization exhausted its hard maximum attempt count.',
      evidenceJson: json({
        attemptId: attempt.id,
        attemptSequence: attempt.attempt,
        authorizationId: authorization.id,
        authorizationAttemptCount,
        maxAttempts: authorization.maxAttempts,
      }),
      responsibleActor: 'COORDINATOR',
      affectedNodeIdsJson: json([attempt.workItemId]),
      requiredResolution:
        'Start a new Quality Journey or use a future authorized re-authorization workflow; this exhausted authorization cannot be resumed.',
      safeResumeCommand: 'NONE',
    },
  })
}

async function resumeRefusedFactoryWork(row: QualityJourney, now: Date, tx: Prisma.TransactionClient) {
  const refused = await tx.qualityJourneyWorkAttempt.findMany({
    where: { workItem: { journeyId: row.id, targetProjectId: row.targetProjectId }, status: 'REFUSED' },
    include: { workItem: true, authorization: true },
  })
  const resumedAttemptIds: string[] = []
  for (const attempt of refused) {
    if (attempt.workItem.status !== 'BLOCKED' || attempt.workItem.currentAttempt !== attempt.attempt) continue
    const authorizationAttempts = attempt.authorization
      ? await tx.qualityJourneyWorkAttempt.count({ where: { authorizationId: attempt.authorization.id } })
      : 0
    if (!attempt.authorization || authorizationAttempts >= attempt.authorization.maxAttempts) {
      if (attempt.authorization) {
        await tx.qualityJourneyBlocker.updateMany({
          where: { id: `qjb_factory_refused_${attempt.id}`, status: 'ACTIVE' },
          data: {
            status: 'RESOLVED',
            resolvedAt: now,
            resolutionJson: json({ action: 'ATTEMPT_BUDGET_EXHAUSTED' }),
          },
        })
        await createAttemptBudgetBlocker(tx, row, attempt)
      }
      continue
    }
    const replaced = await tx.qualityJourneyWorkItem.updateMany({
      where: { id: attempt.workItemId, status: 'BLOCKED', currentAttempt: attempt.attempt },
      data: { status: 'REPLACEMENT_REQUESTED', version: { increment: 1 } },
    })
    if (replaced.count !== 1) continue
    await tx.qualityJourneyBlocker.updateMany({
      where: { id: `qjb_factory_refused_${attempt.id}`, status: 'ACTIVE' },
      data: {
        status: 'RESOLVED',
        resolvedAt: now,
        resolutionJson: json({ action: 'REPLACEMENT_REQUESTED', successorAttempt: attempt.attempt + 1 }),
      },
    })
    resumedAttemptIds.push(attempt.id)
  }
  return resumedAttemptIds
}

// Invert the design/discovery dependency at the application composition edge.
// The kernel owns the transaction, exact authorization, and decision to refresh;
// the design service supplies the already-reviewed recovery operation.
type DesignerRecoveryOperations = {
  discoveryRegistryState(
    revision: QualityJourneyDiscoveryRevision,
    tx: Prisma.TransactionClient,
  ): Promise<'CURRENT' | 'RUNTIME_CHANGED' | 'REGISTRY_CHANGED'>
  refreshRejectedSearchDesign(
    scope: { journeyId: string; targetProjectId: string },
    binding: CoordinatorSessionBinding,
    tx: Prisma.TransactionClient,
  ): Promise<string>
}

// Automatic replacement spends only the existing authorization. The operator can
// explicitly request a new assignment for a completed, rejected coverage check.
export async function requestQualityJourneyRejectedDesignerReplacementWithRecovery(
  input: CoordinatorSessionBinding & { attemptId: string; expectedStateHash: string; expectedFailureHash: string },
  client: PrismaClient,
  recovery: DesignerRecoveryOperations,
  requestedBy: 'AUTOMATIC_VALIDATION' | 'LOCAL_UI' = 'AUTOMATIC_VALIDATION',
) {
  return client.$transaction(tx =>
    withJourneyBusinessWriteJoinInTransaction(tx, input, input, async beforeWrite => {
      await assertCoordinatorRecoverySession(input, input, tx)
      const journey = await readJourney(input.journeyId, input.targetProjectId, tx)
      if (
        journey.hostingMode !== 'APP_SERVER_LOCAL_V1' ||
        journey.status !== 'ACTIVE' ||
        journey.stage !== 'SCENARIO_DESIGN' ||
        journey.stateHash !== input.expectedStateHash ||
        input.coordinatorPrincipalId !== `appraise-local:${input.targetProjectId}`
      )
        throw new ServiceError('Designer correction requires the current local Journey and exact state.', 'CONFLICT')
      const attempt = await tx.qualityJourneyWorkAttempt.findFirst({
        where: {
          id: input.attemptId,
          dispatchAdapterId: 'APP_SERVER_LOCAL_V1_PREPARATION_TEST_SCENARIO_DESIGNER',
          workItem: {
            journeyId: journey.id,
            targetProjectId: journey.targetProjectId,
            cycleId: journey.activeCycleId,
            role: 'TEST_SCENARIO_DESIGNER',
          },
        },
        include: { workItem: true },
      })
      if (
        !attempt?.failureJson ||
        attempt.status !== 'IN_PROGRESS' ||
        attempt.executionMode !== 'EXTERNAL_V1' ||
        attempt.externalPrincipalId !== input.coordinatorPrincipalId ||
        attempt.externalPrincipalAssurance !== 'PROJECT_CREDENTIAL_ONLY' ||
        attempt.workItem.status !== 'IN_PROGRESS' ||
        attempt.workItem.currentAttempt !== attempt.attempt ||
        !parseArray(journey.activeWorkItemIdsJson).includes(attempt.workItemId)
      )
        throw new ServiceError('The exact rejected Designer assignment is not eligible for correction.', 'CONFLICT')
      await assertCoordinatorAttemptSession({ ...input, attemptId: attempt.id }, tx)
      const failure = JSON.parse(attempt.failureJson)
      const interrupted = failure.stage === 'NATIVE_SEND' && (await canRetryInterruptedDesign(journey, attempt, tx))
      if (hash(failure) !== input.expectedFailureHash || (!interrupted && !isDesignerPreSubmissionRejection(failure)))
        throw new ServiceError(
          'A distinct Designer assignment requires proven sender cleanup and pre-submission rejection.',
          'CONFLICT',
        )
      const [acceptances, portfolios, providerRuns] = await Promise.all([
        tx.qualityJourneyExternalSubmissionAcceptance.count({ where: { attemptId: attempt.id } }),
        tx.qualityJourneyScenarioPortfolioRevision.count({ where: { submittedAttemptId: attempt.id } }),
        tx.qualityJourneyProviderRun.count({ where: { attemptId: attempt.id } }),
      ])
      if (
        acceptances ||
        portfolios ||
        providerRuns ||
        attempt.resultJson ||
        attempt.resultHash ||
        attempt.spawnRequestJson ||
        attempt.dispatchKey ||
        attempt.spawnReceiptJson ||
        !attempt.dispatchReservedAt ||
        !attempt.dispatchStartedAt
      )
        throw new ServiceError('The original Designer may have canonical or unresolved provider effects.', 'CONFLICT')
      const authorization = await readIssuedClaimAuthorization(attempt.workItem, tx)
      if (authorization.id !== attempt.authorizationId)
        throw new ServiceError('Design authorization changed after the attempt.', 'CONFLICT')
      const exhausted = await isClaimBudgetExhausted(authorization, tx)
      const coverageRetry =
        requestedBy === 'LOCAL_UI' &&
        !interrupted &&
        failure.state === 'REJECTED' &&
        failure.rejection.kind === 'SCHEMA' &&
        rejectedCoverageCheck(failure.rejection.issues)
      if (exhausted && !coverageRetry && failure.rejection.kind !== 'COVERAGE')
        throw new ServiceError('Quality Journey work has exhausted its maximum attempt budget.', 'CONFLICT')
      const readiness = getInternalScenarioAutomationReadiness('TEST_SCENARIO_DESIGNER')
      if (!readiness) throw new ServiceError('Designer readiness is unavailable.', 'CONFLICT')
      const refresh = coverageRetry && (await needsRejectedDesignRefresh(journey, tx, recovery))
      if (!refresh) await readiness(journey, attempt.workItem, tx)
      await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
      await beforeWrite(tx, input)
      if (exhausted && !coverageRetry) {
        await blockDesignerCoverageExhausted(journey, attempt, tx)
        return {
          eventId: null,
          predecessorAttemptId: attempt.id,
          successorAttempt: null,
          workItemId: attempt.workItemId,
          nativeSend: false,
        }
      }
      const changed = await tx.qualityJourneyWorkAttempt.updateMany({
        where: { id: attempt.id, status: 'IN_PROGRESS', failureJson: attempt.failureJson },
        data: { status: 'FAILED', completedAt: new Date(), dispatchReservedAt: null, dispatchStartedAt: null },
      })
      if (changed.count !== 1) throw new ServiceError('The rejected Designer changed concurrently.', 'CONFLICT')
      await tx.qualityJourneyWorkItem.update({
        where: { id: attempt.workItemId },
        data: { status: 'REPLACEMENT_REQUESTED', version: { increment: 1 } },
      })
      let successorStateHash = journey.stateHash
      if (refresh) {
        const scope = { journeyId: journey.id, targetProjectId: journey.targetProjectId }
        // Only a proven pre-submission failure may return to inspection. Preserve
        // the cycle, approved analysis, prior evidence and rejected worker history.
        await tx.qualityJourney.update({
          where: { id: journey.id },
          data: {
            stage: 'DISCOVERY',
            activeWorkItemIdsJson: '[]',
            stateHash: hashQualityJourneyState({ ...projection(journey), stage: 'DISCOVERY', activeWorkItemIds: [] }),
            version: { increment: 1 },
          },
        })
        successorStateHash = await recovery.refreshRejectedSearchDesign(scope, input, tx)
      } else if (exhausted) {
        await createWorkAuthorization(journey, attempt.workItem, tx, 1, authorization.id)
      }
      // Archive the exact original failure and dispatch timestamps before clearing only the reconciled hub occupancy.
      const sequence = (await tx.qualityJourneyEvent.count({ where: { journeyId: journey.id } })) + 1
      const eventId = `qje_designer_replacement_${hash({ attemptId: attempt.id, failureHash: input.expectedFailureHash }).slice(7, 31)}`
      await tx.qualityJourneyEvent.create({
        data: {
          id: eventId,
          journeyId: journey.id,
          targetProjectId: journey.targetProjectId,
          sequence,
          eventType: interrupted
            ? 'DESIGNER_INTERRUPTION_RETRY_REQUESTED'
            : 'DESIGNER_REJECTED_OUTPUT_REPLACEMENT_REQUESTED',
          predecessorStateHash: journey.stateHash,
          successorStateHash,
          payloadJson: json({
            schemaVersion: interrupted
              ? 'appraise.designer-interruption-retry/v1'
              : 'appraise.designer-rejected-output-replacement/v1',
            ...(interrupted ? { cleanupEvidence: 'CURSOR_ACP_WORKER_RELEASED', providerOutcome: 'UNKNOWN' } : {}),
            attemptId: attempt.id,
            assignmentId: attempt.assignmentId,
            workItemId: attempt.workItemId,
            cycleId: journey.activeCycleId,
            authorizationId: authorization.id,
            ...(coverageRetry && { requestedBy, refresh, renewed: exhausted }),
            successorAttempt: attempt.attempt + 1,
            failureJson: attempt.failureJson,
            failureHash: input.expectedFailureHash,
            dispatchReservedAt: attempt.dispatchReservedAt.toISOString(),
            dispatchStartedAt: attempt.dispatchStartedAt.toISOString(),
            senderCleanupVerified: true,
            canonicalSubmissionStarted: false,
            acceptedSubmissionCount: 0,
          }),
        },
      })
      return {
        eventId,
        predecessorAttemptId: attempt.id,
        successorAttempt: attempt.attempt + 1,
        workItemId: attempt.workItemId,
        nativeSend: false,
      }
    }),
  )
}

async function needsRejectedDesignRefresh(
  journey: QualityJourney,
  tx: Prisma.TransactionClient,
  recovery: DesignerRecoveryOperations,
) {
  const revision =
    journey.activeDiscoveryRevisionId &&
    (await tx.qualityJourneyDiscoveryRevision.findUnique({ where: { id: journey.activeDiscoveryRevisionId } }))
  if (
    !revision ||
    revision.status !== 'COMPLETED' ||
    revision.cycleId !== journey.activeCycleId ||
    journey.activeScenarioPortfolioRevisionId ||
    parseArray(journey.blockerIdsJson).length ||
    parseArray(journey.unresolvedQuestionIdsJson).length ||
    parseArray(journey.activeWorkItemIdsJson).length !== 1
  )
    throw new ServiceError('The active design scope changed. Reload before retrying.', 'CONFLICT')
  return (await recovery.discoveryRegistryState(revision, tx)) === 'RUNTIME_CHANGED'
}

async function blockDesignerCoverageExhausted(
  journey: QualityJourney,
  attempt: QualityJourneyWorkAttempt,
  tx: Prisma.TransactionClient,
) {
  const now = new Date()
  const changed = await tx.qualityJourneyWorkAttempt.updateMany({
    where: { id: attempt.id, status: 'IN_PROGRESS', failureJson: attempt.failureJson },
    data: { status: 'FAILED', completedAt: now, dispatchReservedAt: null, dispatchStartedAt: null },
  })
  if (changed.count !== 1) throw new ServiceError('The rejected Designer changed concurrently.', 'CONFLICT')
  await tx.qualityJourneyWorkItem.update({
    where: { id: attempt.workItemId },
    data: { status: 'BLOCKED', version: { increment: 1 } },
  })
  await createAttemptBudgetBlocker(tx, journey, attempt)
}

export async function resumeQualityJourney(
  input: CoordinatorSessionBinding & { journeyId: string; targetProjectId: string; now?: Date },
  client: PrismaClient = prisma,
) {
  const now = input.now ?? new Date()
  return client.$transaction(async tx => {
    return withJourneyBusinessWriteJoinInTransaction(tx, input, input, async beforeWrite => {
      await assertCoordinatorRecoverySession(input, input, tx)
      const row = await readJourney(input.journeyId, input.targetProjectId, tx)
      assertQualityJourneyRecoverable(row)
      await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
      await beforeWrite(tx, input)
      const recoveredWorkItemIds = row.status === 'PAUSED' ? [] : await recoverLegacyFactoryAuthorizations(row, tx)
      const expired = await tx.qualityJourneyWorkAttempt.findMany({
        where: {
          workItem: { journeyId: row.id },
          status: { in: ['CLAIMED', 'WORKER_REQUESTED', 'IN_PROGRESS'] },
          leaseExpiresAt: { lte: now },
        },
      })
      for (const attempt of expired) {
        const providerUncertain = await hasUnreconciledProviderEffects(
          { journeyId: row.id, targetProjectId: row.targetProjectId, attemptId: attempt.id },
          tx,
        )
        if (providerUncertain || (attempt.dispatchReservedAt && !attempt.spawnReceiptHash)) {
          await blockExpiredQualityJourneyWork(tx, attempt, 'DISPATCH_UNRESOLVED', now)
          await tx.qualityJourneyBlocker.upsert({
            where: { id: `qjb_ambiguous_dispatch_${attempt.id}` },
            update: {},
            create: {
              id: `qjb_ambiguous_dispatch_${attempt.id}`,
              journeyId: row.id,
              targetProjectId: row.targetProjectId,
              reasonCode: 'AMBIGUOUS_PROVIDER_DISPATCH',
              summary:
                'A provider dispatch may have created a worker, but no durable receipt was returned before the lease expired.',
              evidenceJson: json({
                attemptId: attempt.id,
                dispatchKey: attempt.dispatchKey,
                adapterId: attempt.dispatchAdapterId,
              }),
              responsibleActor: 'COORDINATOR',
              affectedNodeIdsJson: json([attempt.workItemId]),
              requiredResolution:
                'Reconcile the persisted adapter dispatch key with the provider before any new worker is issued.',
              safeResumeCommand: 'adapter_reconciliation_required',
            },
          })
          continue
        }
        await invalidateUnsentProviderIntents(
          { journeyId: row.id, targetProjectId: row.targetProjectId, attemptId: attempt.id },
          tx,
        )
        const authorization = attempt.authorizationId
          ? await tx.qualityJourneyWorkAuthorization.findUnique({ where: { id: attempt.authorizationId } })
          : null
        const authorizationAttempts = authorization
          ? await tx.qualityJourneyWorkAttempt.count({ where: { authorizationId: authorization.id } })
          : 0
        if (authorization && authorizationAttempts >= authorization.maxAttempts) {
          await blockExpiredQualityJourneyWork(tx, attempt, 'LEASE_EXPIRED', now)
          await createAttemptBudgetBlocker(tx, row, attempt)
          continue
        }
        await tx.qualityJourneyWorkAttempt.update({
          where: { id: attempt.id },
          data: { status: 'LEASE_EXPIRED', completedAt: now },
        })
        await tx.qualityJourneyWorkItem.updateMany({
          where: { id: attempt.workItemId, status: { in: ['WORKER_REQUESTED', 'IN_PROGRESS'] } },
          data: { status: 'REPLACEMENT_REQUESTED', version: { increment: 1 } },
        })
      }
      const resumedRefusedAttemptIds = await resumeRefusedFactoryWork(row, now, tx)
      await ensureEligibleWorkItems(row, tx, beforeWrite)
      return {
        recoveredWorkItemIds,
        expiredAttemptIds: expired.map(item => item.id),
        resumedRefusedAttemptIds,
        journey: projection(row),
      }
    })
  })
}

async function replacementArtifactProjection(
  item: QualityJourneyWorkItem,
  db: Db,
): Promise<{ inputArtifacts: AssignmentManifest['inputArtifacts']; projectionHash: string }> {
  const declared = JSON.parse(item.inputArtifactRefsJson) as AssignmentManifest['inputArtifacts']
  const advisoryInputRefs = JSON.parse(item.advisoryInputRefsJson) as AdvisoryReuseInputReference[]
  if (item.role === 'TRIAGER')
    return {
      inputArtifacts: declared,
      projectionHash: hash({ workItemId: item.id, cycleId: item.cycleId, inputArtifacts: declared, advisoryInputRefs }),
    }
  const { roleDefinition } = roleAuthority(item.role as QualityJourneyRole)
  const journey = await readJourney(item.journeyId, item.targetProjectId, db)
  const activeRevisionIds = Object.values(parseRecord(journey.activeRevisionIdsJson))
  const durable = await db.qualityJourneyArtifact.findMany({
    where: {
      journeyId: item.journeyId,
      cycleId: item.cycleId,
      kind: { in: [...roleDefinition.readableArtifacts] },
      OR: [{ revisionId: { in: activeRevisionIds } }, { revisionId: null }],
    },
    orderBy: [{ kind: 'asc' }, { artifactId: 'asc' }, { revisionId: 'asc' }],
  })
  const entries = [
    ...declared,
    ...durable.map(artifact => ({
      kind: artifact.kind,
      artifactId: artifact.artifactId,
      ...(artifact.revisionId ? { revisionId: artifact.revisionId } : {}),
      contentHash: artifact.contentHash,
    })),
  ] as AssignmentManifest['inputArtifacts']
  const inputArtifacts = Object.values(
    Object.fromEntries(
      entries.map(reference => [`${reference.kind}:${reference.artifactId}:${reference.revisionId ?? ''}`, reference]),
    ),
  ).sort((left, right) =>
    canonicalContractJson(left).localeCompare(canonicalContractJson(right)),
  ) as AssignmentManifest['inputArtifacts']
  return {
    inputArtifacts,
    projectionHash: hash({
      workItemId: item.id,
      cycleId: item.cycleId,
      activeRevisionIds,
      inputArtifacts,
      advisoryInputRefs,
    }),
  }
}

function assertClaimableAuthorization(authorization: { revokedAt: Date | null; cancelledAt: Date | null }) {
  if (authorization.revokedAt)
    throw new ServiceError('Quality Journey work authorization has been revoked.', 'UNAUTHORIZED')
  if (authorization.cancelledAt)
    throw new ServiceError('Quality Journey work authorization has been cancelled.', 'CONFLICT')
}

async function readIssuedClaimAuthorization(item: QualityJourneyWorkItem, tx: Prisma.TransactionClient) {
  const authorization = await currentWorkAuthorization(item.id, tx)
  if (!authorization)
    throw new ServiceError('Quality Journey work has no issued Factory authorization.', 'UNAUTHORIZED')
  assertClaimableAuthorization(authorization)
  return authorization
}

async function prepareAuthorizedWorkClaim(
  item: QualityJourneyWorkItem,
  authorization: QualityJourneyWorkAuthorization,
  journey: QualityJourney,
  tx: Prisma.TransactionClient,
) {
  await assertProviderReplacementSafe(
    { journeyId: journey.id, targetProjectId: journey.targetProjectId, workItemId: item.id },
    tx,
  )
  await assertClaimBudgetAvailable(authorization, tx)
  const authorizationPayload = validateFactoryAuthorization(authorization, journey, item)
  const derived = await deriveClaimInput(item, authorizationPayload, tx)
  const { inputArtifacts, projectionHash } = derived
  const inputHash =
    journey.hostingMode === 'APP_SERVER_LOCAL_V1' && item.role === 'AUTOMATOR' ? item.inputHash : derived.inputHash
  const attempt = await persistWorkClaim(item, inputHash, tx)
  return { authorizationPayload, inputArtifacts, inputHash, projectionHash, attempt }
}

async function assertClaimBudgetAvailable(
  authorization: Pick<QualityJourneyWorkAuthorization, 'id' | 'maxAttempts'>,
  tx: Prisma.TransactionClient,
) {
  if (await isClaimBudgetExhausted(authorization, tx))
    throw new ServiceError('Quality Journey work has exhausted its maximum attempt budget.', 'CONFLICT')
}

async function isClaimBudgetExhausted(
  authorization: Pick<QualityJourneyWorkAuthorization, 'id' | 'maxAttempts'>,
  tx: Prisma.TransactionClient,
) {
  const authorizationAttemptCount = await tx.qualityJourneyWorkAttempt.count({
    where: { authorizationId: authorization.id },
  })
  return authorizationAttemptCount >= authorization.maxAttempts
}

async function deriveClaimInput(item: QualityJourneyWorkItem, authorization: FactoryAuthorization, db: Db) {
  if (item.status !== 'REPLACEMENT_REQUESTED')
    return { inputArtifacts: authorization.inputArtifacts, inputHash: item.inputHash, projectionHash: null }
  const projection = await replacementArtifactProjection(item, db)
  return { ...projection, inputHash: hash({ workItemId: item.id, projectionHash: projection.projectionHash }) }
}

async function persistWorkClaim(item: QualityJourneyWorkItem, inputHash: string, tx: Prisma.TransactionClient) {
  const attempt = item.currentAttempt + 1
  const claimed = await tx.qualityJourneyWorkItem.updateMany({
    where: { id: item.id, version: item.version, status: item.status, currentAttempt: item.currentAttempt },
    data: { status: 'WORKER_REQUESTED', currentAttempt: attempt, inputHash, version: { increment: 1 } },
  })
  if (claimed.count !== 1) throw new ServiceError('Quality Journey work item was claimed concurrently.', 'CONFLICT')
  return attempt
}

async function priorWorkAttempt(item: QualityJourneyWorkItem, tx: Prisma.TransactionClient) {
  if (item.status !== 'REPLACEMENT_REQUESTED') return null
  return tx.qualityJourneyWorkAttempt.findFirst({ where: { workItemId: item.id }, orderBy: { attempt: 'desc' } })
}

function manifestForClaim(
  authorization: FactoryAuthorization,
  item: QualityJourneyWorkItem,
  attempt: { id: string; leaseId: string; leaseExpiresAt: Date; heartbeatSeconds: number },
  inputArtifacts: AssignmentManifest['inputArtifacts'],
  replacement: AssignmentManifest['replacement'],
) {
  const manifest = assignmentFromAuthorization(authorization, item, attempt, inputArtifacts)
  if (item.status !== 'REPLACEMENT_REQUESTED') return manifest
  return createReplacementAssignment(manifest, {
    assignmentId: manifest.assignmentId,
    stateHash: manifest.stateHash,
    inputHash: manifest.inputHash,
    inputArtifacts,
    lease: manifest.lease,
    idempotencyKey: manifest.idempotencyKey,
    replacement: replacement!,
  })
}

function predecessorDiagnostics(prior: QualityJourneyWorkAttempt | null, projectionHash: string | null) {
  if (!prior || !projectionHash) return null
  return {
    projectionHash,
    predecessorAttemptId: prior.id,
    diagnostics: {
      status: prior.status,
      ...(prior.completedAt ? { completedAt: prior.completedAt.toISOString() } : {}),
      ...(prior.resultHash ? { resultHash: prior.resultHash } : {}),
      ...(prior.failureJson ? { failureHash: hash(JSON.parse(prior.failureJson)) } : {}),
    },
  } satisfies NonNullable<AssignmentManifest['replacement']>
}

async function retireLegacyDiscoveryAuthority(journeyId: string, tx: Prisma.TransactionClient) {
  const legacyItems = await tx.qualityJourneyWorkItem.findMany({
    where: { journeyId, role: { in: ['SCOUT', 'RESOURCE_EXPLORER'] } },
    select: { id: true },
  })
  const legacyIds = legacyItems.map(item => item.id)
  if (!legacyIds.length) return
  const retiredAt = new Date()
  await tx.qualityJourneyWorkAttempt.updateMany({
    where: {
      workItemId: { in: legacyIds },
      status: { notIn: ['COMPLETED', 'CANCELLED', 'REFUSED', 'FAILED', 'EXPIRED'] },
    },
    data: {
      status: 'CANCELLED',
      cancelledAt: retiredAt,
      cancelledBy: 'RUNNER',
      cancellationReason: 'Superseded by the Phase 4 discovery control-plane upgrade.',
    },
  })
  await tx.qualityJourneyWorkAuthorization.updateMany({
    where: { workItemId: { in: legacyIds }, revokedAt: null },
    data: {
      revokedAt: retiredAt,
      revokedBy: 'RUNNER',
      revocationReason: 'Superseded by the Phase 4 discovery control-plane upgrade.',
    },
  })
  await tx.qualityJourneyWorkItem.updateMany({
    where: { id: { in: legacyIds }, status: { not: 'COMPLETED' } },
    data: { status: 'SUPERSEDED', version: { increment: 1 } },
  })
}

async function upgradeLegacyDiscoveryOnClaim(
  journey: QualityJourney,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  if (journey.stage !== 'DISCOVERY' || journey.activeDiscoveryRevisionId) return journey
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, {
    journeyId: journey.id,
    targetProjectId: journey.targetProjectId,
  })
  await beforeWrite(tx, { journeyId: journey.id, targetProjectId: journey.targetProjectId })
  await retireLegacyDiscoveryAuthority(journey.id, tx)
  const bootstrap = getQualityJourneyDiscoveryBootstrap()
  if (!bootstrap) throw new ServiceError('Quality Journey discovery bootstrap is unavailable.', 'CONFLICT')
  await bootstrap({ journeyId: journey.id, targetProjectId: journey.targetProjectId }, tx, beforeWrite)
  return readJourney(journey.id, journey.targetProjectId, tx)
}

type WorkClaimInput = CoordinatorSessionBinding & {
  journeyId: string
  targetProjectId: string
  role: QualityJourneyRole
  leaseSeconds?: number
}

async function findClaimableWorkItem(journey: QualityJourney, input: WorkClaimInput, tx: Prisma.TransactionClient) {
  const activeTriagerScope =
    input.role === 'TRIAGER'
      ? { cycleId: journey.activeCycleId, id: { in: parseArray(journey.activeWorkItemIdsJson) } }
      : {}
  return tx.qualityJourneyWorkItem.findFirst({
    where: {
      journeyId: journey.id,
      role: input.role,
      status: { in: ['ELIGIBLE', 'REPLACEMENT_REQUESTED'] },
      ...activeTriagerScope,
    },
    orderBy: { createdAt: 'asc' },
  })
}

async function assertSpecializedTriagerClaim(
  item: Pick<QualityJourneyWorkItem, 'id' | 'role' | 'cycleId'>,
  journey: QualityJourney,
  tx: Prisma.TransactionClient,
) {
  if (item.role !== 'TRIAGER') return
  const assignment = await tx.qualityJourneyTriageAssignment.findUnique({ where: { workItemId: item.id } })
  if (journey.stage !== 'TRIAGE' || item.cycleId !== journey.activeCycleId || !assignment)
    throw new ServiceError(
      'Triager requires a specialized sealed-evidence assignment for the active cycle.',
      'UNAUTHORIZED',
    )
}

async function readClaimableJourney(
  input: Pick<CoordinatorSessionBinding, 'journeyId' | 'targetProjectId'>,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  const persistedJourney = await readJourney(input.journeyId, input.targetProjectId, tx)
  assertQualityJourneyMutable(persistedJourney)
  // Upgrade pre-Phase-4 Discovery source authority before issuing assignments.
  const journey = await upgradeLegacyDiscoveryOnClaim(persistedJourney, tx, beforeWrite)
  await ensureEligibleWorkItems(journey, tx, beforeWrite)
  return journey
}

export async function claimQualityJourneyWork(input: WorkClaimInput, client: PrismaClient = prisma) {
  const leaseSeconds = Math.min(Math.max(input.leaseSeconds ?? 120, 30), 900)
  return client.$transaction(async tx => {
    return withJourneyBusinessWriteJoinInTransaction(tx, input, input, async beforeWrite => {
      await assertCoordinatorMutationSession(input, input, tx)
      const journey = await readClaimableJourney(input, tx, beforeWrite)
      const item = await findClaimableWorkItem(journey, input, tx)
      if (!item) throw new ServiceError('No eligible Quality Journey work item is available.', 'CONFLICT')
      if (isInternalDiscoveryRole(journey, item.role))
        throw new ServiceError('Internal Discovery work requires versioned admission.', 'UNAUTHORIZED')
      if (
        journey.hostingMode === 'APP_SERVER_LOCAL_V1' &&
        ['TEST_SCENARIO_DESIGNER', 'AUTOMATOR', 'TRIAGER'].includes(item.role)
      )
        throw new ServiceError(
          'Internal Scenario, Automation and Triager work requires versioned admission.',
          'UNAUTHORIZED',
        )
      await assertSpecializedTriagerClaim(item, journey, tx)
      const authorization = await readIssuedClaimAuthorization(item, tx)
      const { authorizationPayload, inputArtifacts, inputHash, projectionHash, attempt } =
        await prepareAuthorizedWorkClaim(item, authorization, journey, tx)
      const ownerToken = randomUUID()
      const leaseId = `qjl_${randomUUID()}`
      const leaseExpiresAt = new Date(Date.now() + leaseSeconds * 1000)
      const attemptId = `qja_${randomUUID()}`
      const prior = await priorWorkAttempt(item, tx)
      const replacement = predecessorDiagnostics(prior, projectionHash)
      const heartbeatSeconds = Math.max(10, Math.floor(leaseSeconds / 3))
      const claimedItem = { ...item, inputHash }
      const manifest = manifestForClaim(
        authorizationPayload,
        claimedItem,
        { id: attemptId, leaseId, leaseExpiresAt, heartbeatSeconds },
        inputArtifacts,
        replacement ?? undefined,
      )
      const spawnRequest = createWorkerSpawnRequest({
        requestId: `qjsr_${randomUUID()}`,
        attemptId,
        manifest,
      })
      await beforeWrite(tx, input)
      const workAttempt = await tx.qualityJourneyWorkAttempt.create({
        data: {
          id: attemptId,
          workItemId: item.id,
          attempt,
          status: 'WORKER_REQUESTED',
          leaseId,
          ownerTokenHash: tokenHash(ownerToken),
          leaseExpiresAt,
          heartbeatSeconds,
          authorizationId: authorization.id,
          assignmentId: manifest.assignmentId,
          assignmentJson: json(manifest),
          assignmentHash: hash(manifest),
          spawnRequestId: spawnRequest.requestId,
          spawnRequestJson: json(spawnRequest),
          spawnRequestHash: hash(spawnRequest),
          dispatchKey: `qjd_${createHash('sha256').update(attemptId).digest('hex').slice(0, 24)}`,
          replacesAttemptId: prior?.id,
          replacementProjectionHash: replacement?.projectionHash,
          predecessorDiagnosticsJson: replacement ? json(replacement.diagnostics) : null,
        },
      })
      await bindCoordinatorAttemptSession({ ...input, attemptId: workAttempt.id }, tx)
      return {
        workItem: { ...claimedItem, status: 'WORKER_REQUESTED' as const, currentAttempt: attempt },
        attempt: workAttempt,
        assignment: manifest,
        spawnRequest,
        ownerToken,
      }
    })
  })
}

export type ExternalQualityJourneyWorkClaimInput = CoordinatorSessionBinding & {
  journeyId: string
  targetProjectId: string
  role: QualityJourneyRole
  principal: ExternalAnalyzerProjectPrincipal
  assignmentSecret: string
  idempotencyKey: string
  leaseSeconds?: number
}

function assertExternalAssignmentSecretShape(assignmentSecret: string) {
  if (Buffer.byteLength(assignmentSecret, 'utf8') < 32 || assignmentSecret.length > 2_000)
    throw new ServiceError('External assignment secret must contain at least 32 bytes.', 'VALIDATION')
}

function externalClaimRequestInput(input: ExternalQualityJourneyWorkClaimInput, leaseSeconds: number) {
  return {
    schemaVersion: 'appraise.quality-journey-external-claim-request/v1' as const,
    operation: 'CLAIM' as const,
    protocol: externalAnalyzerAdmissionProtocol,
    journeyId: input.journeyId,
    targetProjectId: input.targetProjectId,
    role: input.role,
    principal: input.principal,
    assignmentSecretVerifier: externalAssignmentSecretHash(input.assignmentSecret),
    idempotencyKey: input.idempotencyKey,
    leaseSeconds,
    ...(input.coordinatorSessionId ? { coordinatorSessionId: input.coordinatorSessionId } : {}),
    ...(input.coordinatorHandoffId ? { coordinatorHandoffId: input.coordinatorHandoffId } : {}),
    ...(input.coordinatorGeneration ? { coordinatorGeneration: input.coordinatorGeneration } : {}),
  }
}

function verifiedExternalClaimReceipt(receipt: {
  receiptJson: string
  receiptHash: string
  requestJson: string
  requestHash: string
}) {
  const request = JSON.parse(receipt.requestJson)
  const value = JSON.parse(receipt.receiptJson)
  if (receipt.requestHash !== hash(request) || receipt.receiptHash !== hash(value))
    throw new ServiceError('External work claim receipt lineage is invalid.', 'UNAUTHORIZED')
  return { request, receipt: value }
}

function externalClaimOutcome(
  claim: { receiptJson: string; receiptHash: string; requestJson: string; requestHash: string },
  attempt: QualityJourneyWorkAttempt,
  replayed: boolean,
) {
  const { receipt } = verifiedExternalClaimReceipt(claim)
  if (
    !attempt.assignmentJson ||
    !attempt.assignmentHash ||
    attempt.assignmentHash !== hash(JSON.parse(attempt.assignmentJson))
  )
    throw new ServiceError('External work assignment lineage is invalid.', 'UNAUTHORIZED')
  return {
    replayed,
    workItem: receipt.workItem,
    attempt,
    assignment: JSON.parse(attempt.assignmentJson),
    receipt,
    assignmentGeneration: attempt.assignmentGeneration,
    executionMode: externalAnalyzerAdmissionProtocol,
  }
}

/**
 * The external path is deliberately separate from managed Factory claims. It
 * reuses the graph-owned eligibility, authorization, and compare-and-swap
 * machinery, but accepts no Factory spawn receipt and records no host claim.
 */
export async function claimExternalQualityJourneyWork(
  input: ExternalQualityJourneyWorkClaimInput,
  client: PrismaClient = prisma,
  worker?: AppManagedWorkerReservation,
) {
  return claimExternalWork(input, client, undefined, worker)
}

/** Trusted bounded scheduler entry: exact work is compared before any role selection or claim CAS. */
export async function claimExternalQualityJourneyAnalysisFollowup(
  input: ExternalQualityJourneyWorkClaimInput & { expected: AnalysisFollowupExpectedWork },
  client: PrismaClient = prisma,
  worker?: AppManagedWorkerReservation,
) {
  if (input.role !== 'REQUIREMENT_ANALYZER')
    throw new ServiceError('Analysis follow-up requires the Analyzer role.', 'UNAUTHORIZED')
  const expected = analysisFollowupExpectedWorkSchema.parse(input.expected)
  return claimExternalWork(input, client, expected, worker)
}

function assertExpectedAnalysisClaimStage(
  journey: QualityJourney,
  item: QualityJourneyWorkItem | null,
): asserts item is QualityJourneyWorkItem {
  if (
    !item ||
    journey.hostingMode !== 'APP_SERVER_LOCAL_V1' ||
    journey.stage !== 'ANALYSIS' ||
    parseArray(journey.unresolvedQuestionIdsJson).length ||
    parseArray(journey.blockerIdsJson).length
  )
    throw new ServiceError('Expected Analysis follow-up work identity is stale.', 'CONFLICT')
}
function assertExpectedAnalysisClaimItem(
  input: ExternalQualityJourneyWorkClaimInput,
  expected: AnalysisFollowupExpectedWork,
  journey: QualityJourney,
  item: QualityJourneyWorkItem,
) {
  if (
    item.journeyId !== journey.id ||
    item.targetProjectId !== journey.targetProjectId ||
    item.role !== input.role ||
    item.status !== 'ELIGIBLE' ||
    item.cycleId !== journey.activeCycleId ||
    item.cycleId !== expected.cycleId ||
    item.version !== expected.version ||
    item.inputHash !== expected.inputHash
  )
    throw new ServiceError('Expected Analysis follow-up work identity is stale.', 'CONFLICT')
}
async function readExpectedAnalysisClaimWork(
  input: ExternalQualityJourneyWorkClaimInput,
  expected: AnalysisFollowupExpectedWork,
  tx: Prisma.TransactionClient,
) {
  const journey = await readJourney(input.journeyId, input.targetProjectId, tx)
  assertQualityJourneyMutable(journey)
  const item = await tx.qualityJourneyWorkItem.findUnique({ where: { id: expected.workItemId } })
  assertExpectedAnalysisClaimStage(journey, item)
  assertExpectedAnalysisClaimItem(input, expected, journey, item)
  return { journey, item }
}
function isInternalDiscoveryRole(
  journey: QualityJourney,
  role: QualityJourneyRole,
): role is 'SCOUT' | 'RESOURCE_EXPLORER' {
  return journey.hostingMode === 'APP_SERVER_LOCAL_V1' && (role === 'SCOUT' || role === 'RESOURCE_EXPLORER')
}

async function assertInternalAssignmentReady(
  journey: QualityJourney,
  item: QualityJourneyWorkItem,
  tx: Prisma.TransactionClient,
) {
  if (journey.hostingMode !== 'APP_SERVER_LOCAL_V1') return
  if (item.role === 'TRIAGER') {
    const assertReady = getInternalTriagerReadiness()
    if (!assertReady) throw new ServiceError('Internal Triager readiness is unavailable.', 'CONFLICT')
    await assertReady(journey, item, tx)
    return
  }
  if (item.role === 'TEST_SCENARIO_DESIGNER' || item.role === 'AUTOMATOR') {
    const assertReady = getInternalScenarioAutomationReadiness(item.role)
    if (!assertReady) throw new ServiceError('Internal Scenario or Automation readiness is unavailable.', 'CONFLICT')
    await assertReady(journey, item, tx)
    return
  }
  if (!isInternalDiscoveryRole(journey, item.role)) return
  const assertReady = getInternalDiscoveryReadiness()
  if (!assertReady) throw new ServiceError('Internal Discovery readiness is unavailable.', 'CONFLICT')
  await assertReady(journey, { ...item, role: item.role }, tx)
}

async function readExternalClaimWork(
  input: ExternalQualityJourneyWorkClaimInput,
  expected: AnalysisFollowupExpectedWork | undefined,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  if (expected) return readExpectedAnalysisClaimWork(input, expected, tx)
  const journey = await readClaimableJourney(input, tx, beforeWrite)
  const item = await findClaimableWorkItem(
    journey,
    { journeyId: input.journeyId, targetProjectId: input.targetProjectId, role: input.role },
    tx,
  )
  if (!item) throw new ServiceError('No eligible external Quality Journey work item is available.', 'CONFLICT')
  await assertInternalAssignmentReady(journey, item, tx)
  return { journey, item }
}

async function assertAnalysisClaimHubQuiescent(tx: Prisma.TransactionClient) {
  // Fresh internal claims cannot consume an attempt behind a globally
  // occupied slot or historical unrecorded dispatch. M04 repeats this guard.
  const slot = await tx.qualityJourneyProviderSlot.findUnique({ where: { id: 'HUB' } })
  if (slot?.intentId || slot?.providerRunId)
    throw new ServiceError('Provider hub requires physical reconciliation before Analysis claim.', 'CONFLICT')
  await assertHistoricalHubQuiescent(tx)
}

async function assertCurrentAnalysisFollowupClaim(
  input: ExternalQualityJourneyWorkClaimInput,
  expected: AnalysisFollowupExpectedWork,
  item: QualityJourneyWorkItem,
  authorization: QualityJourneyWorkAuthorization,
  tx: Prisma.TransactionClient,
  worker?: AppManagedWorkerReservation,
) {
  if (authorization.id !== expected.authorizationId)
    throw new ServiceError('Analysis follow-up authorization is stale.', 'CONFLICT')
  const issuance = await readQualityJourneyAnalysisFollowupIssuanceInTransaction(
    { ...input, workItemId: item.id, authorizationId: authorization.id },
    tx,
  )
  const snapshot = await readQualityJourneyAnalysisFollowupInTransaction(input, tx)
  if (
    !snapshot?.ready ||
    issuance.causeHash !== expected.causeHash ||
    issuance.inputHash !== item.inputHash ||
    snapshot.inputHash !== issuance.inputHash
  )
    throw new ServiceError('Analysis follow-up canonical inputs changed.', 'CONFLICT')
  assertAnalysisFollowupAttemptBudget(await readAnalysisFollowupAttemptBudget(item, authorization, tx))
  if (!worker) await assertAnalysisClaimHubQuiescent(tx)
}

async function claimExternalWork(
  input: ExternalQualityJourneyWorkClaimInput,
  client: PrismaClient,
  expected?: AnalysisFollowupExpectedWork,
  worker?: AppManagedWorkerReservation,
) {
  const leaseSeconds = Math.min(Math.max(input.leaseSeconds ?? 120, 30), 900)
  if (input.principal.assurance !== 'PROJECT_CREDENTIAL_ONLY')
    throw new ServiceError('External Analyzer principal assurance is invalid.', 'UNAUTHORIZED')
  assertExternalAssignmentSecretShape(input.assignmentSecret)
  if (!input.idempotencyKey || input.idempotencyKey.length > 200)
    throw new ServiceError('External work claim idempotency key is invalid.', 'VALIDATION')
  const requestInput = {
    ...externalClaimRequestInput(input, leaseSeconds),
    ...(expected ? { expectedAnalysisFollowup: expected } : {}),
  }
  return client.$transaction(async tx => {
    return withJourneyBusinessWriteJoinInTransaction(tx, input, input, async beforeWrite => {
      await worker?.assertSetup(tx)
      const existing = await tx.qualityJourneyExternalWorkClaimReceipt.findUnique({
        where: {
          journeyId_targetProjectId_principalId_protocol_idempotencyKey: {
            journeyId: input.journeyId,
            targetProjectId: input.targetProjectId,
            principalId: input.principal.principalId,
            protocol: externalAnalyzerAdmissionProtocol,
            idempotencyKey: input.idempotencyKey,
          },
        },
      })
      if (existing) {
        const attempt = await tx.qualityJourneyWorkAttempt.findUnique({ where: { id: existing.attemptId } })
        if (!attempt) throw new ServiceError('External work claim attempt lineage is unavailable.', 'UNAUTHORIZED')
        // Authenticate before comparing or disclosing a durable prior outcome.
        assertExternalAnalyzerAttemptPrincipal(attempt, input.principal, input.assignmentSecret)
        const { request } = verifiedExternalClaimReceipt(existing)
        if (hash(request.input) !== hash(requestInput))
          throw new ServiceError('External work claim idempotency key was reused with different input.', 'CONFLICT')
        return externalClaimOutcome(existing, attempt, true)
      }
      await assertCoordinatorMutationSession(input, input, tx)
      assertExternalCoordinatorPrincipal(input)
      const { journey, item } = await readExternalClaimWork(input, expected, tx, beforeWrite)
      await assertSpecializedTriagerClaim(item, journey, tx)
      const authorization = await readIssuedClaimAuthorization(item, tx)
      if (expected) await assertCurrentAnalysisFollowupClaim(input, expected, item, authorization, tx, worker)
      if (
        authorization.externalAdmissionProtocol &&
        (authorization.externalAdmissionProtocol !== externalAnalyzerAdmissionProtocol ||
          authorization.externalPrincipalId !== input.principal.principalId ||
          authorization.externalPrincipalAssurance !== input.principal.assurance)
      )
        throw new ServiceError('External Analyzer authorization is bound to another principal.', 'UNAUTHORIZED')
      await beforeWrite(tx, input)
      const optedIn = await tx.qualityJourneyWorkAuthorization.updateMany({
        where: {
          id: authorization.id,
          OR: [
            { externalAdmissionProtocol: null },
            {
              externalAdmissionProtocol: externalAnalyzerAdmissionProtocol,
              externalPrincipalId: input.principal.principalId,
              externalPrincipalAssurance: input.principal.assurance,
            },
          ],
        },
        data: {
          externalAdmissionProtocol: externalAnalyzerAdmissionProtocol,
          externalPrincipalId: input.principal.principalId,
          externalPrincipalAssurance: input.principal.assurance,
          externalOptInRequestHash: hash({ protocol: externalAnalyzerAdmissionProtocol, principal: input.principal }),
          externalOptedInAt: new Date(),
        },
      })
      if (optedIn.count !== 1)
        throw new ServiceError('External Analyzer authorization changed concurrently.', 'CONFLICT')
      const { authorizationPayload, inputArtifacts, inputHash, projectionHash, attempt } =
        await prepareAuthorizedWorkClaim(item, authorization, journey, tx)
      const leaseId = `qjl_${randomUUID()}`
      const leaseExpiresAt = new Date(Date.now() + leaseSeconds * 1000)
      const attemptId = `qja_${randomUUID()}`
      const prior = await priorWorkAttempt(item, tx)
      const replacement = predecessorDiagnostics(prior, projectionHash)
      const heartbeatSeconds = Math.max(10, Math.floor(leaseSeconds / 3))
      const claimedItem = { ...item, inputHash }
      const manifest = manifestForClaim(
        authorizationPayload,
        claimedItem,
        { id: attemptId, leaseId, leaseExpiresAt, heartbeatSeconds },
        inputArtifacts,
        replacement ?? undefined,
      )
      const workAttempt = await tx.qualityJourneyWorkAttempt.create({
        data: {
          id: attemptId,
          workItemId: item.id,
          attempt,
          status: 'WORKER_REQUESTED',
          leaseId,
          ownerTokenHash: externalAssignmentSecretHash(input.assignmentSecret),
          executionMode: externalAnalyzerAdmissionProtocol,
          externalPrincipalId: input.principal.principalId,
          externalPrincipalAssurance: input.principal.assurance,
          assignmentGeneration: 1,
          leaseExpiresAt,
          heartbeatSeconds,
          authorizationId: authorization.id,
          assignmentId: manifest.assignmentId,
          assignmentJson: json(manifest),
          assignmentHash: hash(manifest),
          replacesAttemptId: prior?.id,
          replacementProjectionHash: replacement?.projectionHash,
          predecessorDiagnosticsJson: replacement ? json(replacement.diagnostics) : null,
        },
      })
      await bindCoordinatorAttemptSession({ ...input, attemptId: workAttempt.id }, tx)
      const receipt = {
        schemaVersion: 'appraise.quality-journey-external-claim-receipt/v1' as const,
        claimId: `qjec_${randomUUID()}`,
        protocol: externalAnalyzerAdmissionProtocol,
        journeyId: journey.id,
        targetProjectId: journey.targetProjectId,
        role: item.role,
        workItem: { ...claimedItem, status: 'WORKER_REQUESTED' as const, currentAttempt: attempt },
        attemptId: workAttempt.id,
        authorizationId: authorization.id,
        authorizationHash: authorization.authorizationHash,
        assignmentId: manifest.assignmentId,
        assignmentGeneration: workAttempt.assignmentGeneration,
        assignmentHash: hash(manifest),
        inputHash,
        leaseId,
        leaseExpiresAt: leaseExpiresAt.toISOString(),
        leaseRequestSeconds: leaseSeconds,
        principal: input.principal,
        hostIsolation: 'NOT_ATTESTED' as const,
      }
      const request = {
        schemaVersion: 'appraise.quality-journey-external-claim/v1' as const,
        input: requestInput,
        binding: {
          journeyId: journey.id,
          targetProjectId: journey.targetProjectId,
          workItemId: item.id,
          role: item.role,
          authorizationId: authorization.id,
          authorizationHash: authorization.authorizationHash,
          assignmentId: manifest.assignmentId,
          assignmentGeneration: workAttempt.assignmentGeneration,
          leaseId,
          leaseExpiresAt: leaseExpiresAt.toISOString(),
          inputHash,
        },
      }
      const claim = await tx.qualityJourneyExternalWorkClaimReceipt.create({
        data: {
          id: receipt.claimId,
          journeyId: journey.id,
          targetProjectId: journey.targetProjectId,
          workItemId: item.id,
          attemptId: workAttempt.id,
          authorizationId: authorization.id,
          protocol: externalAnalyzerAdmissionProtocol,
          role: item.role,
          principalId: input.principal.principalId,
          principalAssurance: input.principal.assurance,
          assignmentSecretVerifier: externalAssignmentSecretHash(input.assignmentSecret),
          assignmentGeneration: workAttempt.assignmentGeneration,
          leaseId,
          leaseRequestSeconds: leaseSeconds,
          idempotencyKey: input.idempotencyKey,
          requestJson: json(request),
          requestHash: hash(request),
          receiptJson: json(receipt),
          receiptHash: hash(receipt),
        },
      })
      return externalClaimOutcome(claim, workAttempt, false)
    })
  })
}

/** Compatibility adapter for the retained Analyzer-only operation name. */
export type ExternalAnalyzerClaimInput = Omit<ExternalQualityJourneyWorkClaimInput, 'role'>

export async function claimExternalQualityJourneyAnalyzer(
  input: ExternalAnalyzerClaimInput,
  client: PrismaClient = prisma,
) {
  const result = await claimExternalQualityJourneyWork({ ...input, role: 'REQUIREMENT_ANALYZER' }, client)
  return { ...result, assignmentSecret: input.assignmentSecret }
}

export type ExternalQualityJourneyWorkAdmissionInput = CoordinatorSessionBinding & {
  journeyId: string
  targetProjectId: string
  role: QualityJourneyRole
  workItemId: string
  attemptId: string
  assignmentId: string
  assignmentGeneration: number
  leaseId: string
  assignmentSecret: string
  idempotencyKey: string
  principal: ExternalAnalyzerProjectPrincipal
}

function externalAdmissionRequest(input: ExternalQualityJourneyWorkAdmissionInput) {
  return {
    schemaVersion: 'appraise.quality-journey-external-admission-request/v1' as const,
    operation: 'ADMIT' as const,
    protocol: externalAnalyzerAdmissionProtocol,
    journeyId: input.journeyId,
    targetProjectId: input.targetProjectId,
    role: input.role,
    workItemId: input.workItemId,
    attemptId: input.attemptId,
    assignmentId: input.assignmentId,
    assignmentGeneration: input.assignmentGeneration,
    leaseId: input.leaseId,
    assignmentSecretVerifier: externalAssignmentSecretHash(input.assignmentSecret),
    idempotencyKey: input.idempotencyKey,
    principal: input.principal,
    ...(input.coordinatorSessionId ? { coordinatorSessionId: input.coordinatorSessionId } : {}),
    ...(input.coordinatorHandoffId ? { coordinatorHandoffId: input.coordinatorHandoffId } : {}),
    ...(input.coordinatorGeneration ? { coordinatorGeneration: input.coordinatorGeneration } : {}),
  }
}

export function assertExternalAnalyzerAttemptPrincipal(
  attempt: QualityJourneyWorkAttempt,
  principal: ExternalAnalyzerProjectPrincipal,
  assignmentSecret: string,
) {
  if (
    attempt.executionMode !== externalAnalyzerAdmissionProtocol ||
    attempt.externalPrincipalId !== principal.principalId ||
    attempt.externalPrincipalAssurance !== principal.assurance ||
    !tokenHashMatches(attempt.ownerTokenHash, externalAssignmentSecretHash(assignmentSecret))
  )
    throw new ServiceError('External Analyzer assignment authority is invalid.', 'UNAUTHORIZED')
}

/** Atomically records Appraise admission only. It makes no statement about the
 * host process, its context, its tools, or its isolation. */
function replayExternalAdmission(attempt: QualityJourneyWorkAttempt, requestHash: string) {
  if (!attempt.externalAdmissionJson) return null
  if (attempt.externalAdmissionRequestHash !== requestHash)
    throw new ServiceError('External Analyzer admission idempotency key was reused with different input.', 'CONFLICT')
  if (
    !attempt.externalAdmissionHash ||
    !attempt.externalAdmissionRequestJson ||
    attempt.externalAdmissionHash !== hash(JSON.parse(attempt.externalAdmissionJson)) ||
    attempt.externalAdmissionRequestHash !== hash(JSON.parse(attempt.externalAdmissionRequestJson))
  )
    throw new ServiceError('External Analyzer admission receipt lineage is invalid.', 'UNAUTHORIZED')
  return { replayed: true, receipt: JSON.parse(attempt.externalAdmissionJson) }
}

function assertExternalAdmissionCurrent(item: QualityJourneyWorkItem, attempt: QualityJourneyWorkAttempt) {
  if (
    attempt.leaseExpiresAt <= new Date() ||
    item.currentAttempt !== attempt.attempt ||
    item.status !== 'WORKER_REQUESTED'
  )
    throw new ServiceError('External Analyzer admission is stale.', 'CONFLICT')
}

export async function admitExternalQualityJourneyWork(
  input: ExternalQualityJourneyWorkAdmissionInput,
  client: PrismaClient = prisma,
) {
  if (input.principal.assurance !== 'PROJECT_CREDENTIAL_ONLY')
    throw new ServiceError('External Analyzer principal assurance is invalid.', 'UNAUTHORIZED')
  assertExternalAssignmentSecretShape(input.assignmentSecret)
  if (!input.idempotencyKey || input.idempotencyKey.length > 200)
    throw new ServiceError('External work admission idempotency key is invalid.', 'VALIDATION')
  const request = externalAdmissionRequest(input)
  const requestHash = hash(request)
  return client.$transaction(async tx => {
    return withJourneyBusinessWriteJoinInTransaction(tx, input, input, async beforeWrite => {
      const item = await readScopedWorkItem(input, tx)
      if (item.role !== input.role)
        throw new ServiceError('External work admission role does not match its assignment.', 'CONFLICT')
      const attempt = await tx.qualityJourneyWorkAttempt.findUnique({ where: { id: input.attemptId } })
      if (!attempt || attempt.workItemId !== item.id || attempt.leaseId !== input.leaseId)
        throw new ServiceError('External Analyzer admission does not bind a current work attempt.', 'UNAUTHORIZED')
      assertExternalAnalyzerAttemptPrincipal(attempt, input.principal, input.assignmentSecret)
      if (attempt.assignmentId !== input.assignmentId || attempt.assignmentGeneration !== input.assignmentGeneration)
        throw new ServiceError('External Analyzer admission generation is stale.', 'CONFLICT')
      const replay = replayExternalAdmission(attempt, requestHash)
      if (replay) return replay
      await assertCoordinatorMutationSession(input, input, tx)
      await assertCoordinatorAttemptSession({ ...input, attemptId: attempt.id }, tx)
      assertExternalCoordinatorPrincipal(input)
      const journey = await readJourney(input.journeyId, input.targetProjectId, tx)
      assertQualityJourneyMutable(journey)
      await assertInternalAssignmentReady(journey, item, tx)
      const authorization = await readAttemptAuthorization(attempt, tx)
      assertFactoryAuthorityCurrent(item, authorization)
      assertExternalAuthorizationPrincipal(
        authorization,
        input.principal,
        'External Analyzer authorization is not current for this principal.',
      )
      assertExternalAdmissionCurrent(item, attempt)
      const receipt = {
        schemaVersion: 'appraise.quality-journey-external-admission/v1' as const,
        admissionId: `qjea_${randomUUID()}`,
        protocol: externalAnalyzerAdmissionProtocol,
        assignmentId: input.assignmentId,
        assignmentGeneration: input.assignmentGeneration,
        attemptId: attempt.id,
        workItemId: item.id,
        journeyId: input.journeyId,
        targetProjectId: input.targetProjectId,
        role: item.role,
        principal: input.principal,
        authorizationId: authorization.id,
        authorizationHash: authorization.authorizationHash,
        inputHash: item.inputHash,
        leaseId: attempt.leaseId,
        hostIsolation: 'NOT_ATTESTED' as const,
        admittedAt: new Date().toISOString(),
      }
      await beforeWrite(tx, input)
      const admitted = await tx.qualityJourneyWorkAttempt.updateMany({
        where: { id: attempt.id, status: 'WORKER_REQUESTED', externalAdmissionId: null },
        data: {
          status: 'IN_PROGRESS',
          externalAdmissionId: receipt.admissionId,
          externalAdmissionJson: json(receipt),
          externalAdmissionHash: hash(receipt),
          externalAdmissionRequestJson: json(request),
          externalAdmissionRequestHash: requestHash,
          externalAdmittedAt: new Date(),
        },
      })
      if (admitted.count !== 1) throw new ServiceError('External Analyzer admission changed concurrently.', 'CONFLICT')
      const started = await tx.qualityJourneyWorkItem.updateMany({
        where: { id: item.id, version: item.version, currentAttempt: attempt.attempt, status: 'WORKER_REQUESTED' },
        data: { status: 'IN_PROGRESS', version: { increment: 1 } },
      })
      if (started.count !== 1) throw new ServiceError('External Analyzer admission changed concurrently.', 'CONFLICT')
      return { replayed: false, receipt }
    })
  })
}

/** Compatibility adapter for the retained Analyzer-only operation name. */
export type ExternalAnalyzerAdmissionInput = Omit<ExternalQualityJourneyWorkAdmissionInput, 'role'>

export async function admitExternalQualityJourneyAnalyzer(
  input: ExternalAnalyzerAdmissionInput,
  client: PrismaClient = prisma,
) {
  return admitExternalQualityJourneyWork({ ...input, role: 'REQUIREMENT_ANALYZER' }, client)
}

export type WorkCompletionInput = CoordinatorSessionBinding & {
  journeyId: string
  targetProjectId: string
  workItemId: string
  leaseId: string
  ownerToken: string
  result: unknown
}
type WorkerResult = ReturnType<typeof workerResultEnvelopeSchema.parse>

type WorkLeaseInput = Omit<WorkCompletionInput, 'result'>
type WorkSpawnReceiptInput = WorkLeaseInput & { receipt: unknown }

function assertLeaseAuthority(
  input: Pick<WorkCompletionInput, 'ownerToken'>,
  item: QualityJourneyWorkItem,
  attempt: QualityJourneyWorkAttempt | null,
) {
  const candidateHash =
    attempt?.executionMode === externalAnalyzerAdmissionProtocol
      ? externalAssignmentSecretHash(input.ownerToken)
      : tokenHash(input.ownerToken)
  if (!attempt || attempt.workItemId !== item.id || !tokenHashMatches(attempt.ownerTokenHash, candidateHash))
    throw new ServiceError('Quality Journey lease authority is invalid.', 'UNAUTHORIZED')
  if (['CANCELLED', 'REFUSED', 'FAILED', 'EXPIRED'].includes(attempt.status))
    throw new ServiceError('Quality Journey lease authority was fenced or is no longer current.', 'UNAUTHORIZED')
  return attempt
}

async function readWorkAttempt(input: WorkLeaseInput, tx: Prisma.TransactionClient) {
  assertQualityJourneyMutable(await readJourney(input.journeyId, input.targetProjectId, tx))
  const item = await readScopedWorkItem(input, tx)
  const attempt = await tx.qualityJourneyWorkAttempt.findUnique({ where: { leaseId: input.leaseId } })
  if (attempt) await assertCoordinatorAttemptSession({ ...input, attemptId: attempt.id }, tx)
  const authorization = attempt?.authorizationId
    ? await tx.qualityJourneyWorkAuthorization.findUnique({ where: { id: attempt.authorizationId } })
    : null
  return { item, attempt, authorization }
}

async function readScopedWorkItem(
  input: Pick<WorkLeaseInput, 'journeyId' | 'targetProjectId' | 'workItemId'>,
  tx: Prisma.TransactionClient,
) {
  const item = await tx.qualityJourneyWorkItem.findFirst({
    where: { id: input.workItemId, journeyId: input.journeyId, targetProjectId: input.targetProjectId },
  })
  if (!item) throw new ServiceError('Quality Journey work item not found.', 'NOT_FOUND')
  return item
}

function assertFactoryAuthorityCurrent(
  item: QualityJourneyWorkItem,
  authorization: { revokedAt: Date | null; cancelledAt: Date | null } | null,
) {
  if (!authorization) throw new ServiceError('Quality Journey work authorization is unavailable.', 'UNAUTHORIZED')
  if (authorization.revokedAt)
    throw new ServiceError('Quality Journey work authorization has been revoked.', 'UNAUTHORIZED')
  if (authorization.cancelledAt || item.status === 'CANCELLED')
    throw new ServiceError('Quality Journey work has been cancelled.', 'CONFLICT')
}

function validatedSpawnReceipt(input: WorkSpawnReceiptInput, attempt: QualityJourneyWorkAttempt) {
  if (!attempt.spawnRequestJson || !attempt.spawnRequestHash)
    throw new ServiceError('Quality Journey worker request was not durably issued.', 'UNAUTHORIZED')
  const spawnRequest = JSON.parse(attempt.spawnRequestJson)
  if (attempt.spawnRequestHash !== hash(spawnRequest))
    throw new ServiceError('Quality Journey worker request lineage is invalid.', 'UNAUTHORIZED')
  let receipt: ReturnType<typeof validateWorkerSpawnReceipt>
  try {
    receipt = validateWorkerSpawnReceipt(input.receipt, spawnRequest)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown spawn receipt validation error.'
    throw new ServiceError(`Quality Journey worker receipt is invalid: ${message}`, 'VALIDATION')
  }
  return { receipt, receiptHash: hash(receipt) }
}

function replayedSpawnReceipt(item: QualityJourneyWorkItem, attempt: QualityJourneyWorkAttempt, receiptHash: string) {
  if (!attempt.spawnReceiptHash) return null
  if (attempt.spawnReceiptHash !== receiptHash)
    throw new ServiceError('Quality Journey worker receipt was replayed with different input.', 'CONFLICT')
  return { replayed: true, workItemId: item.id, status: item.status }
}

function assertSpawnReceiptCurrent(item: QualityJourneyWorkItem, attempt: QualityJourneyWorkAttempt) {
  if (attempt.leaseExpiresAt <= new Date()) throw new ServiceError('Quality Journey work lease expired.', 'CONFLICT')
  if (item.currentAttempt !== attempt.attempt || item.status !== 'WORKER_REQUESTED')
    throw new ServiceError('Quality Journey worker receipt is stale.', 'CONFLICT')
}

function assertDispatchReservation(attempt: QualityJourneyWorkAttempt) {
  if (!attempt.dispatchKey || !attempt.dispatchReservedAt || !attempt.dispatchStartedAt)
    throw new ServiceError('Quality Journey worker receipt has no durable dispatch reservation.', 'UNAUTHORIZED')
}

/** Adapter-only ingress. This is intentionally private: an MCP caller with a
 * lease token must not be able to manufacture Factory evidence. */
async function recordAdapterSpawnReceipt(input: WorkSpawnReceiptInput, client: PrismaClient = prisma) {
  return client.$transaction(async tx => {
    const loaded = await readWorkAttempt(input, tx)
    const { item } = loaded
    assertFactoryAuthorityCurrent(item, loaded.authorization)
    const attempt = assertLeaseAuthority(input, item, loaded.attempt)
    assertDispatchReservation(attempt)
    const { receipt, receiptHash } = validatedSpawnReceipt(input, attempt)
    const replay = replayedSpawnReceipt(item, attempt, receiptHash)
    if (replay) return replay
    assertSpawnReceiptCurrent(item, attempt)
    const refused = receipt.outcome === 'REFUSED'
    const recorded = await tx.qualityJourneyWorkAttempt.updateMany({
      where: { id: attempt.id, spawnReceiptId: null, status: 'WORKER_REQUESTED' },
      data: {
        status: refused ? 'REFUSED' : 'IN_PROGRESS',
        spawnReceiptId: receipt.spawnReceiptId,
        spawnReceiptJson: json(receipt),
        spawnReceiptHash: receiptHash,
      },
    })
    if (recorded.count !== 1) throw new ServiceError('Quality Journey worker receipt changed concurrently.', 'CONFLICT')
    const started = await tx.qualityJourneyWorkItem.updateMany({
      where: { id: item.id, version: item.version, currentAttempt: attempt.attempt, status: 'WORKER_REQUESTED' },
      data: { status: refused ? 'BLOCKED' : 'IN_PROGRESS', version: { increment: 1 } },
    })
    if (started.count !== 1) throw new ServiceError('Quality Journey worker receipt changed concurrently.', 'CONFLICT')
    if (refused) {
      await tx.qualityJourneyBlocker.create({
        data: {
          id: `qjb_factory_refused_${attempt.id}`,
          journeyId: input.journeyId,
          targetProjectId: input.targetProjectId,
          reasonCode: receipt.refusalCode,
          summary: 'The selected Factory adapter refused the requested worker capability boundary.',
          evidenceJson: json({ attemptId: attempt.id, receiptHash, refusalCode: receipt.refusalCode }),
          responsibleActor: 'COORDINATOR',
          affectedNodeIdsJson: json([item.id]),
          requiredResolution: 'Select or configure an adapter that can satisfy the required runtime boundary.',
          safeResumeCommand: 'quality_journey_resume',
        },
      })
    }
    return refused
      ? { replayed: false, workItemId: item.id, status: 'BLOCKED' as const, outcome: 'REFUSED' as const }
      : { replayed: false, workItemId: item.id, status: 'IN_PROGRESS' as const, outcome: 'STARTED' as const }
  })
}

async function releaseFailedDispatchReservation(input: WorkLeaseInput, adapterId: string, client: PrismaClient) {
  await client.qualityJourneyWorkAttempt.updateMany({
    where: {
      leaseId: input.leaseId,
      workItemId: input.workItemId,
      status: 'WORKER_REQUESTED',
      spawnReceiptId: null,
      workItem: { journey: { stage: { not: 'CLOSED' }, status: { not: 'CLOSED' } } },
      dispatchAdapterId: adapterId,
    },
    data: { dispatchReservedAt: null, dispatchStartedAt: null },
  })
}

async function markDispatchUnresolved(input: WorkLeaseInput, adapterId: string, client: PrismaClient) {
  await client.$transaction(async tx => {
    const attempt = await tx.qualityJourneyWorkAttempt.findFirst({
      where: {
        leaseId: input.leaseId,
        workItemId: input.workItemId,
        status: 'WORKER_REQUESTED',
        spawnReceiptId: null,
        dispatchAdapterId: adapterId,
        dispatchStartedAt: { not: null },
      },
    })
    if (!attempt) return
    assertQualityJourneyMutable(await readJourney(input.journeyId, input.targetProjectId, tx))
    await tx.qualityJourneyWorkAttempt.update({ where: { id: attempt.id }, data: { status: 'DISPATCH_UNRESOLVED' } })
    await tx.qualityJourneyWorkItem.updateMany({
      where: { id: attempt.workItemId, status: 'WORKER_REQUESTED' },
      data: { status: 'BLOCKED', version: { increment: 1 } },
    })
    await tx.qualityJourneyBlocker.upsert({
      where: { id: `qjb_ambiguous_dispatch_${attempt.id}` },
      update: {},
      create: {
        id: `qjb_ambiguous_dispatch_${attempt.id}`,
        journeyId: input.journeyId,
        targetProjectId: input.targetProjectId,
        reasonCode: 'AMBIGUOUS_PROVIDER_DISPATCH',
        summary: 'A provider dispatch may have created a worker, but its response was not durably received.',
        evidenceJson: json({ attemptId: attempt.id, dispatchKey: attempt.dispatchKey, adapterId }),
        responsibleActor: 'COORDINATOR',
        affectedNodeIdsJson: json([attempt.workItemId]),
        requiredResolution:
          'Reconcile the persisted adapter dispatch key with the provider before any new worker is issued.',
        safeResumeCommand: 'adapter_reconciliation_required',
      },
    })
  })
}

/** Dispatch is an Appraise-owned handoff. The selected adapter identity and
 * idempotency key are durable, while a failed call releases only the in-flight
 * reservation so that the same adapter may retry the exact request. */
function publicDispatchProjection(input: {
  replayed: boolean
  status: string
  workItemId: string
  attemptId: string
  spawnReceiptId?: string | null
  spawnReceiptHash?: string | null
  adapterId?: string | null
}) {
  return {
    replayed: input.replayed,
    status: input.status,
    workItemId: input.workItemId,
    attemptId: input.attemptId,
    ...(input.spawnReceiptId ? { spawnReceiptId: input.spawnReceiptId } : {}),
    ...(input.spawnReceiptHash ? { spawnReceiptHash: input.spawnReceiptHash } : {}),
    ...(input.adapterId ? { adapterId: input.adapterId } : {}),
  }
}

export async function dispatchQualityJourneyWork(input: WorkLeaseInput, client: PrismaClient = prisma) {
  const pending = await client.$transaction(async tx => {
    await assertCoordinatorRecoverySession(input, input, tx)
    const loaded = await readWorkAttempt(input, tx)
    const journey = await readJourney(input.journeyId, input.targetProjectId, tx)
    if (journey.hostingMode === 'APP_SERVER_LOCAL_V1')
      throw new ServiceError(
        'Managed app-server dispatch is unavailable; production provider execution requires separately approved and qualified supervision.',
        'CONFLICT',
      )
    assertFactoryAuthorityCurrent(loaded.item, loaded.authorization)
    const attempt = assertLeaseAuthority(input, loaded.item, loaded.attempt)
    if (attempt.spawnReceiptJson && attempt.spawnReceiptHash) {
      if (attempt.spawnReceiptHash !== hash(JSON.parse(attempt.spawnReceiptJson)))
        throw new ServiceError('Quality Journey worker receipt lineage is invalid.', 'UNAUTHORIZED')
      return {
        replay: true as const,
        status: loaded.item.status,
        workItemId: loaded.item.id,
        attemptId: attempt.id,
        spawnReceiptId: attempt.spawnReceiptId,
        spawnReceiptHash: attempt.spawnReceiptHash,
        adapterId: attempt.dispatchAdapterId,
      }
    }
    if (attempt.status === 'DISPATCH_UNRESOLVED')
      return {
        replay: true as const,
        unresolved: true as const,
        workItemId: loaded.item.id,
        attemptId: attempt.id,
        adapterId: attempt.dispatchAdapterId,
      }
    if (attempt.status !== 'WORKER_REQUESTED' || attempt.leaseExpiresAt <= new Date())
      throw new ServiceError('Quality Journey worker dispatch is stale.', 'CONFLICT')
    if (!attempt.spawnRequestJson || attempt.spawnRequestHash !== hash(JSON.parse(attempt.spawnRequestJson ?? 'null')))
      throw new ServiceError('Quality Journey worker request lineage is invalid.', 'UNAUTHORIZED')
    if (!attempt.dispatchKey)
      throw new ServiceError('Quality Journey worker dispatch key is unavailable.', 'UNAUTHORIZED')
    const request = JSON.parse(attempt.spawnRequestJson)
    let adapterId: string
    try {
      adapterId = resolveAgentFactoryProviderAdapter(request, attempt.dispatchAdapterId ?? undefined).adapter.adapterId
    } catch (error) {
      const message = error instanceof Error ? error.message : 'No compatible provider adapter is available.'
      throw new ServiceError(`Quality Journey worker dispatch was blocked: ${message}`, 'CONFLICT')
    }
    if (attempt.dispatchStartedAt)
      return {
        replay: true as const,
        pending: true as const,
        workItemId: loaded.item.id,
        attemptId: attempt.id,
        adapterId,
      }
    const now = new Date()
    const reserved = await tx.qualityJourneyWorkAttempt.updateMany({
      where: { id: attempt.id, dispatchReservedAt: null, dispatchStartedAt: null, status: 'WORKER_REQUESTED' },
      data: { dispatchAdapterId: adapterId, dispatchReservedAt: now, dispatchStartedAt: now },
    })
    if (reserved.count !== 1) {
      return {
        replay: true as const,
        pending: true as const,
        workItemId: loaded.item.id,
        attemptId: attempt.id,
        adapterId,
      }
    }
    return {
      replay: false as const,
      request,
      dispatchKey: attempt.dispatchKey,
      adapterId,
      workItemId: loaded.item.id,
      attemptId: attempt.id,
    }
  })
  if ('unresolved' in pending)
    return publicDispatchProjection({
      replayed: true,
      status: 'DISPATCH_UNRESOLVED',
      workItemId: pending.workItemId,
      attemptId: pending.attemptId,
      adapterId: pending.adapterId,
    })
  if ('pending' in pending)
    return publicDispatchProjection({
      replayed: true,
      status: 'DISPATCH_PENDING',
      workItemId: pending.workItemId,
      attemptId: pending.attemptId,
      adapterId: pending.adapterId,
    })
  if (pending.replay)
    return publicDispatchProjection({
      replayed: true,
      status: pending.status,
      workItemId: pending.workItemId,
      attemptId: pending.attemptId,
      spawnReceiptId: pending.spawnReceiptId,
      spawnReceiptHash: pending.spawnReceiptHash,
      adapterId: pending.adapterId,
    })
  let dispatched: Awaited<ReturnType<typeof dispatchWorkerSpawnRequest>>
  try {
    dispatched = await dispatchWorkerSpawnRequest(pending.request, pending.dispatchKey, pending.adapterId)
  } catch (error) {
    if (error instanceof AgentFactoryDispatchNotStartedError) {
      await releaseFailedDispatchReservation(input, pending.adapterId, client)
      const message = error.message
      throw new ServiceError(`Quality Journey worker dispatch was blocked: ${message}`, 'CONFLICT')
    }
    await markDispatchUnresolved(input, pending.adapterId, client)
    return publicDispatchProjection({
      replayed: false,
      status: 'DISPATCH_UNRESOLVED',
      workItemId: pending.workItemId,
      attemptId: pending.attemptId,
      adapterId: pending.adapterId,
    })
  }
  const recorded = await recordAdapterSpawnReceipt({ ...input, receipt: dispatched.receipt }, client)
  return publicDispatchProjection({
    replayed: recorded.replayed,
    status: recorded.status,
    workItemId: recorded.workItemId,
    attemptId: pending.attemptId,
    spawnReceiptId: dispatched.receipt.spawnReceiptId,
    spawnReceiptHash: hash(dispatched.receipt),
    adapterId: dispatched.adapterId,
  })
}

type FactoryControlActor = 'USER' | 'COORDINATOR' | 'RUNNER'
type WorkTerminationInput = CoordinatorSessionBinding & {
  journeyId: string
  targetProjectId: string
  workItemId: string
  actor: FactoryControlActor
  reason: string
}

async function readWorkAuthorizationForControl(input: WorkTerminationInput, tx: Prisma.TransactionClient) {
  await assertCoordinatorRecoverySession(input, input, tx)
  assertQualityJourneyRecoverable(await readJourney(input.journeyId, input.targetProjectId, tx))
  const item = await readScopedWorkItem(input, tx)
  const authorization = await currentWorkAuthorization(item.id, tx)
  if (!authorization) throw new ServiceError('Quality Journey work authorization is unavailable.', 'UNAUTHORIZED')
  return { item, authorization }
}

async function cancelActiveWorkAttempts(
  workItemId: string,
  actor: FactoryControlActor,
  reason: string,
  tx: Prisma.TransactionClient,
) {
  const item = await tx.qualityJourneyWorkItem.findUniqueOrThrow({ where: { id: workItemId } })
  await invalidateUnsentProviderIntents(
    { journeyId: item.journeyId, targetProjectId: item.targetProjectId, workItemId },
    tx,
  )
  await tx.qualityJourneyWorkAttempt.updateMany({
    where: { workItemId, status: { in: ['CLAIMED', 'WORKER_REQUESTED', 'IN_PROGRESS'] } },
    data: {
      status: 'CANCELLED',
      cancelledAt: new Date(),
      cancelledBy: actor,
      cancellationReason: reason,
      completedAt: new Date(),
    },
  })
}

export async function cancelQualityJourneyWork(input: WorkTerminationInput, client: PrismaClient = prisma) {
  return client.$transaction(async tx => {
    const { item, authorization } = await readWorkAuthorizationForControl(input, tx)
    if (authorization.revokedAt)
      throw new ServiceError('Quality Journey work authorization has been revoked.', 'UNAUTHORIZED')
    if (authorization.cancelledAt || item.status === 'CANCELLED')
      return { replayed: true, workItemId: item.id, status: 'CANCELLED' as const }
    if (item.status === 'COMPLETED')
      throw new ServiceError('Completed Quality Journey work cannot be cancelled.', 'CONFLICT')
    await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
    const cancelled = await tx.qualityJourneyWorkAuthorization.updateMany({
      where: { id: authorization.id, cancelledAt: null, revokedAt: null },
      data: { cancelledAt: new Date(), cancelledBy: input.actor, cancellationReason: input.reason },
    })
    if (cancelled.count !== 1)
      throw new ServiceError('Quality Journey work cancellation changed concurrently.', 'CONFLICT')
    await cancelActiveWorkAttempts(item.id, input.actor, input.reason, tx)
    await tx.qualityJourneyWorkItem.updateMany({
      where: { id: item.id, status: { not: 'COMPLETED' } },
      data: { status: 'CANCELLED', version: { increment: 1 } },
    })
    return { replayed: false, workItemId: item.id, status: 'CANCELLED' as const }
  })
}

export async function revokeQualityJourneyWorkAuthorization(
  input: WorkTerminationInput,
  client: PrismaClient = prisma,
) {
  return client.$transaction(async tx => {
    const { item, authorization } = await readWorkAuthorizationForControl(input, tx)
    if (authorization.revokedAt) return { replayed: true, workItemId: item.id, status: item.status }
    await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
    const revoked = await tx.qualityJourneyWorkAuthorization.updateMany({
      where: { id: authorization.id, revokedAt: null },
      data: { revokedAt: new Date(), revokedBy: input.actor, revocationReason: input.reason },
    })
    if (revoked.count !== 1) throw new ServiceError('Quality Journey work revocation changed concurrently.', 'CONFLICT')
    await cancelActiveWorkAttempts(item.id, input.actor, input.reason, tx)
    if (item.status !== 'COMPLETED')
      await tx.qualityJourneyWorkItem.updateMany({
        where: { id: item.id, status: { notIn: ['COMPLETED', 'CANCELLED'] } },
        data: { status: 'CANCELLED', version: { increment: 1 } },
      })
    return { replayed: false, workItemId: item.id, status: item.status === 'COMPLETED' ? 'COMPLETED' : 'CANCELLED' }
  })
}

function validateWorkAttempt(
  input: WorkCompletionInput,
  item: QualityJourneyWorkItem,
  attempt: QualityJourneyWorkAttempt | null,
  result: WorkerResult,
) {
  const authorizedAttempt = assertLeaseAuthority(input, item, attempt)
  if (authorizedAttempt.status === 'COMPLETED') {
    if (authorizedAttempt.resultHash !== hash(result))
      throw new ServiceError('Quality Journey work completion was replayed with a different result.', 'CONFLICT')
    return { replayed: true, workItemId: item.id, status: item.status }
  }
  if (authorizedAttempt.leaseExpiresAt <= new Date())
    throw new ServiceError('Quality Journey work lease expired.', 'CONFLICT')
  if (item.currentAttempt !== authorizedAttempt.attempt || item.status !== 'IN_PROGRESS')
    throw new ServiceError('Quality Journey work completion is stale.', 'CONFLICT')
  const claimedValues = [item.id, authorizedAttempt.id, item.inputHash, item.role, item.roleContractDigest]
  const resultValues = [result.workItemId, result.attemptId, result.inputHash, result.role, result.roleContractDigest]
  if (claimedValues.some((value, index) => value !== resultValues[index]))
    throw new ServiceError('Worker result does not match the claimed Quality Journey work item.', 'CONFLICT')
  return null
}

async function persistWorkerOutputs(
  input: WorkCompletionInput,
  item: QualityJourneyWorkItem,
  result: WorkerResult,
  tx: Prisma.TransactionClient,
) {
  for (const output of result.outputs) {
    const identityKey = `${output.kind}:${output.artifactId}:${output.revisionId ?? 'unrevisioned'}`
    const existing = await tx.qualityJourneyArtifact.findUnique({
      where: { journeyId_identityKey: { journeyId: input.journeyId, identityKey } },
    })
    if (existing && existing.contentHash !== output.contentHash)
      throw new ServiceError('Quality Journey artifact identity already has different immutable content.', 'CONFLICT')
    if (existing) continue
    await tx.qualityJourneyArtifact.create({
      data: {
        id: `qja_${createHash('sha256').update(`${input.journeyId}:${identityKey}`).digest('hex').slice(0, 24)}`,
        identityKey,
        journeyId: input.journeyId,
        targetProjectId: input.targetProjectId,
        cycleId: item.cycleId,
        kind: output.kind,
        artifactId: output.artifactId,
        revisionId: output.revisionId,
        contentHash: output.contentHash,
        artifactJson: json(output),
      },
    })
  }
}

async function advanceAfterWorkCompletion(
  input: WorkCompletionInput,
  item: QualityJourneyWorkItem,
  attempt: QualityJourneyWorkAttempt,
  result: WorkerResult,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  const journey = await readJourney(input.journeyId, input.targetProjectId, tx)
  const predecessorStateHash = journey.stateHash
  const activeWorkItemIds = parseArray(journey.activeWorkItemIdsJson).filter(id => id !== item.id)
  const current = projection(journey)
  const successorStateHash = hashQualityJourneyState({ ...current, activeWorkItemIds })
  await beforeWrite(tx, input, {
    kind: 'WORK_COMPLETION_PROJECTION',
    terminalAttemptId: attempt.id,
    terminalResultHash: hash(result),
  })
  const advanced = await tx.qualityJourney.updateMany({
    where: { id: journey.id, version: journey.version, stateHash: predecessorStateHash },
    data: { activeWorkItemIdsJson: json(activeWorkItemIds), stateHash: successorStateHash, version: { increment: 1 } },
  })
  if (advanced.count !== 1) throw new ServiceError('Quality Journey changed during work completion.', 'CONFLICT')
  const sequence = (await tx.qualityJourneyEvent.count({ where: { journeyId: journey.id } })) + 1
  await beforeWrite(tx, input, {
    kind: 'WORK_COMPLETION_PROJECTION',
    terminalAttemptId: attempt.id,
    terminalResultHash: hash(result),
  })
  await tx.qualityJourneyEvent.create({
    data: {
      id: `qje_${randomUUID()}`,
      journeyId: journey.id,
      targetProjectId: journey.targetProjectId,
      sequence,
      eventType: 'WORK_COMPLETED',
      predecessorStateHash,
      successorStateHash,
      payloadJson: json({ workItemId: item.id, attemptId: attempt.id, resultHash: hash(result) }),
    },
  })
}

function assertPersistedAssignmentLineage(
  attempt: QualityJourneyWorkAttempt,
  persistedAssignment: AssignmentManifest,
  expectedAssignment: AssignmentManifest,
  item: QualityJourneyWorkItem,
) {
  const assignmentBindings = [
    [persistedAssignment.assignmentId, expectedAssignment.assignmentId],
    [persistedAssignment.journeyId, expectedAssignment.journeyId],
    [persistedAssignment.targetProjectId, expectedAssignment.targetProjectId],
    [persistedAssignment.workItemId, expectedAssignment.workItemId],
    [json(persistedAssignment.roleDefinition), json(expectedAssignment.roleDefinition)],
    [json(persistedAssignment.advisoryInputRefs ?? []), json(expectedAssignment.advisoryInputRefs ?? [])],
    [json(persistedAssignment.capabilityProfile), json(expectedAssignment.capabilityProfile)],
    [json(persistedAssignment.allowedTargetRoutes), json(expectedAssignment.allowedTargetRoutes)],
    [json(persistedAssignment.allowedResourceIds), json(expectedAssignment.allowedResourceIds)],
    [json(persistedAssignment.targetEnvironmentBindings), json(expectedAssignment.targetEnvironmentBindings)],
    [json(persistedAssignment.writableArtifactKinds), json(expectedAssignment.writableArtifactKinds)],
    [json(persistedAssignment.scope), json(expectedAssignment.scope)],
    [json(persistedAssignment.completionCriteria), json(expectedAssignment.completionCriteria)],
    [persistedAssignment.inputHash, item.inputHash],
    [persistedAssignment.stateHash, item.inputHash],
    [json(persistedAssignment.lease), json(expectedAssignment.lease)],
    [persistedAssignment.idempotencyKey, expectedAssignment.idempotencyKey],
  ]
  if (
    attempt.assignmentHash !== hash(persistedAssignment) ||
    assignmentBindings.some(([actual, expected]) => actual !== expected)
  )
    throw new ServiceError('Quality Journey assignment lineage is invalid.', 'UNAUTHORIZED')
}

function assertReplacementAssignmentLineage(
  attempt: QualityJourneyWorkAttempt,
  persistedAssignment: AssignmentManifest,
  expectedAssignment: AssignmentManifest,
) {
  if (attempt.replacementProjectionHash) {
    if (!replacementAssignmentMatches(attempt, persistedAssignment))
      throw new ServiceError('Quality Journey replacement assignment lineage is invalid.', 'UNAUTHORIZED')
    return
  }
  if (!ordinaryAssignmentMatches(persistedAssignment, expectedAssignment))
    throw new ServiceError('Quality Journey assignment lineage is invalid.', 'UNAUTHORIZED')
}

function replacementAssignmentMatches(attempt: QualityJourneyWorkAttempt, persistedAssignment: AssignmentManifest) {
  const replacement = persistedAssignment.replacement
  return Boolean(
    replacement &&
    replacement.projectionHash === attempt.replacementProjectionHash &&
    attempt.predecessorDiagnosticsJson &&
    json(replacement.diagnostics) === json(JSON.parse(attempt.predecessorDiagnosticsJson)),
  )
}

function ordinaryAssignmentMatches(persistedAssignment: AssignmentManifest, expectedAssignment: AssignmentManifest) {
  return (
    !persistedAssignment.replacement &&
    json(persistedAssignment.inputArtifacts) === json(expectedAssignment.inputArtifacts) &&
    json(persistedAssignment.advisoryInputRefs ?? []) === json(expectedAssignment.advisoryInputRefs ?? [])
  )
}

function assertWorkerRequestLineage(attempt: QualityJourneyWorkAttempt) {
  const spawnRequest = JSON.parse(attempt.spawnRequestJson!)
  const spawnReceipt = JSON.parse(attempt.spawnReceiptJson!)
  const requestBindings = [
    [attempt.spawnRequestHash, hash(spawnRequest)],
    [attempt.spawnReceiptHash, hash(spawnReceipt)],
    [spawnRequest.assignmentId, attempt.assignmentId],
    [spawnRequest.requestId, attempt.spawnRequestId],
  ]
  if (requestBindings.some(([actual, expected]) => actual !== expected))
    throw new ServiceError('Quality Journey worker request lineage is invalid.', 'UNAUTHORIZED')
  return { spawnRequest, spawnReceipt }
}

async function readDurableWorkerLineage(
  input: Pick<WorkCompletionInput, 'journeyId' | 'targetProjectId'>,
  item: QualityJourneyWorkItem,
  attempt: QualityJourneyWorkAttempt,
  tx: Prisma.TransactionClient,
) {
  const lineage = [
    attempt.authorizationId,
    attempt.assignmentJson,
    attempt.assignmentHash,
    attempt.spawnRequestJson,
    attempt.spawnRequestHash,
    attempt.spawnReceiptJson,
    attempt.spawnReceiptHash,
  ]
  if (lineage.some(value => !value))
    throw new ServiceError('Quality Journey work completion has no validated Factory receipt.', 'UNAUTHORIZED')
  const authorization = await tx.qualityJourneyWorkAuthorization.findUnique({ where: { id: attempt.authorizationId! } })
  if (!authorization) throw new ServiceError('Quality Journey work authorization is unavailable.', 'UNAUTHORIZED')
  const journey = await readJourney(input.journeyId, input.targetProjectId, tx)
  const authorizationPayload = validateFactoryAuthorization(authorization, journey, item)
  const persistedAssignment = JSON.parse(attempt.assignmentJson!) as AssignmentManifest
  const expectedAssignment = assignmentFromAuthorization(authorizationPayload, item, attempt)
  assertPersistedAssignmentLineage(attempt, persistedAssignment, expectedAssignment, item)
  assertReplacementAssignmentLineage(attempt, persistedAssignment, expectedAssignment)
  const { spawnRequest, spawnReceipt } = assertWorkerRequestLineage(attempt)
  return { journey, authorization, persistedAssignment, spawnRequest, spawnReceipt }
}

async function validateDurableWorkerLineage(
  input: WorkCompletionInput,
  item: QualityJourneyWorkItem,
  attempt: QualityJourneyWorkAttempt,
  result: WorkerResult,
  tx: Prisma.TransactionClient,
) {
  const { spawnRequest, spawnReceipt } = await readDurableWorkerLineage(input, item, attempt, tx)
  try {
    validateWorkerResult(result, { spawnRequest, spawnReceipt, currentInputHash: item.inputHash })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown validation error.'
    throw new ServiceError(`Quality Journey worker result is invalid: ${message}`, 'CONFLICT')
  }
}

async function validateDurableExternalWorkLineage(
  item: QualityJourneyWorkItem,
  attempt: QualityJourneyWorkAttempt,
  tx: Prisma.TransactionClient,
) {
  if (
    attempt.executionMode !== externalAnalyzerAdmissionProtocol ||
    !attempt.authorizationId ||
    !attempt.assignmentJson ||
    !attempt.assignmentHash ||
    !attempt.externalAdmissionJson ||
    !attempt.externalAdmissionHash
  )
    throw new ServiceError('External work has no validated external admission receipt.', 'UNAUTHORIZED')
  const authorization = await tx.qualityJourneyWorkAuthorization.findUnique({ where: { id: attempt.authorizationId } })
  if (
    !authorization ||
    authorization.externalAdmissionProtocol !== externalAnalyzerAdmissionProtocol ||
    authorization.externalPrincipalId !== attempt.externalPrincipalId ||
    authorization.externalPrincipalAssurance !== attempt.externalPrincipalAssurance
  )
    throw new ServiceError('External work authorization lineage is invalid.', 'UNAUTHORIZED')
  const receipt = JSON.parse(attempt.externalAdmissionJson) as Record<string, unknown>
  if (
    attempt.externalAdmissionHash !== hash(receipt) ||
    receipt.protocol !== externalAnalyzerAdmissionProtocol ||
    receipt.hostIsolation !== 'NOT_ATTESTED' ||
    receipt.assignmentId !== attempt.assignmentId ||
    receipt.assignmentGeneration !== attempt.assignmentGeneration ||
    receipt.attemptId !== attempt.id ||
    receipt.workItemId !== item.id ||
    receipt.inputHash !== item.inputHash ||
    receipt.leaseId !== attempt.leaseId
  )
    throw new ServiceError('External work admission receipt lineage is invalid.', 'UNAUTHORIZED')
  const journey = await readJourney(authorization.journeyId, authorization.targetProjectId, tx)
  const authorizationPayload = validateFactoryAuthorization(authorization, journey, item)
  const persistedAssignment = JSON.parse(attempt.assignmentJson) as AssignmentManifest
  const leaseExpiresAt = await readAssignedLeaseExpiry(attempt, persistedAssignment.lease.expiresAt, journey.id, tx)
  const expectedAssignment = assignmentFromAuthorization(authorizationPayload, item, { ...attempt, leaseExpiresAt })
  assertPersistedAssignmentLineage(attempt, persistedAssignment, expectedAssignment, item)
  assertReplacementAssignmentLineage(attempt, persistedAssignment, expectedAssignment)
  return { journey, authorization, persistedAssignment, receipt }
}

const discoveryExternalAdmissionReceiptSchema = z
  .object({
    schemaVersion: z.literal('appraise.quality-journey-external-admission/v1'),
    admissionId: z.string().refine(isE2Id),
    protocol: z.literal('EXTERNAL_V1'),
    assignmentId: z.string().refine(isE2Id),
    assignmentGeneration: z.number().int().positive().refine(Number.isSafeInteger),
    attemptId: z.string().refine(isE2Id),
    workItemId: z.string().refine(isE2Id),
    journeyId: z.string().refine(isE2Id),
    targetProjectId: z.string().refine(isE2Id),
    role: z.enum(['SCOUT', 'RESOURCE_EXPLORER']),
    principal: z
      .object({
        principalId: z.string().refine(isE2Id),
        assurance: z.literal('PROJECT_CREDENTIAL_ONLY'),
      })
      .strict(),
    authorizationId: z.string().refine(isE2Id),
    authorizationHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    inputHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    leaseId: z.string().refine(isE2Id),
    hostIsolation: z.literal('NOT_ATTESTED'),
    admittedAt: z.string().refine(value => {
      const time = Date.parse(value)
      return Number.isFinite(time) && new Date(time).toISOString() === value
    }),
  })
  .strict()

type DiscoveryModeLineageInput = {
  journeyId: string
  targetProjectId: string
  workItemId: string
  attemptId: string
  authorizationId: string
  leaseId: string
  inputHash: string
  expectedRole: 'SCOUT' | 'RESOURCE_EXPLORER'
}

function assertDiscoveryExternalReceipt(
  input: DiscoveryModeLineageInput,
  binding: ExternalQualityJourneySubmissionBinding,
  item: QualityJourneyWorkItem,
  attempt: QualityJourneyWorkAttempt,
  lineage: Awaited<ReturnType<typeof validateDurableExternalWorkLineage>>,
) {
  let receipt: z.infer<typeof discoveryExternalAdmissionReceiptSchema>
  try {
    receipt = discoveryExternalAdmissionReceiptSchema.parse(JSON.parse(attempt.externalAdmissionJson!))
  } catch {
    throw new ServiceError('Discovery external admission receipt shape is invalid.', 'UNAUTHORIZED')
  }
  const { journey, authorization, persistedAssignment } = lineage
  const admittedAt = attempt.externalAdmittedAt
  if (!(admittedAt instanceof Date) || !Number.isFinite(admittedAt.getTime()))
    throw new ServiceError('Discovery external admission metadata is invalid.', 'UNAUTHORIZED')
  const bindings = [
    [attempt.externalAdmissionHash, hash(receipt)],
    [receipt.admissionId, attempt.externalAdmissionId],
    [receipt.protocol, attempt.executionMode],
    [receipt.protocol, authorization.externalAdmissionProtocol],
    [receipt.assignmentId, binding.assignmentId],
    [receipt.assignmentId, attempt.assignmentId],
    [receipt.assignmentId, persistedAssignment.assignmentId],
    [receipt.assignmentGeneration, binding.assignmentGeneration],
    [receipt.assignmentGeneration, attempt.assignmentGeneration],
    [receipt.attemptId, input.attemptId],
    [receipt.attemptId, attempt.id],
    [receipt.attemptId, binding.attemptId],
    [receipt.workItemId, input.workItemId],
    [receipt.workItemId, item.id],
    [receipt.workItemId, attempt.workItemId],
    [receipt.workItemId, authorization.workItemId],
    [receipt.workItemId, binding.workItemId],
    [receipt.journeyId, input.journeyId],
    [receipt.journeyId, journey.id],
    [receipt.journeyId, item.journeyId],
    [receipt.journeyId, authorization.journeyId],
    [receipt.journeyId, binding.journeyId],
    [receipt.targetProjectId, input.targetProjectId],
    [receipt.targetProjectId, journey.targetProjectId],
    [receipt.targetProjectId, item.targetProjectId],
    [receipt.targetProjectId, authorization.targetProjectId],
    [receipt.targetProjectId, binding.targetProjectId],
    [receipt.role, input.expectedRole],
    [receipt.role, item.role],
    [receipt.role, authorization.role],
    [receipt.role, binding.role],
    [receipt.role, persistedAssignment.roleDefinition.role],
    [receipt.principal.principalId, binding.principal.principalId],
    [receipt.principal.principalId, attempt.externalPrincipalId],
    [receipt.principal.principalId, authorization.externalPrincipalId],
    [receipt.principal.assurance, binding.principal.assurance],
    [receipt.principal.assurance, attempt.externalPrincipalAssurance],
    [receipt.principal.assurance, authorization.externalPrincipalAssurance],
    [receipt.authorizationId, input.authorizationId],
    [receipt.authorizationId, authorization.id],
    [receipt.authorizationId, attempt.authorizationId],
    [receipt.authorizationHash, authorization.authorizationHash],
    [receipt.inputHash, input.inputHash],
    [receipt.inputHash, item.inputHash],
    [receipt.inputHash, persistedAssignment.inputHash],
    [receipt.inputHash, persistedAssignment.stateHash],
    [receipt.leaseId, input.leaseId],
    [receipt.leaseId, attempt.leaseId],
    [receipt.leaseId, binding.leaseId],
    [receipt.leaseId, persistedAssignment.lease.leaseId],
  ]
  if (bindings.some(([actual, expected]) => actual !== expected))
    throw new ServiceError('Discovery external admission receipt binding is invalid.', 'UNAUTHORIZED')
}

/** Read-only E2 mode-lineage verification for the two specialized Discovery bundle owners. */
export async function assertDiscoverySubmissionModeLineageInTransaction(
  input: DiscoveryModeLineageInput,
  tx: Prisma.TransactionClient,
  coordinatorSession: CoordinatorSessionCredentials | undefined,
  externalBinding?: ExternalQualityJourneySubmissionBinding,
) {
  const scope = { journeyId: input.journeyId, targetProjectId: input.targetProjectId }
  if ((await readJourneyBusinessEnrollmentKindInTransaction(tx, scope)) === 'LEGACY') return
  const [journey, item, attempt, authorization] = await Promise.all([
    readJourney(input.journeyId, input.targetProjectId, tx),
    tx.qualityJourneyWorkItem.findUnique({ where: { id: input.workItemId } }),
    tx.qualityJourneyWorkAttempt.findUnique({ where: { id: input.attemptId } }),
    tx.qualityJourneyWorkAuthorization.findUnique({ where: { id: input.authorizationId } }),
  ])
  if (
    !item ||
    !attempt ||
    !authorization ||
    !['SCOUT', 'RESOURCE_EXPLORER'].includes(input.expectedRole) ||
    item.journeyId !== journey.id ||
    item.targetProjectId !== journey.targetProjectId ||
    item.role !== input.expectedRole ||
    item.inputHash !== input.inputHash ||
    item.currentAttempt !== attempt.attempt ||
    item.status !== 'IN_PROGRESS' ||
    attempt.workItemId !== item.id ||
    attempt.authorizationId !== authorization.id ||
    attempt.leaseId !== input.leaseId ||
    attempt.status !== 'IN_PROGRESS' ||
    attempt.leaseExpiresAt <= new Date() ||
    authorization.workItemId !== item.id ||
    authorization.journeyId !== journey.id ||
    authorization.targetProjectId !== journey.targetProjectId ||
    authorization.role !== input.expectedRole ||
    authorization.roleContractDigest !== item.roleContractDigest
  )
    throw new ServiceError('Discovery mode lineage does not bind the specialized assignment.', 'UNAUTHORIZED')
  assertFactoryAuthorityCurrent(item, authorization)
  if (
    !coordinatorSession ||
    typeof coordinatorSession !== 'object' ||
    coordinatorSession.journeyId !== scope.journeyId ||
    coordinatorSession.targetProjectId !== scope.targetProjectId
  )
    throw new ServiceError('Discovery E2 publication requires its original coordinator binding.', 'UNAUTHORIZED')
  await assertCoordinatorAttemptSession({ ...coordinatorSession, ...scope, attemptId: attempt.id }, tx)
  if (attempt.executionMode === 'MANAGED') {
    if (externalBinding)
      throw new ServiceError('Managed Discovery cannot use external submission context.', 'UNAUTHORIZED')
    const lineage = await readDurableWorkerLineage(scope, item, attempt, tx)
    try {
      const receipt = validateWorkerSpawnReceipt(lineage.spawnReceipt, lineage.spawnRequest)
      const request = lineage.spawnRequest as ReturnType<typeof createWorkerSpawnRequest>
      const bindings = [
        [request.journeyId, journey.id],
        [request.targetProjectId, journey.targetProjectId],
        [request.workItemId, item.id],
        [request.attemptId, attempt.id],
        [request.role, input.expectedRole],
        [request.inputHash, item.inputHash],
        [request.assignmentId, attempt.assignmentId],
        [request.requestId, attempt.spawnRequestId],
        [receipt.spawnReceiptId, attempt.spawnReceiptId],
        [json(request.assignment), json(lineage.persistedAssignment)],
      ]
      if (receipt.outcome !== 'STARTED' || bindings.some(([actual, expected]) => actual !== expected))
        throw new Error('Discovery requires the exact persisted STARTED Factory receipt.')
    } catch {
      throw new ServiceError('Discovery managed Factory receipt lineage is invalid.', 'UNAUTHORIZED')
    }
    return
  }
  if (attempt.executionMode !== externalAnalyzerAdmissionProtocol || !externalBinding)
    throw new ServiceError('Discovery publication has no supported original mode context.', 'UNAUTHORIZED')
  const authenticated = await authenticateExternalQualityJourneySubmission(externalBinding, tx)
  if (
    authenticated.item.id !== item.id ||
    authenticated.attempt.id !== attempt.id ||
    externalBinding.journeyId !== scope.journeyId ||
    externalBinding.targetProjectId !== scope.targetProjectId ||
    externalBinding.role !== input.expectedRole ||
    externalBinding.workItemId !== item.id ||
    externalBinding.attemptId !== attempt.id ||
    externalBinding.leaseId !== input.leaseId ||
    externalBinding.coordinatorSessionId !== coordinatorSession.coordinatorSessionId ||
    externalBinding.coordinatorHandoffId !== coordinatorSession.coordinatorHandoffId ||
    externalBinding.coordinatorGeneration !== coordinatorSession.coordinatorGeneration ||
    externalBinding.coordinatorPrincipalId !== coordinatorSession.coordinatorPrincipalId
  )
    throw new ServiceError('Discovery external context does not bind its original owner.', 'UNAUTHORIZED')
  const lineage = await validateDurableExternalWorkLineage(item, attempt, tx)
  assertDiscoveryExternalReceipt(input, externalBinding, item, attempt, lineage)
}

function assertWorkCompletionRole(
  role: QualityJourneyRole,
  allowScenarioDesignerCompletion: boolean,
  allowAutomatorCompletion: boolean,
  allowTriagerCompletion: boolean,
) {
  if (role === 'TRIAGER' && !allowTriagerCompletion)
    throw new ServiceError('Triager work requires the specialized sealed-evidence report boundary.', 'UNAUTHORIZED')
  if (role === 'SCOUT' || role === 'RESOURCE_EXPLORER')
    throw new ServiceError(
      'Discovery roles must submit through their specialized discovery bundle boundary.',
      'UNAUTHORIZED',
    )
  if (!allowScenarioDesignerCompletion && role === 'TEST_SCENARIO_DESIGNER')
    throw new ServiceError(
      'Scenario Designer work must submit through the specialized Scenario Portfolio boundary.',
      'UNAUTHORIZED',
    )
  if (role === 'AUTOMATOR' && !allowAutomatorCompletion)
    throw new ServiceError(
      'Automator work must submit through the specialized approved-scenario materialization boundary.',
      'UNAUTHORIZED',
    )
}

async function completeQualityJourneyWorkWithAuthorityInTransaction(
  input: WorkCompletionInput,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  queueAttemptTerminal: QueueAttemptTerminal,
  allowScenarioDesignerCompletion: boolean,
  allowAutomatorCompletion = false,
  allowTriagerCompletion = false,
  allowExternalWorkCompletion = false,
) {
  const result = workerResultEnvelopeSchema.parse(input.result)
  const { item, attempt, authorization } = await readWorkAttempt(input, tx)
  assertWorkCompletionRole(item.role, allowScenarioDesignerCompletion, allowAutomatorCompletion, allowTriagerCompletion)
  assertFactoryAuthorityCurrent(item, authorization)
  if (attempt?.executionMode === externalAnalyzerAdmissionProtocol && !allowExternalWorkCompletion)
    throw new ServiceError('External work requires its role-specific specialized submission boundary.', 'UNAUTHORIZED')
  if (
    attempt &&
    attempt.status !== 'COMPLETED' &&
    attempt.executionMode !== externalAnalyzerAdmissionProtocol &&
    (!attempt.spawnReceiptJson || !attempt.spawnReceiptHash)
  )
    throw new ServiceError('Quality Journey work completion has no validated Factory receipt.', 'UNAUTHORIZED')
  const replay = validateWorkAttempt(input, item, attempt, result)
  if (replay) return replay
  if (!attempt) throw new ServiceError('Quality Journey lease authority is invalid.', 'UNAUTHORIZED')
  if (attempt.executionMode === externalAnalyzerAdmissionProtocol)
    await validateDurableExternalWorkLineage(item, attempt, tx)
  else await validateDurableWorkerLineage(input, item, attempt, result, tx)
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
  await beforeWrite(tx, input)
  await persistWorkerOutputs(input, item, result, tx)
  if (!attempt.authorizationId)
    throw new ServiceError('Quality Journey completion authorization is unavailable.', 'UNAUTHORIZED')
  const terminal: AttemptTerminalInput = {
    attemptId: attempt.id,
    workItemId: item.id,
    authorizationId: attempt.authorizationId,
    resultHash: hash(result),
    terminalStatus: 'COMPLETED',
  }
  await queueAttemptTerminal(tx, input, terminal)
  await beforeWrite(tx, input, {
    kind: 'ATTEMPT_TERMINAL_ROW',
    terminalAttemptId: terminal.attemptId,
    terminalResultHash: terminal.resultHash,
  })
  await tx.qualityJourneyWorkAttempt.update({
    where: { id: attempt.id },
    data: { status: 'COMPLETED', completedAt: new Date(), resultJson: json(result), resultHash: hash(result) },
  })
  await beforeWrite(tx, input, {
    kind: 'WORK_ITEM_TERMINAL_ROW',
    terminalAttemptId: terminal.attemptId,
    terminalResultHash: terminal.resultHash,
  })
  await tx.qualityJourneyWorkItem.update({
    where: { id: item.id },
    data: { status: 'COMPLETED', version: { increment: 1 } },
  })
  await advanceAfterWorkCompletion(input, item, attempt, result, tx, beforeWrite)
  return { replayed: false, workItemId: item.id, status: 'COMPLETED' as const }
}

/** Standalone borrowed-transaction completion retains its own authenticated group. */
function withStandaloneWorkCompletion(
  input: WorkCompletionInput,
  tx: Prisma.TransactionClient,
  flags: readonly [boolean, boolean, boolean, boolean],
) {
  return withJourneyBusinessWriteJoinInTransaction(tx, input, input, (beforeWrite, queueAttemptTerminal) =>
    completeQualityJourneyWorkWithAuthorityInTransaction(input, tx, beforeWrite, queueAttemptTerminal, ...flags),
  )
}

/** Generic work completion must not bypass a role's specialized semantic ingress. */
function completeQualityJourneyWorkInTransaction(input: WorkCompletionInput, tx: Prisma.TransactionClient) {
  return withStandaloneWorkCompletion(input, tx, [false, false, false, false])
}

export function completeQualityJourneyWorkWithBusinessJoinInTransaction(
  input: WorkCompletionInput,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  queueAttemptTerminal: QueueAttemptTerminal,
) {
  return completeQualityJourneyWorkWithAuthorityInTransaction(
    input,
    tx,
    beforeWrite,
    queueAttemptTerminal,
    false,
    false,
    false,
    false,
  )
}

function completeExternalQualityJourneyWorkWithBusinessJoinInTransaction(
  input: WorkCompletionInput,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  queueAttemptTerminal: QueueAttemptTerminal,
) {
  return completeQualityJourneyWorkWithAuthorityInTransaction(
    input,
    tx,
    beforeWrite,
    queueAttemptTerminal,
    false,
    false,
    false,
    true,
  )
}
export const completeExternalAnalyzerWorkWithBusinessJoinInTransaction =
  completeExternalQualityJourneyWorkWithBusinessJoinInTransaction
export function completeScenarioDesignerWorkWithBusinessJoinInTransaction(
  input: WorkCompletionInput,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  queueAttemptTerminal: QueueAttemptTerminal,
) {
  return completeQualityJourneyWorkWithAuthorityInTransaction(
    input,
    tx,
    beforeWrite,
    queueAttemptTerminal,
    true,
    false,
    false,
    true,
  )
}
export function completeAutomatorWorkWithBusinessJoinInTransaction(
  input: WorkCompletionInput,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  queueAttemptTerminal: QueueAttemptTerminal,
) {
  return completeQualityJourneyWorkWithAuthorityInTransaction(
    input,
    tx,
    beforeWrite,
    queueAttemptTerminal,
    false,
    true,
    false,
    true,
  )
}
export function completeTriagerWorkWithBusinessJoinInTransaction(
  input: WorkCompletionInput,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  queueAttemptTerminal: QueueAttemptTerminal,
) {
  return completeQualityJourneyWorkWithAuthorityInTransaction(
    input,
    tx,
    beforeWrite,
    queueAttemptTerminal,
    false,
    false,
    true,
    true,
  )
}

export async function completeQualityJourneyWork(input: WorkCompletionInput, client: PrismaClient = prisma) {
  return client.$transaction(async tx => {
    await assertCoordinatorRecoverySession(input, input, tx)
    return completeQualityJourneyWorkInTransaction(input, tx)
  })
}

export async function listQualityJourneyArtifacts(
  input: { journeyId: string; targetProjectId: string },
  client: PrismaClient = prisma,
) {
  await readJourney(input.journeyId, input.targetProjectId, client)
  const [revisions, cycles, artifacts, links] = await Promise.all([
    client.qualityJourneyRevision.findMany({ where: { journeyId: input.journeyId }, orderBy: { revision: 'asc' } }),
    client.qualityJourneyCycle.findMany({ where: { journeyId: input.journeyId }, orderBy: { sequence: 'asc' } }),
    client.qualityJourneyArtifact.findMany({ where: { journeyId: input.journeyId }, orderBy: { createdAt: 'asc' } }),
    client.qualityJourneyArtifactLink.findMany({
      where: { journeyId: input.journeyId },
      orderBy: { createdAt: 'asc' },
    }),
  ])
  return { revisions, cycles, artifacts, links }
}

/** Read-only Factory evidence deliberately exposes hashes and enforcement state,
 * not lease secrets, provider prompts, worker transcripts, or credentials. */
export async function inspectQualityJourneyFactoryEvidence(
  input: { journeyId: string; targetProjectId: string },
  client: PrismaClient = prisma,
) {
  await readJourney(input.journeyId, input.targetProjectId, client)
  const [authorizations, attempts] = await Promise.all([
    client.qualityJourneyWorkAuthorization.findMany({
      where: { journeyId: input.journeyId, targetProjectId: input.targetProjectId },
      orderBy: { createdAt: 'asc' },
    }),
    client.qualityJourneyWorkAttempt.findMany({
      where: { workItem: { journeyId: input.journeyId, targetProjectId: input.targetProjectId } },
      orderBy: [{ workItemId: 'asc' }, { attempt: 'asc' }],
    }),
  ])
  return {
    authorizations: authorizations.map(authorization => ({
      authorizationId: authorization.id,
      workItemId: authorization.workItemId,
      role: authorization.role,
      roleContractDigest: authorization.roleContractDigest,
      capabilityProfileId: authorization.capabilityProfileId,
      capabilityProfileHash: authorization.capabilityProfileHash,
      authorizationHash: authorization.authorizationHash,
      maxAttempts: authorization.maxAttempts,
      cancelledAt: authorization.cancelledAt,
      cancelledBy: authorization.cancelledBy,
      revokedAt: authorization.revokedAt,
      revokedBy: authorization.revokedBy,
    })),
    attempts: attempts.map(attempt => ({
      attemptId: attempt.id,
      workItemId: attempt.workItemId,
      attempt: attempt.attempt,
      status: attempt.status,
      authorizationId: attempt.authorizationId,
      assignmentId: attempt.assignmentId,
      assignmentHash: attempt.assignmentHash,
      spawnRequestId: attempt.spawnRequestId,
      spawnRequestHash: attempt.spawnRequestHash,
      dispatchKey: attempt.dispatchKey,
      dispatchAdapterId: attempt.dispatchAdapterId,
      dispatchReservedAt: attempt.dispatchReservedAt,
      dispatchStartedAt: attempt.dispatchStartedAt,
      spawnReceiptId: attempt.spawnReceiptId,
      spawnReceiptHash: attempt.spawnReceiptHash,
      resultHash: attempt.resultHash,
      replacesAttemptId: attempt.replacesAttemptId,
      replacementProjectionHash: attempt.replacementProjectionHash,
      predecessorDiagnosticsHash: attempt.predecessorDiagnosticsJson
        ? hash(JSON.parse(attempt.predecessorDiagnosticsJson))
        : null,
      cancelledAt: attempt.cancelledAt,
      cancelledBy: attempt.cancelledBy,
      completedAt: attempt.completedAt,
    })),
  }
}

export async function isRequestedScenarioPredecessor(
  portfolio: { id: string; journeyId: string; targetProjectId: string; status: string; contentHash: string },
  tx: Db,
) {
  if (portfolio.status === 'REVISION_REQUIRED') return true
  return (
    portfolio.status === 'APPROVED' &&
    Boolean(
      await tx.journeyDesignCheckpoint.findFirst({
        where: {
          journeyId: portfolio.journeyId,
          targetProjectId: portfolio.targetProjectId,
          operation: 'binding_revision',
          status: 'REQUESTED',
          detailJson: json({ portfolioId: portfolio.id, contentHash: portfolio.contentHash }),
        },
      }),
    )
  )
}

async function withHumanJourneyRepair<T>(
  tx: Prisma.TransactionClient,
  scope: { journeyId: string; targetProjectId: string },
  repair: (beforeWrite: BeforeJourneyBusinessWrite) => Promise<T>,
) {
  await assertCoordinatorMutationSession(trustedHumanCoordinatorSession, scope, tx)
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, scope)
  return withJourneyBusinessWriteJoinInTransaction(tx, scope, trustedHumanCoordinatorSession, async beforeWrite => {
    await beforeWrite(tx, scope)
    return repair(beforeWrite)
  })
}

/**
 * Approved criteria can turn out to have no design. Return them to Analysis with the person's request while
 * no worker has started, and retire the discovery scope that the old approval created.
 */
export async function requestApprovedCriteriaChange(
  tx: Prisma.TransactionClient,
  scope: { journeyId: string; targetProjectId: string },
  expectedStateHash: string,
  feedback: string,
) {
  const row = await readJourney(scope.journeyId, scope.targetProjectId, tx)
  const discovery = row.activeDiscoveryRevisionId
    ? await tx.qualityJourneyDiscoveryRevision.findFirst({
        where: { ...scope, id: row.activeDiscoveryRevisionId, cycleId: row.activeCycleId, status: 'COLLECTING' },
        include: { analysisRevision: true },
      })
    : null
  if (
    !discovery ||
    row.status !== 'ACTIVE' ||
    row.hostingMode !== 'APP_SERVER_LOCAL_V1' ||
    row.stateHash !== expectedStateHash ||
    row.stage !== 'DISCOVERY' ||
    parseArray(row.blockerIdsJson).length ||
    parseArray(row.unresolvedQuestionIdsJson).length
  )
    throw new ServiceError('This Journey changed. Reload it before changing the criteria.', 'CONFLICT')
  return withHumanJourneyRepair(tx, scope, async beforeWrite => {
    const workItemIds = [discovery.scoutWorkItemId, discovery.resourceWorkItemId]
    const retired = await tx.qualityJourneyWorkItem.updateMany({
      where: { ...scope, id: { in: workItemIds }, currentAttempt: 0, status: 'ELIGIBLE', attempts: { none: {} } },
      data: { status: 'SUPERSEDED', version: { increment: 1 } },
    })
    if (retired.count !== workItemIds.length)
      throw new ServiceError('Discovery already started with the approved criteria.', 'CONFLICT')
    const retiredAt = new Date()
    await tx.qualityJourneyWorkAuthorization.updateMany({
      where: { workItemId: { in: workItemIds }, revokedAt: null },
      data: { revokedAt: retiredAt, revokedBy: 'RUNNER', revocationReason: 'The approved criteria are being changed.' },
    })
    await tx.qualityJourney.update({ where: { id: row.id }, data: { activeDiscoveryRevisionId: null } })
    await tx.qualityJourneyDiscoveryRevision.update({
      where: { id: discovery.id },
      data: { status: 'SUPERSEDED', supersededAt: retiredAt, rowVersion: { increment: 1 } },
    })
    const { artifactId, artifactRevisionId, contentHash } = discovery.analysisRevision
    const key = 'criteria-change:' + discovery.id
    const command = journeyCommandSchema.parse({
      schemaVersion: 'appraise.quality-journey/v1',
      ...scope,
      actor: 'USER',
      command: 'REQUEST_ANALYSIS_REVISION',
      commandId: key,
      idempotencyKey: key,
      expectedStateHash,
      inputArtifactRefs: [
        { kind: 'ANALYSIS_CHARTER_REVISION', artifactId, revisionId: artifactRevisionId, contentHash },
      ],
      payload: { reviewedRevisionId: artifactRevisionId, reviewedHash: contentHash, feedback },
    })
    const { state, eventCount } = await loadKernelState(row, tx)
    const applied = submitQualityJourneyCommand(state, command, eventCount + 1, 'APPROVED_CRITERIA_CHANGE')
    const result = await commitAppliedCommand(command, row, applied, eventCount, tx, beforeWrite)
    if (result.outcome !== 'COMMITTED')
      throw new ServiceError('This Journey changed. Reload it before changing the criteria.', 'CONFLICT')
    const { stateHash } = await readJourney(scope.journeyId, scope.targetProjectId, tx)
    return stateHash
  })
}

/** Return an unapproved scenario review to Analysis when its immutable criteria need expansion. */
export async function requestReviewedCriteriaChange(
  tx: Prisma.TransactionClient,
  scope: { journeyId: string; targetProjectId: string },
  expectedStateHash: string,
  version: number,
  feedback: string,
) {
  const row = await readJourney(scope.journeyId, scope.targetProjectId, tx)
  const portfolio = row.activeScenarioPortfolioRevisionId
    ? await tx.qualityJourneyScenarioPortfolioRevision.findFirst({
        where: { ...scope, id: row.activeScenarioPortfolioRevisionId, cycleId: row.activeCycleId, status: 'IN_REVIEW' },
        include: { decisions: true, qualityJourneyScenarioDecisionReceipts: true },
      })
    : null
  const discovery = row.activeDiscoveryRevisionId
    ? await tx.qualityJourneyDiscoveryRevision.findFirst({
        where: { ...scope, id: row.activeDiscoveryRevisionId, cycleId: row.activeCycleId, status: 'COMPLETED' },
        include: { analysisRevision: true },
      })
    : null
  const design = await tx.journeyDesign.findFirst({ where: scope })
  if (
    row.status !== 'ACTIVE' ||
    row.hostingMode !== 'APP_SERVER_LOCAL_V1' ||
    row.stage !== 'SCENARIO_REVIEW' ||
    row.stateHash !== expectedStateHash ||
    parseArray(row.blockerIdsJson).length ||
    parseArray(row.unresolvedQuestionIdsJson).length ||
    parseArray(row.activeWorkItemIdsJson).length ||
    !portfolio ||
    portfolio.decisions.length ||
    portfolio.qualityJourneyScenarioDecisionReceipts.length ||
    !discovery ||
    portfolio.discoveryRevisionId !== discovery.id ||
    parseRecord(row.activeRevisionIdsJson).scenarioPortfolio !== portfolio.artifactRevisionId ||
    !design ||
    design.version !== version ||
    design.status !== 'READY' ||
    design.discoveryRevisionId !== discovery.id ||
    design.pendingOperation
  )
    throw new ServiceError('This scenario review changed. Reload it before changing the criteria.', 'CONFLICT')
  const [activeAttempts, materializations, executionCycles] = await Promise.all([
    tx.qualityJourneyWorkAttempt.count({
      where: {
        workItem: scope,
        status: { notIn: ['COMPLETED', 'CANCELLED', 'REFUSED', 'FAILED', 'EXPIRED'] },
      },
    }),
    tx.qualityJourneyAutomationMaterialization.count({ where: { ...scope, portfolioRevisionId: portfolio.id } }),
    tx.qualityJourneyExecutionCycle.count({ where: scope }),
  ])
  if (activeAttempts || materializations || executionCycles)
    throw new ServiceError('This scenario review has work or execution authority that must finish first.', 'CONFLICT')
  await assertNoManagedWorkerReservation(scope, tx)
  await assertManagedJourneyProviderQuiescent(scope, tx)
  return withHumanJourneyRepair(tx, scope, async beforeWrite => {
    const retiredAt = new Date()
    const reset = await tx.journeyDesign.updateMany({
      where: { ...scope, version, status: 'READY', discoveryRevisionId: discovery.id, pendingOperation: null },
      data: {
        status: 'WAITING',
        planJson: null,
        runId: null,
        discoveryRevisionId: null,
        scopeHash: null,
        environmentId: null,
        version: { increment: 1 },
      },
    })
    if (reset.count !== 1)
      throw new ServiceError('This scenario review changed. Reload it before changing the criteria.', 'CONFLICT')
    await tx.qualityJourney.update({
      where: { id: row.id },
      data: { activeDiscoveryRevisionId: null, activeScenarioPortfolioRevisionId: null },
    })
    await tx.qualityJourneyScenarioPortfolioRevision.update({
      where: { id: portfolio.id },
      data: { status: 'REVISION_REQUIRED', supersededAt: retiredAt },
    })
    await tx.qualityJourneyDiscoveryRevision.update({
      where: { id: discovery.id },
      data: { status: 'SUPERSEDED', supersededAt: retiredAt, rowVersion: { increment: 1 } },
    })
    await tx.qualityJourneyWorkAuthorization.updateMany({
      where: {
        workItemId: { in: [discovery.scoutWorkItemId, discovery.resourceWorkItemId, portfolio.submittedWorkItemId] },
        revokedAt: null,
      },
      data: {
        revokedAt: retiredAt,
        revokedBy: 'RUNNER',
        revocationReason: 'The reviewed scenario criteria are being changed.',
      },
    })
    const { artifactId, artifactRevisionId, contentHash } = discovery.analysisRevision
    const key = 'review-criteria-change:' + portfolio.id
    const command = journeyCommandSchema.parse({
      schemaVersion: 'appraise.quality-journey/v1',
      ...scope,
      actor: 'USER',
      command: 'REQUEST_ANALYSIS_REVISION',
      commandId: key,
      idempotencyKey: key,
      expectedStateHash,
      inputArtifactRefs: [
        { kind: 'ANALYSIS_CHARTER_REVISION', artifactId, revisionId: artifactRevisionId, contentHash },
      ],
      payload: { reviewedRevisionId: artifactRevisionId, reviewedHash: contentHash, feedback },
    })
    const { state, eventCount } = await loadKernelState(row, tx)
    const applied = submitQualityJourneyCommand(state, command, eventCount + 1, 'REVIEWED_CRITERIA_CHANGE')
    const result = await commitAppliedCommand(command, row, applied, eventCount, tx, beforeWrite)
    if (result.outcome !== 'COMMITTED')
      throw new ServiceError('This scenario review changed. Reload it before changing the criteria.', 'CONFLICT')
    return (await readJourney(scope.journeyId, scope.targetProjectId, tx)).stateHash
  })
}

/** Only an unclaimed preparation assignment may yield to a human-requested binding revision. */
export async function requestVerifiedBindingReview(
  tx: Prisma.TransactionClient,
  run: { journeyId: string; targetProjectId: string; discoveryRevisionId: string; runId: string },
  portfolioId: string,
  expectedStateHash: string,
) {
  const { journeyId, targetProjectId, discoveryRevisionId } = run
  const scope = { journeyId, targetProjectId }
  const row = await readJourney(journeyId, targetProjectId, tx)
  const portfolio = await tx.qualityJourneyScenarioPortfolioRevision.findFirstOrThrow({
    where: { ...scope, discoveryRevisionId, id: portfolioId, cycleId: row.activeCycleId, status: 'APPROVED' },
  })
  const itemIds = parseArray(row.activeWorkItemIdsJson)
  const design = await tx.journeyDesign.findFirst({ where: { ...run, status: 'READY', pendingOperation: null } })
  const answers = await tx.journeyDesignQuestion.findMany({
    where: { ...scope, discoveryRevisionId, open: false, reason: 'BINDING_CHANGED', choice: 'Expected change' },
  })
  if (
    !design ||
    !answers.length ||
    row.status !== 'ACTIVE' ||
    row.hostingMode !== 'APP_SERVER_LOCAL_V1' ||
    row.stateHash !== expectedStateHash ||
    row.stage !== 'AUTOMATION' ||
    row.activeScenarioPortfolioRevisionId !== portfolioId ||
    row.activeDiscoveryRevisionId !== discoveryRevisionId ||
    itemIds.length !== 1 ||
    parseArray(row.blockerIdsJson).length ||
    parseArray(row.unresolvedQuestionIdsJson).length
  )
    throw new ServiceError('The active preparation no longer admits a design revision.', 'CONFLICT')
  return withHumanJourneyRepair(tx, scope, async beforeWrite => {
    const retired = await tx.qualityJourneyWorkItem.updateMany({
      where: {
        ...scope,
        id: itemIds[0],
        cycleId: row.activeCycleId,
        role: 'AUTOMATOR',
        currentAttempt: 0,
        status: 'ELIGIBLE',
      },
      data: { status: 'SUPERSEDED', version: { increment: 1 } },
    })
    if (retired.count !== 1) throw new ServiceError('Reconcile the existing preparation attempt first.', 'CONFLICT')
    await tx.qualityJourneyWorkAuthorization.updateMany({
      where: { workItemId: itemIds[0], revokedAt: null },
      data: { revokedAt: new Date(), revokedBy: 'RUNNER', revocationReason: 'New verified binding requires review.' },
    })
    const key = 'binding-review:' + run.runId
    const command = journeyCommandSchema.parse({
      schemaVersion: 'appraise.quality-journey/v1',
      ...scope,
      actor: 'USER',
      command: 'REQUEST_SCENARIO_REVISION',
      commandId: key,
      idempotencyKey: key,
      expectedStateHash,
      inputArtifactRefs: [
        {
          kind: 'SCENARIO_PORTFOLIO_REVISION',
          artifactId: portfolio.artifactId,
          revisionId: portfolio.artifactRevisionId,
          contentHash: portfolio.contentHash,
        },
      ],
      payload: {
        reviewedRevisionId: portfolio.artifactRevisionId,
        reviewedHash: portfolio.contentHash,
        feedback: 'Use the newly verified binding for the same approved behavior. Preserve every unaffected example.',
      },
    })
    const { state, eventCount } = await loadKernelState(row, tx)
    const applied = submitQualityJourneyCommand(state, command, eventCount + 1, 'VERIFIED_BINDING_REVIEW')
    await tx.journeyDesignCheckpoint.create({
      data: {
        ...run,
        id: randomUUID(),
        operation: 'binding_revision',
        status: 'REQUESTED',
        detailJson: json({ portfolioId: portfolio.id, contentHash: portfolio.contentHash }),
      },
    })
    const result = await commitAppliedCommand(command, row, applied, eventCount, tx, beforeWrite)
    if (result.outcome !== 'COMMITTED')
      throw new ServiceError('Review identity changed. Reload this Journey.', 'CONFLICT')
    return result.successorStateHash
  })
}
