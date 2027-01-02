import { sameBehaviorScope, understandingId } from './project-understandings'
import { activeKnowledge, recordJourneyKnowledge } from './project-knowledge-service'
import {
  externalQualityJourneyAssignmentFields,
  projectExternalQualityJourneySubmission,
} from './quality-journey-external-submission-input'
import { assertQualityJourneyMutable } from './quality-journey-terminal'
import { createHash } from 'node:crypto'
import type { Prisma, PrismaClient, QualityJourney, QualityJourneyWorkItem } from '@prisma/client'
import { readVerifiedDesign, checkpoint } from './journey-design-knowledge'
import { designPlan } from './journey-design-gates'
import { z } from 'zod'
import prisma from '@/config/db-config'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import {
  discoveryAuthTransitPolicyHash,
  normalizeDiscoveryAuthTransitPolicyJson,
} from '@/lib/quality-journey/discovery-auth-transit-policy'
import { defaultOperationDefinitions } from '@/lib/operation-catalog'
import { managedScoutSnapshotId } from '@/lib/quality-journey/managed-scout-snapshot'
import {
  hashAnalysisCharter,
  hashResourceResolutionBundle,
  hashTargetObservationBundle,
  resourceResolutionBundleSchema,
  targetObservationBundleSchema,
  type AssignmentManifest,
} from '@/lib/quality-journey'
import { readVisibleResourceOwnerships } from '@/services/project-resource/project-resource-ownership-service'
import { ServiceError } from '@/services/shared/errors'
import { designScoutEvidence, readSealedManagedScoutEvidence } from './app-managed-discovery-evidence'
import { readDiscoveryResourceLabels } from './quality-journey-discovery-resource-labels'
import { readAnalysisDiscoveryTarget, type DiscoveryTargetBinding } from './quality-journey-managed-discovery-setup'
import {
  assertDiscoveryPrerequisites,
  discoveryPrerequisites,
  readDiscoveryRegistries,
} from './quality-journey-discovery-prerequisites'
import {
  builtInStepDefinitions,
  canonicalStepDefinitionJson,
  computeStepDefinitionHashes,
} from '../../../packages/cucumber-runtime/src/step-definitions/index.ts'
import {
  assertCoordinatorAttemptSession,
  assertCoordinatorMutationSession,
  type CoordinatorSessionCredentials,
} from './quality-journey-coordinator-session'
import {
  assertJourneyBusinessGroupSupportsNoInvalidationInTransaction,
  readJourneyBusinessEnrollmentKindInTransaction,
  withJourneyBusinessWriteJoinInTransaction,
  type AttemptTerminalInput,
  type BeforeJourneyBusinessWrite,
  type QueueAttemptTerminal,
} from './quality-journey-business-write-join'
import { readResourcesOutsideJourneys } from './quality-journey-shared-resource-guard-service'
import {
  acquireSharedResourceUseInBusinessGroupInTransaction,
  resolveResourceResolutionUseRequestInTransaction,
  validateActiveSharedResourceUseInTransaction,
} from './quality-journey-shared-resource-use-service'
import { registerQualityJourneyDiscoveryBootstrap } from './quality-journey-discovery-bootstrap'
import {
  assertDiscoveryBrowserReceiptAdmission,
  readInternalScoutEvidence,
} from './quality-journey-discovery-browser-service'
import {
  acceptExternalQualityJourneySubmissionInTransaction,
  assertDiscoverySubmissionModeLineageInTransaction,
  externalAnalyzerAdmissionProtocol,
  externalAssignmentSecretHash,
  issueQualityJourneyDiscoveryWorkItemsWithBusinessJoinInTransaction,
  setQualityJourneyActiveWorkItems,
  type ExternalAnalyzerProjectPrincipal,
  type ExternalQualityJourneySubmissionBinding,
} from './quality-journey-service'

type Db = PrismaClient | Prisma.TransactionClient
async function withTransaction<T>(client: Db, effect: (tx: Prisma.TransactionClient) => Promise<T>) {
  return '$transaction' in client ? client.$transaction(effect) : effect(client)
}

function json(value: unknown) {
  return canonicalContractJson(value)
}
function hash(value: unknown) {
  return `sha256:${createHash('sha256').update(json(value)).digest('hex')}`
}
const idFor = (kind: string, ...parts: string[]) =>
  `qjd_${kind}_${createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 24)}`

function snapshotDiscoveryCoordinatorSession(credentials: CoordinatorSessionCredentials | undefined) {
  if (!credentials || typeof credentials !== 'object') return credentials
  return Object.freeze({
    journeyId: credentials.journeyId,
    targetProjectId: credentials.targetProjectId,
    coordinatorSessionId: credentials.coordinatorSessionId,
    coordinatorHandoffId: credentials.coordinatorHandoffId,
    coordinatorGeneration: credentials.coordinatorGeneration,
    coordinatorPrincipalId: credentials.coordinatorPrincipalId,
  })
}

/** Original trusted facade context only; no persisted row supplies authentication. */
function snapshotExternalDiscoverySubmissionBinding(
  binding: ExternalQualityJourneySubmissionBinding,
): ExternalQualityJourneySubmissionBinding {
  return Object.freeze({
    journeyId: binding.journeyId,
    targetProjectId: binding.targetProjectId,
    workItemId: binding.workItemId,
    attemptId: binding.attemptId,
    role: binding.role,
    assignmentId: binding.assignmentId,
    assignmentGeneration: binding.assignmentGeneration,
    leaseId: binding.leaseId,
    assignmentSecret: binding.assignmentSecret,
    principal: Object.freeze({ principalId: binding.principal.principalId, assurance: binding.principal.assurance }),
    coordinatorSessionId: binding.coordinatorSessionId,
    coordinatorHandoffId: binding.coordinatorHandoffId,
    coordinatorGeneration: binding.coordinatorGeneration,
    coordinatorPrincipalId: binding.coordinatorPrincipalId,
  })
}

type FrozenResource = {
  id: string
  kind: 'OPERATION' | 'STEP_DEFINITION' | 'LOCATOR' | 'MODULE'
  contentHash: string
  sourceTargetProjectId: string | null
}

type FrozenScope = {
  environments: Array<{
    id: string
    baseUrl: string
    scopeVersion: number
    discoveryAuthTransitPolicyJson: string | null
    discoveryAuthTransitPolicyHash: string
  }>
  locatorGroups: Array<{ id: string; route: string; moduleId: string }>
  resources: FrozenResource[]
  operationIds: string[]
}
type ResourceResolutionBundle = ReturnType<typeof resourceResolutionBundleSchema.parse>
const sourceOwnedBuiltIns = new Map(
  builtInStepDefinitions.map(definition => [
    `${definition.identity.id}:${definition.identity.version}`,
    {
      definitionHash: computeStepDefinitionHashes(definition).definitionHash,
      provenanceJson: canonicalStepDefinitionJson(definition.provenance),
    },
  ]),
)

function canonicalArtifacts(
  analysis: { artifactId: string; artifactRevisionId: string; contentHash: string },
  approval: { artifactId: string; contentHash: string },
): AssignmentManifest['inputArtifacts'] {
  return [
    {
      kind: 'ANALYSIS_CHARTER_REVISION' as const,
      artifactId: analysis.artifactId,
      revisionId: analysis.artifactRevisionId,
      contentHash: analysis.contentHash,
    },
    { kind: 'JOURNEY_APPROVAL' as const, artifactId: approval.artifactId, contentHash: approval.contentHash },
  ]
}

async function compileFrozenScope(
  targetProjectId: string,
  db: Db,
  target?: DiscoveryTargetBinding,
): Promise<FrozenScope> {
  const [registry, allLocators, steps, ownerships, outsideLocators] = await Promise.all([
    readDiscoveryRegistries(targetProjectId, db),
    db.locator.findMany({ select: { id: true, value: true, updatedAt: true, targetProjectId: true } }),
    db.stepDefinition.findMany({
      where: { status: 'ready' },
      select: { id: true, version: true, definitionHash: true, provenanceJson: true },
    }),
    readVisibleResourceOwnerships(targetProjectId, ['locator-group', 'locator', 'step-definition'], db),
    readResourcesOutsideJourneys(db, targetProjectId, 'LOCATOR'),
  ])
  const targetGroups = target ? [target.locatorGroupId, ...(target.otherLocatorGroupIds ?? [])] : []
  const selectedGroups = target ? registry.locatorGroups.filter(group => targetGroups.includes(group.id)) : []
  const registries = target
    ? {
        environments: registry.environments.filter(environment => environment.id === target.environmentId),
        locatorGroups: selectedGroups,
        modules: registry.modules.filter(module => selectedGroups.some(group => group.moduleId === module.id)),
      }
    : registry
  assertDiscoveryPrerequisites(discoveryPrerequisites(registries))
  const { environments, modules, locatorGroups: allGroups } = registries
  const visible = (entityType: string, entityId: string, ownTarget = targetProjectId) =>
    ownerships === null || ownTarget === targetProjectId || ownerships.has(`${entityType}:${entityId}`)
  const sourceTarget = (entityType: string, entityId: string, fallback: string | null) =>
    ownerships?.get(`${entityType}:${entityId}`)?.targetProjectId ?? fallback
  const locatorGroups = allGroups
    .filter(group => visible('locator-group', group.id))
    .sort((left, right) => left.id.localeCompare(right.id))
  const locators = allLocators
    .filter(locator => !outsideLocators.has(locator.id) && visible('locator', locator.id, locator.targetProjectId))
    .map(locator => ({
      id: `locator:${locator.id}`,
      kind: 'LOCATOR' as const,
      contentHash: hash(locator),
      sourceTargetProjectId: sourceTarget('locator', locator.id, locator.targetProjectId),
    }))
  const readySteps = steps
    .filter(step => {
      if (ownerships === null || ownerships.has(`step-definition:${step.id}`)) return true
      const source = sourceOwnedBuiltIns.get(`${step.id}:${step.version}`)
      return source?.definitionHash === step.definitionHash && source.provenanceJson === step.provenanceJson
    })
    .map(step => ({
      id: `step:${step.id}:${step.version}`,
      kind: 'STEP_DEFINITION' as const,
      contentHash: step.definitionHash,
      sourceTargetProjectId: sourceTarget('step-definition', step.id, null),
    }))
  const destinationModules = modules.map(module => ({
    id: `module:${module.id}`,
    kind: 'MODULE' as const,
    contentHash: hash(module),
    sourceTargetProjectId: targetProjectId,
  }))
  const operations = defaultOperationDefinitions
    .map(operation => ({
      id: `operation:${operation.id}:${operation.version}`,
      kind: 'OPERATION' as const,
      contentHash: hash(operation),
      sourceTargetProjectId: null,
    }))
    .sort((left, right) => left.id.localeCompare(right.id))
  if (
    !environments.length ||
    !locatorGroups.length ||
    !destinationModules.length ||
    ![...locators, ...readySteps, ...operations].length
  )
    throw new ServiceError(
      'Discovery cannot be issued until environment, locator-group, and resource inventory authority is available.',
      'CONFLICT',
    )
  return {
    environments: environments
      .map(environment => {
        const targetOrigin = new URL(environment.baseUrl).origin
        const policy = normalizeDiscoveryAuthTransitPolicyJson(environment.discoveryAuthTransitPolicyJson, targetOrigin)
        if (policy !== environment.discoveryAuthTransitPolicyJson)
          throw new ServiceError('Environment discovery sign-in transit policy is not canonical.', 'CONFLICT')
        return { ...environment, discoveryAuthTransitPolicyHash: discoveryAuthTransitPolicyHash(policy) }
      })
      .sort((left, right) => left.id.localeCompare(right.id)),
    locatorGroups,
    resources: [...locators, ...destinationModules, ...readySteps, ...operations].sort((left, right) =>
      left.id.localeCompare(right.id),
    ),
    operationIds: operations.map(operation => operation.id),
  }
}

async function approvedAnalysisOrThrow(journey: QualityJourney, db: Db) {
  const active = JSON.parse(journey.activeRevisionIdsJson) as Record<string, string>
  const analysis = active.analysis
    ? await db.qualityJourneyAnalysisRevision.findFirst({
        where: { journeyId: journey.id, artifactRevisionId: active.analysis },
      })
    : null
  if (!analysis) throw new ServiceError('Discovery requires the active approved analysis revision.', 'CONFLICT')
  const decision = await db.qualityJourneyAnalysisDecision.findUnique({
    where: { analysisRevisionId: analysis.id },
    include: { artifact: true },
  })
  if (!decision || decision.decision !== 'APPROVED')
    throw new ServiceError('Discovery requires an exact approved analysis decision.', 'CONFLICT')
  return { analysis, decision }
}

function approvedRequirementSetHash(analysisArtifactJson: string) {
  const charter = JSON.parse(analysisArtifactJson) as { requirements?: Array<{ requirementId: string }> }
  const requirementIds = (charter.requirements ?? []).map(requirement => requirement.requirementId).sort()
  if (!requirementIds.length) throw new ServiceError('Approved analysis has no requirements to discover.', 'CONFLICT')
  return { requirementIds, hash: hash({ requirementIds }) }
}

function scopes(
  scope: FrozenScope,
  requirementHash: string,
  artifacts: AssignmentManifest['inputArtifacts'],
  journey: QualityJourney,
) {
  const environmentRegistryHash = hash(scope.environments)
  const locatorRegistryHash = hash(scope.locatorGroups)
  const resourceRegistryHash = hash(scope.resources)
  const stepDefinitionRegistryHash = hash(scope.resources.filter(resource => resource.kind === 'STEP_DEFINITION'))
  const operationRegistryHash = hash(scope.resources.filter(resource => resource.kind === 'OPERATION'))
  const scoutScope = {
    environmentIds: scope.environments.map(environment => environment.id),
    environmentBindings: scope.environments.map(environment => ({
      environmentId: environment.id,
      targetOrigin: new URL(environment.baseUrl).origin,
      scopeVersion: environment.scopeVersion,
      discoveryAuthTransitPolicyJson: environment.discoveryAuthTransitPolicyJson,
      discoveryAuthTransitPolicyHash: environment.discoveryAuthTransitPolicyHash,
    })),
    routes: [...new Set(scope.locatorGroups.map(group => group.route))].sort(),
    locatorGroupIds: scope.locatorGroups.map(group => group.id),
  }
  const resourceScope = { resources: scope.resources, operationIds: scope.operationIds }
  const shared = {
    journeyId: journey.id,
    targetProjectId: journey.targetProjectId,
    cycleId: journey.activeCycleId,
    approvedRequirementSetHash: requirementHash,
    environmentRegistryHash,
    locatorRegistryHash,
    resourceRegistryHash,
    stepDefinitionRegistryHash,
    operationRegistryHash,
    inputArtifacts: artifacts,
  }
  return {
    environmentRegistryHash,
    locatorRegistryHash,
    resourceRegistryHash,
    stepDefinitionRegistryHash,
    operationRegistryHash,
    scoutScope,
    scoutInputHash: hash({ ...shared, role: 'SCOUT', scope: scoutScope }),
    resourceScope,
    resourceInputHash: hash({ ...shared, role: 'RESOURCE_EXPLORER', scope: resourceScope }),
    scopeHash: hash({ ...shared, scoutScope, resourceScope }),
  }
}

function assertResolvedResourcesAreFrozen(bundle: ResourceResolutionBundle, scope: { resources: FrozenResource[] }) {
  const resources = [...bundle.reusable, ...bundle.incompatible, ...bundle.stale, ...bundle.crossTarget]
  if (
    resources.some(
      resource =>
        !scope.resources.some(
          authorized => authorized.id === resource.resourceId && authorized.kind === resource.resourceKind,
        ),
    )
  )
    throw new ServiceError('Resource resolution exceeds the frozen inventory.', 'CONFLICT')
}

function frozenDestinationModule(
  bundle: ResourceResolutionBundle,
  scope: { resources: FrozenResource[] },
  targetProjectId: string,
) {
  const destination = scope.resources.find(resource => resource.id === `module:${bundle.destinationModuleId}`)
  if (!destination || destination.kind !== 'MODULE' || destination.sourceTargetProjectId !== targetProjectId)
    throw new ServiceError('Resource resolution destination module is outside the frozen target inventory.', 'CONFLICT')
  if (!bundle.reusable.some(resource => resource.resourceId === destination.id && resource.resourceKind === 'MODULE'))
    throw new ServiceError('Resource resolution destination module must be approved as compatible.', 'CONFLICT')
  return destination
}

function assertCrossTargetResourcesMatchFrozenOwnership(
  bundle: ResourceResolutionBundle,
  scope: { resources: FrozenResource[] },
) {
  if (
    bundle.crossTarget.some(entry => {
      const authorized = scope.resources.find(resource => resource.id === entry.resourceId)
      return !authorized?.sourceTargetProjectId || authorized.sourceTargetProjectId !== entry.sourceTargetProjectId
    })
  )
    throw new ServiceError('Cross-target resource provenance does not match frozen ownership.', 'CONFLICT')
}

function assertResourceResolutionWithinFrozenScope(
  bundle: ResourceResolutionBundle,
  scope: { resources: FrozenResource[] },
  targetProjectId: string,
) {
  assertResolvedResourcesAreFrozen(bundle, scope)
  frozenDestinationModule(bundle, scope, targetProjectId)
  assertCrossTargetResourcesMatchFrozenOwnership(bundle, scope)
}

/** Called by exact analysis approval inside the same transaction. */
export async function ensureQualityJourneyDiscoveryForApprovedAnalysis(
  input: {
    journeyId: string
    targetProjectId: string
    predecessorRevisionId?: string
    retryIdempotencyKey?: string
    retryRequestHash?: string
  },
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  const journey = await tx.qualityJourney.findFirst({
    where: { id: input.journeyId, targetProjectId: input.targetProjectId },
  })
  if (!journey || journey.stage !== 'DISCOVERY')
    throw new ServiceError('Discovery is not active for this journey.', 'CONFLICT')
  const current = journey.activeDiscoveryRevisionId
    ? await tx.qualityJourneyDiscoveryRevision.findUnique({ where: { id: journey.activeDiscoveryRevisionId } })
    : null
  if (current) return current
  const { analysis, decision } = await approvedAnalysisOrThrow(journey, tx)
  const analysisArtifact = await tx.qualityJourneyArtifact.findUnique({ where: { id: analysis.artifactRecordId } })
  if (!analysisArtifact) throw new ServiceError('Approved analysis artifact is missing.', 'CONFLICT')
  const requirements = approvedRequirementSetHash(analysisArtifact.artifactJson)
  const frozen = await compileFrozenScope(
    journey.targetProjectId,
    tx,
    readAnalysisDiscoveryTarget(decision.artifact.artifactJson),
  )
  const artifacts = canonicalArtifacts(analysis, {
    artifactId: decision.artifact.artifactId,
    contentHash: decision.artifact.contentHash,
  })
  const compiled = scopes(frozen, requirements.hash, artifacts, journey)
  const id = idFor('revision', journey.id, analysis.id, compiled.scopeHash, input.predecessorRevisionId ?? 'initial')
  const scoutWorkItemId = idFor('work', id, 'SCOUT')
  const resourceWorkItemId = idFor('work', id, 'RESOURCE_EXPLORER')
  const scoutAuthorizationScope = {
    allowedTargetRoutes: compiled.scoutScope.routes,
    allowedResourceIds: compiled.scoutScope.environmentIds,
    targetEnvironmentBindings: frozen.environments.map(environment => ({
      environmentId: environment.id,
      origin: environment.baseUrl,
      scopeVersion: environment.scopeVersion,
      discoveryAuthTransitPolicyHash: environment.discoveryAuthTransitPolicyHash,
    })),
    scope: {
      permittedTools: ['target.observe', 'evidence.publish'],
      permittedCommands: ['work.output.submit'],
      filesystemPaths: [],
      // IdP transit is an Appraise-owned headed-browser policy, never Scout
      // worker network authority. Keep the existing target-only assignment scope.
      networkOrigins: frozen.environments.map(environment => environment.baseUrl).toSorted(),
      credentialGrantIds: [],
      targetAccess: 'READ_ONLY' as const,
    },
  }
  const resourceAuthorizationScope = {
    allowedTargetRoutes: [],
    allowedResourceIds: compiled.resourceScope.resources.map(resource => resource.id),
    scope: {
      permittedTools: ['catalog.search', 'artifact.read'],
      permittedCommands: ['work.output.submit'],
      filesystemPaths: [],
      networkOrigins: [],
      credentialGrantIds: [],
      targetAccess: 'NONE' as const,
    },
  }
  await beforeWrite(tx, input)
  await issueQualityJourneyDiscoveryWorkItemsWithBusinessJoinInTransaction(
    journey,
    [
      {
        id: scoutWorkItemId,
        role: 'SCOUT',
        inputHash: compiled.scoutInputHash,
        inputArtifacts: artifacts,
        authorizationScope: scoutAuthorizationScope,
        completionCriteria: ['Submit one provenance-bound Target Observation Bundle for the frozen scope.'],
      },
      {
        id: resourceWorkItemId,
        role: 'RESOURCE_EXPLORER',
        inputHash: compiled.resourceInputHash,
        inputArtifacts: artifacts,
        authorizationScope: resourceAuthorizationScope,
        completionCriteria: ['Submit one ranked Resource Resolution Bundle for the frozen scope.'],
      },
    ],
    tx,
    beforeWrite,
  )
  const revision = await tx.qualityJourneyDiscoveryRevision.create({
    data: {
      id,
      journeyId: journey.id,
      targetProjectId: journey.targetProjectId,
      cycleId: journey.activeCycleId,
      analysisRevisionId: analysis.id,
      analysisDecisionId: decision.id,
      analysisArtifactId: analysis.artifactRecordId,
      analysisRevisionArtifactId: analysis.artifactId,
      analysisRevisionContentHash: analysis.contentHash,
      analysisApprovalArtifactId: decision.artifact.artifactId,
      analysisApprovalContentHash: decision.artifact.contentHash,
      approvedRequirementSetHash: requirements.hash,
      environmentRegistryHash: compiled.environmentRegistryHash,
      locatorRegistryHash: compiled.locatorRegistryHash,
      resourceRegistryHash: compiled.resourceRegistryHash,
      stepDefinitionRegistryHash: compiled.stepDefinitionRegistryHash,
      operationRegistryHash: compiled.operationRegistryHash,
      scoutScopeJson: json(compiled.scoutScope),
      scoutInputHash: compiled.scoutInputHash,
      resourceScopeJson: json(compiled.resourceScope),
      resourceInputHash: compiled.resourceInputHash,
      scopeHash: compiled.scopeHash,
      scoutWorkItemId,
      resourceWorkItemId,
      predecessorRevisionId: input.predecessorRevisionId,
      retryIdempotencyKey: input.retryIdempotencyKey,
      retryRequestHash: input.retryRequestHash,
    },
  })
  await setQualityJourneyActiveWorkItems(journey.id, [scoutWorkItemId, resourceWorkItemId], tx)
  await tx.qualityJourney.update({ where: { id: journey.id }, data: { activeDiscoveryRevisionId: revision.id } })
  return revision
}

export async function getQualityJourneyDiscovery(
  input: { journeyId: string; targetProjectId: string },
  client: PrismaClient = prisma,
) {
  const journey = await client.qualityJourney.findFirst({
    where: { id: input.journeyId, targetProjectId: input.targetProjectId },
  })
  if (!journey) throw new ServiceError('Quality Journey not found.', 'NOT_FOUND')
  const revisions = await client.qualityJourneyDiscoveryRevision.findMany({
    where: { journeyId: journey.id },
    orderBy: { createdAt: 'asc' },
    include: { scoutWorkItem: true, resourceWorkItem: true },
  })
  return { activeDiscoveryRevisionId: journey.activeDiscoveryRevisionId, revisions }
}

type DiscoveryRevision = Awaited<ReturnType<typeof getDiscoveryRevision>>

async function compareDiscoveryRegistry(revision: DiscoveryRevision, db: Db) {
  const journey = await db.qualityJourney.findUniqueOrThrow({ where: { id: revision.journeyId } })
  const { analysis, decision } = await approvedAnalysisOrThrow(journey, db)
  if (analysis.id !== revision.analysisRevisionId || decision.id !== revision.analysisDecisionId)
    throw new ServiceError('Discovery analysis lineage is stale.', 'CONFLICT')
  const frozen = await compileFrozenScope(
    revision.targetProjectId,
    db,
    readAnalysisDiscoveryTarget(decision.artifact.artifactJson),
  )
  const artifacts = canonicalArtifacts(analysis, {
    artifactId: revision.analysisApprovalArtifactId,
    contentHash: revision.analysisApprovalContentHash,
  })
  const compile = (scope: FrozenScope) =>
    scopes(scope, revision.approvedRequirementSetHash, artifacts, { ...journey, activeCycleId: revision.cycleId })
  const same = (compiled: ReturnType<typeof scopes>) => {
    const current = [
      [revision.environmentRegistryHash, compiled.environmentRegistryHash],
      [revision.locatorRegistryHash, compiled.locatorRegistryHash],
      [revision.resourceRegistryHash, compiled.resourceRegistryHash],
      [revision.stepDefinitionRegistryHash, compiled.stepDefinitionRegistryHash],
      [revision.operationRegistryHash, compiled.operationRegistryHash],
      [revision.scoutInputHash, compiled.scoutInputHash],
      [revision.resourceInputHash, compiled.resourceInputHash],
      [revision.scopeHash, compiled.scopeHash],
    ]
    if (journey.hostingMode === 'APP_SERVER_LOCAL_V1')
      current.push(
        [revision.scoutScopeJson, json(compiled.scoutScope)],
        [revision.resourceScopeJson, json(compiled.resourceScope)],
      )
    return current.every(([actual, expected]) => actual === expected)
  }
  const compiled = compile(frozen)
  return { journey, analysis, decision, frozen, compiled, current: same(compiled), same, compile }
}

// Only the operation implementation hashes may differ. Reconstruct every old
// registry/input hash with the original operation hashes to rule out other drift.
export async function discoveryRegistryState(revision: DiscoveryRevision, db: Db) {
  const { current, compiled, frozen, same, compile } = await compareDiscoveryRegistry(revision, db)
  if (current) return 'CURRENT' as const
  if (compiled.operationRegistryHash !== revision.operationRegistryHash) {
    const previous = JSON.parse(revision.resourceScopeJson) as { resources: FrozenResource[] }
    const hashes = new Map(previous.resources.filter(r => r.kind === 'OPERATION').map(r => [r.id, r.contentHash]))
    const resources = frozen.resources.map(r =>
      r.kind === 'OPERATION' ? { ...r, contentHash: hashes.get(r.id) ?? r.contentHash } : r,
    )
    if (same(compile({ ...frozen, resources }))) return 'RUNTIME_CHANGED' as const
  }
  return 'REGISTRY_CHANGED' as const
}

async function registryStillCurrent(revision: DiscoveryRevision, db: Db) {
  const { current, journey, analysis, decision, frozen } = await compareDiscoveryRegistry(revision, db)
  if (!current)
    throw new ServiceError(
      'Discovery registry authority is stale; revalidate before using this revision.',
      'CONFLICT',
      409,
      { staleDiscoveryRegistry: true },
    )
  return { journey, analysis, decision, frozen }
}

/**
 * Internal workers see a single current assignment. Scout waits before claim
 * until the scoped Appraise browser has produced admissible evidence for that assignment.
 */
export async function readInternalDiscoveryAssignment(
  journey: QualityJourney,
  item: Pick<QualityJourneyWorkItem, 'id' | 'inputHash' | 'currentAttempt'> & { role: 'SCOUT' | 'RESOURCE_EXPLORER' },
  tx: Prisma.TransactionClient,
) {
  if (journey.hostingMode !== 'APP_SERVER_LOCAL_V1' || journey.stage !== 'DISCOVERY')
    throw new ServiceError('Internal Discovery requires an active managed Journey.', 'CONFLICT')
  // Preserve the staged E2 invalidation fence before spending an attempt.
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, journeyScope(journey))
  const revision = await getDiscoveryRevision(journeyScope(journey), tx)
  const scout = item.role === 'SCOUT'
  if (
    revision.status !== 'COLLECTING' ||
    revision.cycleId !== journey.activeCycleId ||
    item.id !== (scout ? revision.scoutWorkItemId : revision.resourceWorkItemId) ||
    item.inputHash !== (scout ? revision.scoutInputHash : revision.resourceInputHash)
  )
    throw new ServiceError('Internal Discovery assignment is stale.', 'CONFLICT')
  await assertInternalDiscoveryAccess(revision, tx)
  const { analysis } = await registryStillCurrent(revision, tx)
  const inputArtifacts = canonicalArtifacts(analysis, {
    artifactId: revision.analysisApprovalArtifactId,
    contentHash: revision.analysisApprovalContentHash,
  })
  const charter = await tx.qualityJourneyArtifact.findUniqueOrThrow({ where: { id: revision.analysisArtifactId } })
  const analysisCharter = JSON.parse(charter.artifactJson)
  if (hashAnalysisCharter(analysisCharter) !== revision.analysisRevisionContentHash)
    throw new ServiceError('Frozen Discovery charter content changed.', 'CONFLICT')
  const verified = await readVerifiedDesign(
    { journeyId: journey.id, targetProjectId: journey.targetProjectId, discoveryRevisionId: revision.id },
    tx,
  )
  const common = {
    ...(verified
      ? {
          designerResources: [
            ...new Set(verified.checks.flatMap(check => designPlan(verified.origin, check).resources)),
          ],
        }
      : {}),
    discoveryRevisionId: revision.id,
    cycleId: revision.cycleId,
    analysisCharter,
    analysisRevision: {
      artifactId: analysis.artifactId,
      revisionId: analysis.artifactRevisionId,
      contentHash: analysis.contentHash,
    },
    analysisApproval: {
      artifactId: revision.analysisApprovalArtifactId,
      contentHash: revision.analysisApprovalContentHash,
    },
    inputArtifacts,
    approvedRequirementSetHash: revision.approvedRequirementSetHash,
  }
  if (!scout) {
    const scope = JSON.parse(revision.resourceScopeJson) as { resources: FrozenResource[]; operationIds: string[] }
    return {
      ...common,
      role: item.role,
      scope,
      resourceLabels: await readDiscoveryResourceLabels(
        journey.targetProjectId,
        scope.resources,
        sourceOwnedBuiltIns,
        tx,
      ),
    }
  }

  const scope = JSON.parse(revision.scoutScopeJson) as { environmentIds: string[]; routes: string[] }
  const evidence = await readInternalScoutEvidence(revision, tx)
  const reviewed =
    scope.routes.length > 1
      ? verified
        ? designScoutEvidence(evidence, verified.snapshotId)
        : await readSealedManagedScoutEvidence(revision, evidence, tx)
      : null
  const waitingForReview =
    !verified &&
    scope.routes.length > 1 &&
    !reviewed &&
    (item.currentAttempt === 0 || evidence.some(page => page.snapshotId === managedScoutSnapshotId(revision.id)))
  if (verified && evidence[0]?.snapshotId !== 'design:' + hash(verified.checks.map(c => c.evidenceHash)).slice(7))
    throw new ServiceError('Recheck the active inspection receipt.', 'CONFLICT')
  if (!evidence.length || waitingForReview)
    throw new ServiceError(
      waitingForReview
        ? 'Scout is waiting for the operator to review the inspected pages.'
        : 'Scout is waiting for evidence from the Appraise Discovery browser.',
      'CONFLICT',
      409,
      { reason: 'DISCOVERY_BROWSER_EVIDENCE_REQUIRED' },
    )
  return {
    ...common,
    role: item.role,
    scope: { environmentIds: scope.environmentIds, routes: scope.routes },
    evidence: reviewed ?? evidence,
    reviewedPageSet: reviewed !== null,
  }
}

/** Exact, accepted Discovery inputs for downstream managed scenario design. */
export async function readCompletedInternalDiscovery(
  journey: QualityJourney,
  tx: Prisma.TransactionClient,
  expectedCycleId = journey.activeCycleId,
) {
  const revision = await getDiscoveryRevision(journeyScope(journey), tx)
  if (
    revision.status !== 'COMPLETED' ||
    revision.cycleId !== expectedCycleId ||
    !revision.targetObservationJson ||
    !revision.resourceResolutionJson
  )
    throw new ServiceError('Scenario design requires completed Discovery for the active cycle.', 'CONFLICT')
  const { analysis } = await registryStillCurrent(revision, tx)
  const charter = await tx.qualityJourneyArtifact.findUniqueOrThrow({ where: { id: revision.analysisArtifactId } })
  const analysisCharter = JSON.parse(charter.artifactJson)
  const targetObservation = targetObservationBundleSchema.parse(JSON.parse(revision.targetObservationJson))
  const resourceResolution = resourceResolutionBundleSchema.parse(JSON.parse(revision.resourceResolutionJson))
  if (
    hashAnalysisCharter(analysisCharter) !== revision.analysisRevisionContentHash ||
    hashTargetObservationBundle(targetObservation) !== revision.targetObservationHash ||
    hashResourceResolutionBundle(resourceResolution) !== revision.resourceResolutionHash ||
    hash({
      discoveryRevisionId: revision.id,
      targetObservationHash: revision.targetObservationHash,
      resourceResolutionHash: revision.resourceResolutionHash,
      scopeHash: revision.scopeHash,
    }) !== revision.completionHash
  )
    throw new ServiceError('Completed Discovery artifact lineage has changed.', 'CONFLICT')
  const scoutScope = JSON.parse(revision.scoutScopeJson) as { environmentIds: string[]; routes: string[] }
  return {
    revision,
    analysis,
    analysisCharter,
    targetObservation,
    resourceResolution,
    scope: {
      environmentIds: scoutScope.environmentIds,
      routes: scoutScope.routes,
      resources: JSON.parse(revision.resourceScopeJson) as { resources: FrozenResource[]; operationIds: string[] },
    },
  }
}

function journeyScope(journey: QualityJourney) {
  return { journeyId: journey.id, targetProjectId: journey.targetProjectId }
}

async function assertInternalDiscoveryAccess(
  revision: { id: string; journeyId: string; targetProjectId: string },
  tx: Prisma.TransactionClient,
) {
  const blockers = await tx.qualityJourneyBlocker.findMany({
    where: {
      journeyId: revision.journeyId,
      targetProjectId: revision.targetProjectId,
      reasonCode: 'DISCOVERY_MISSING_ACCESS',
      status: 'ACTIVE',
    },
    select: { evidenceJson: true },
  })
  if (blockers.some(blocker => JSON.parse(blocker.evidenceJson ?? 'null')?.discoveryRevisionId === revision.id))
    throw new ServiceError('Discovery work is parked until the human confirms access.', 'CONFLICT', 409, {
      reason: 'DISCOVERY_MISSING_ACCESS',
    })
}

async function getDiscoveryRevision(
  input: { journeyId: string; targetProjectId: string; discoveryRevisionId?: string },
  db: Db,
) {
  const journey = await db.qualityJourney.findFirst({
    where: { id: input.journeyId, targetProjectId: input.targetProjectId },
  })
  if (!journey) throw new ServiceError('Quality Journey not found.', 'NOT_FOUND')
  const revisionId = input.discoveryRevisionId ?? journey.activeDiscoveryRevisionId
  if (!revisionId) throw new ServiceError('Quality Journey has no active discovery revision.', 'NOT_FOUND')
  const revision = await db.qualityJourneyDiscoveryRevision.findFirst({
    where: { id: revisionId, journeyId: journey.id },
  })
  if (!revision) throw new ServiceError('Discovery revision not found for the journey.', 'NOT_FOUND')
  return revision
}

function assertBundleBase(
  bundle: {
    journeyId: string
    targetProjectId: string
    cycleId: string
    analysisRevision: { artifactId: string; revisionId: string; contentHash: string }
    analysisApproval: { artifactId: string; contentHash: string }
    workItemId: string
    inputHash: string
    assignmentScopeHash: string
    approvedRequirementSetHash: string
    inputArtifacts: unknown
  },
  revision: Awaited<ReturnType<typeof getDiscoveryRevision>>,
  analysis: { artifactRevisionId: string },
  expectedWorkItemId: string,
  expectedInputHash: string,
) {
  const authorityBindings = [
    [bundle.journeyId, revision.journeyId],
    [bundle.targetProjectId, revision.targetProjectId],
    [bundle.cycleId, revision.cycleId],
    [bundle.workItemId, expectedWorkItemId],
    [bundle.inputHash, expectedInputHash],
    [bundle.approvedRequirementSetHash, revision.approvedRequirementSetHash],
    [bundle.analysisRevision.artifactId, revision.analysisRevisionArtifactId],
    [bundle.analysisRevision.revisionId, analysis.artifactRevisionId],
  ]
  if (authorityBindings.some(([actual, expected]) => actual !== expected))
    throw new ServiceError('Discovery bundle does not bind the frozen revision authority.', 'CONFLICT')
  const expectedArtifacts = canonicalArtifacts(
    {
      artifactId: revision.analysisRevisionArtifactId,
      artifactRevisionId: analysis.artifactRevisionId,
      contentHash: revision.analysisRevisionContentHash,
    },
    { artifactId: revision.analysisApprovalArtifactId, contentHash: revision.analysisApprovalContentHash },
  )
  if (json(bundle.inputArtifacts) !== json(expectedArtifacts))
    throw new ServiceError('Discovery bundle input artifacts do not match frozen lineage.', 'CONFLICT')
  // The relation is deliberately fetched below only where the revision ID is
  // needed; persisted content hashes are sufficient for immutable lineage.
  const provenanceBindings = [
    [bundle.analysisRevision.contentHash, revision.analysisRevisionContentHash],
    [bundle.analysisApproval.artifactId, revision.analysisApprovalArtifactId],
    [bundle.analysisApproval.contentHash, revision.analysisApprovalContentHash],
  ]
  if (provenanceBindings.some(([actual, expected]) => actual !== expected))
    throw new ServiceError('Discovery bundle analysis provenance is stale.', 'CONFLICT')
}

async function assertAttempt(
  bundle: {
    journeyId: string
    targetProjectId: string
    workItemId: string
    attemptId: string
    authorizationId: string
    inputHash: string
    ownerToken: string
    leaseId: string
  },
  expectedRole: 'SCOUT' | 'RESOURCE_EXPLORER',
  tx: Prisma.TransactionClient,
) {
  const item = await tx.qualityJourneyWorkItem.findUnique({ where: { id: bundle.workItemId } })
  const attempt = await tx.qualityJourneyWorkAttempt.findUnique({ where: { id: bundle.attemptId } })
  const authorization = await tx.qualityJourneyWorkAuthorization.findUnique({ where: { id: bundle.authorizationId } })
  if (!item || !attempt || !authorization)
    throw new ServiceError('Discovery submission lease or authorization is invalid.', 'UNAUTHORIZED')
  const bindings = [
    [item.journeyId, bundle.journeyId],
    [item.targetProjectId, bundle.targetProjectId],
    [item.inputHash, bundle.inputHash],
    [item.role, expectedRole],
    [item.currentAttempt, attempt.attempt],
    [attempt.workItemId, item.id],
    [attempt.leaseId, bundle.leaseId],
    [attempt.authorizationId, authorization.id],
    [authorization.workItemId, item.id],
    [authorization.journeyId, item.journeyId],
    [authorization.targetProjectId, item.targetProjectId],
    [authorization.role, item.role],
    [authorization.roleContractDigest, item.roleContractDigest],
    [
      attempt.ownerTokenHash,
      attempt.executionMode === externalAnalyzerAdmissionProtocol
        ? externalAssignmentSecretHash(bundle.ownerToken)
        : createHash('sha256').update(bundle.ownerToken).digest('hex'),
    ],
    [attempt.status, 'IN_PROGRESS'],
    [item.status, 'IN_PROGRESS'],
  ]
  if (
    bindings.some(([actual, expected]) => actual !== expected) ||
    authorization.revokedAt ||
    authorization.cancelledAt ||
    attempt.leaseExpiresAt <= new Date()
  )
    throw new ServiceError('Discovery submission lease or authorization is invalid.', 'UNAUTHORIZED')
  return { item, attempt, authorization }
}

async function assertReplayAuthority(
  bundle: { workItemId: string; attemptId: string; authorizationId: string },
  request: { leaseId: string; ownerToken: string },
  expectedRole: 'SCOUT' | 'RESOURCE_EXPLORER',
  tx: Prisma.TransactionClient,
) {
  const [item, attempt, authorization] = await Promise.all([
    tx.qualityJourneyWorkItem.findUnique({ where: { id: bundle.workItemId } }),
    tx.qualityJourneyWorkAttempt.findUnique({ where: { id: bundle.attemptId } }),
    tx.qualityJourneyWorkAuthorization.findUnique({ where: { id: bundle.authorizationId } }),
  ])
  const ownerTokenHash =
    attempt?.executionMode === externalAnalyzerAdmissionProtocol
      ? externalAssignmentSecretHash(request.ownerToken)
      : createHash('sha256').update(request.ownerToken).digest('hex')
  if (!item || !attempt || !authorization)
    throw new ServiceError('Discovery replay authority is invalid.', 'UNAUTHORIZED')
  const bindings = [
    [item.role, expectedRole],
    [attempt.workItemId, item.id],
    [attempt.authorizationId, authorization.id],
    [authorization.workItemId, item.id],
    [attempt.leaseId, request.leaseId],
    [attempt.ownerTokenHash, ownerTokenHash],
  ]
  if (
    bindings.some(([actual, expected]) => actual !== expected) ||
    ((authorization.revokedAt || authorization.cancelledAt) &&
      attempt.executionMode !== externalAnalyzerAdmissionProtocol)
  )
    throw new ServiceError('Discovery replay authority is invalid.', 'UNAUTHORIZED')
}

function assertSubmissionEnvelopeMatchesBundle(
  request: z.infer<typeof submissionEnvelopeSchema>,
  bundle: {
    journeyId: string
    targetProjectId: string
    workItemId: string
    attemptId: string
    inputHash: string
    assignmentScopeHash: string
  },
  label: string,
) {
  const bindings = [
    [bundle.journeyId, request.journeyId],
    [bundle.targetProjectId, request.targetProjectId],
    [bundle.workItemId, request.workItemId],
    [bundle.attemptId, request.attemptId],
    [bundle.inputHash, request.expectedInputHash],
    [bundle.assignmentScopeHash, request.expectedScopeHash],
  ]
  if (bindings.some(([actual, expected]) => actual !== expected))
    throw new ServiceError(`${label} submission envelope does not match its strict bundle.`, 'CONFLICT')
}

async function completeDiscoveryAttempt(
  input: {
    journeyId: string
    targetProjectId: string
    attemptId: string
    authorizationId: string
    leaseId: string
    itemId: string
    bundle: unknown
    bundleHash: string
  },
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  queueAttemptTerminal: QueueAttemptTerminal,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const scope = { journeyId: input.journeyId, targetProjectId: input.targetProjectId }
  const attempt = await tx.qualityJourneyWorkAttempt.findUnique({
    where: { id: input.attemptId },
    include: { workItem: true, authorization: true },
  })
  if (
    !attempt ||
    attempt.workItemId !== input.itemId ||
    attempt.leaseId !== input.leaseId ||
    attempt.authorizationId !== input.authorizationId ||
    attempt.workItem.journeyId !== scope.journeyId ||
    attempt.workItem.targetProjectId !== scope.targetProjectId ||
    attempt.workItem.currentAttempt !== attempt.attempt ||
    attempt.workItem.status !== 'IN_PROGRESS' ||
    attempt.status !== 'IN_PROGRESS' ||
    attempt.leaseExpiresAt <= new Date() ||
    !attempt.authorization ||
    attempt.authorization.workItemId !== input.itemId ||
    attempt.authorization.journeyId !== scope.journeyId ||
    attempt.authorization.targetProjectId !== scope.targetProjectId ||
    attempt.authorization.role !== attempt.workItem.role ||
    attempt.authorization.roleContractDigest !== attempt.workItem.roleContractDigest ||
    attempt.authorization.revokedAt ||
    attempt.authorization.cancelledAt ||
    hash(input.bundle) !== input.bundleHash
  )
    throw new ServiceError('Discovery terminal attempt lineage changed.', 'CONFLICT')
  if (typeof coordinatorSession === 'object')
    await assertCoordinatorAttemptSession({ ...coordinatorSession, ...scope, attemptId: attempt.id }, tx)
  const terminal: AttemptTerminalInput = Object.freeze({
    attemptId: attempt.id,
    workItemId: input.itemId,
    authorizationId: input.authorizationId,
    resultHash: input.bundleHash,
    terminalStatus: 'COMPLETED',
  })
  // Queue every newly terminal attempt, including the first Discovery sibling.
  // Revision readiness is a projection and never controls generation retirement.
  await queueAttemptTerminal(tx, scope, terminal)
  await beforeWrite(tx, scope, {
    kind: 'ATTEMPT_TERMINAL_ROW',
    terminalAttemptId: terminal.attemptId,
    terminalResultHash: terminal.resultHash,
  })
  const completed = await tx.qualityJourneyWorkAttempt.updateMany({
    where: {
      id: terminal.attemptId,
      workItemId: terminal.workItemId,
      authorizationId: terminal.authorizationId,
      leaseId: input.leaseId,
      status: 'IN_PROGRESS',
      resultHash: null,
      resultJson: null,
      completedAt: null,
    },
    data: {
      status: 'COMPLETED',
      resultJson: json(input.bundle),
      resultHash: input.bundleHash,
      completedAt: new Date(),
    },
  })
  if (completed.count !== 1) throw new ServiceError('Discovery terminal attempt changed concurrently.', 'CONFLICT')
  await beforeWrite(tx, scope, {
    kind: 'WORK_ITEM_TERMINAL_ROW',
    terminalAttemptId: terminal.attemptId,
    terminalResultHash: terminal.resultHash,
  })
  const itemCompleted = await tx.qualityJourneyWorkItem.updateMany({
    where: {
      id: terminal.workItemId,
      ...scope,
      currentAttempt: attempt.attempt,
      status: 'IN_PROGRESS',
      version: attempt.workItem.version,
    },
    data: { status: 'COMPLETED', version: { increment: 1 } },
  })
  if (itemCompleted.count !== 1)
    throw new ServiceError('Discovery terminal work item changed concurrently.', 'CONFLICT')
  return terminal
}

function scopeHashForAuthorization(authorizationScopeJson: string) {
  return hash(JSON.parse(authorizationScopeJson))
}

function replayOrAssertCollecting(
  revision: { status: string },
  persistedKey: string | null,
  persistedHash: string | null,
  requestKey: string,
  bundleHash: string,
  label: string,
) {
  if (persistedKey === requestKey) {
    if (persistedHash !== bundleHash)
      throw new ServiceError('Discovery idempotency key was reused with different input.', 'CONFLICT')
    return true
  }
  if (persistedKey) throw new ServiceError(`${label} output is already immutable for this revision.`, 'CONFLICT')
  if (revision.status !== 'COLLECTING')
    throw new ServiceError('Discovery revision cannot accept additional output.', 'CONFLICT')
  return false
}

async function prepareDiscoverySubmission(
  request: z.infer<typeof submissionEnvelopeSchema>,
  bundleHash: string,
  output: 'TARGET_OBSERVATION' | 'RESOURCE_RESOLUTION',
  tx: Prisma.TransactionClient,
) {
  const revision = await getDiscoveryRevision(request, tx)
  const targetObservation = output === 'TARGET_OBSERVATION'
  const replayed = replayOrAssertCollecting(
    revision,
    targetObservation ? revision.targetObservationIdempotencyKey : revision.resourceResolutionIdempotencyKey,
    targetObservation ? revision.targetObservationHash : revision.resourceResolutionHash,
    request.idempotencyKey,
    bundleHash,
    targetObservation ? 'Scout' : 'Resource',
  )
  if (replayed) return { revision, replayed, analysis: null, internal: false }
  assertQualityJourneyMutable(await tx.qualityJourney.findUniqueOrThrow({ where: { id: revision.journeyId } }))
  const { journey } = await registryStillCurrent(revision, tx)
  if (journey.hostingMode === 'APP_SERVER_LOCAL_V1') {
    if (
      journey.stage !== 'DISCOVERY' ||
      journey.activeDiscoveryRevisionId !== revision.id ||
      journey.activeCycleId !== revision.cycleId
    )
      throw new ServiceError('Internal Discovery revision is no longer active.', 'CONFLICT')
    await assertInternalDiscoveryAccess(revision, tx)
  }
  const analysis = await tx.qualityJourneyAnalysisRevision.findUniqueOrThrow({
    where: { id: revision.analysisRevisionId },
  })
  return { revision, replayed, analysis, internal: journey.hostingMode === 'APP_SERVER_LOCAL_V1' }
}

async function completeIfReady(
  revisionId: string,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  terminal: AttemptTerminalInput,
) {
  const revision = await tx.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: revisionId } })
  if (!revision.targetObservationHash || !revision.resourceResolutionHash) return revision
  const completionHash = hash({
    discoveryRevisionId: revision.id,
    targetObservationHash: revision.targetObservationHash,
    resourceResolutionHash: revision.resourceResolutionHash,
    scopeHash: revision.scopeHash,
  })
  // Finite sidecars: this revision completion and its DISCOVERY_COMPLETED event.
  await beforeWrite(tx, revision, {
    kind: 'ROLE_OUTPUT_FINALIZATION',
    terminalAttemptId: terminal.attemptId,
    terminalResultHash: terminal.resultHash,
  })
  const completed = await tx.qualityJourneyDiscoveryRevision.updateMany({
    where: { id: revision.id, status: 'COLLECTING', completionHash: null },
    data: { status: 'COMPLETED', completionHash, completedAt: new Date(), rowVersion: { increment: 1 } },
  })
  if (completed.count) {
    await recordJourneyKnowledge(tx, revision.targetProjectId, revision.journeyId)
    const sequence = await tx.qualityJourneyEvent.count({ where: { journeyId: revision.journeyId } })
    await tx.qualityJourneyEvent.create({
      data: {
        id: idFor('event', revision.id, completionHash),
        journeyId: revision.journeyId,
        targetProjectId: revision.targetProjectId,
        sequence: sequence + 1,
        eventType: 'DISCOVERY_COMPLETED',
        predecessorStateHash: revision.scopeHash,
        successorStateHash: completionHash,
        payloadJson: json({ discoveryRevisionId: revision.id, completionHash }),
      },
    })
  }
  return tx.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: revision.id } })
}

const digestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/)
const submissionEnvelopeSchema = z
  .object({
    journeyId: z.string().min(1),
    targetProjectId: z.string().min(1),
    discoveryRevisionId: z.string().min(1),
    workItemId: z.string().min(1),
    attemptId: z.string().min(1),
    leaseId: z.string().min(1),
    ownerToken: z.string().min(1),
    idempotencyKey: z.string().min(1),
    expectedInputHash: digestSchema,
    expectedScopeHash: digestSchema,
    bundle: z.unknown().optional(),
  })
  .strict()

const externalSubmissionEnvelopeSchema = submissionEnvelopeSchema
  .omit({ ownerToken: true, idempotencyKey: true })
  .extend(externalQualityJourneyAssignmentFields)
  .strict()

async function assertManagedDiscoverySubmissionAttempt(request: { attemptId: string }, tx: Prisma.TransactionClient) {
  const attempt = await tx.qualityJourneyWorkAttempt.findUnique({ where: { id: request.attemptId } })
  if (attempt?.executionMode === externalAnalyzerAdmissionProtocol)
    throw new ServiceError(
      'EXTERNAL_V1 discovery attempts must use the versioned external submission operation.',
      'UNAUTHORIZED',
    )
}

async function submitQualityJourneyTargetObservationInTransaction(
  request: z.infer<typeof submissionEnvelopeSchema>,
  bundle: ReturnType<typeof targetObservationBundleSchema.parse>,
  bundleHash: string,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  queueAttemptTerminal: QueueAttemptTerminal,
  coordinatorSession?: CoordinatorSessionCredentials,
  externalBinding?: ExternalQualityJourneySubmissionBinding,
) {
  assertSubmissionEnvelopeMatchesBundle(request, bundle, 'Scout')
  const { revision, replayed, analysis, internal } = await prepareDiscoverySubmission(
    request,
    bundleHash,
    'TARGET_OBSERVATION',
    tx,
  )
  if (replayed) {
    await assertReplayAuthority(bundle, request, 'SCOUT', tx)
    return { replayed: true, discoveryRevision: revision }
  }
  if (!analysis) throw new ServiceError('Discovery analysis authority is unavailable.', 'CONFLICT')
  if (bundle.equivalentBehaviors?.length) {
    const existing = await activeKnowledge(revision.targetProjectId, tx, { includeRuns: false })
    for (const link of bundle.equivalentBehaviors) {
      const earlier = existing.find(item => understandingId(revision.targetProjectId, item) === link.knowledgeId)
      if (
        !earlier ||
        earlier.sources.some(source => source.journeyId === revision.journeyId) ||
        !sameBehaviorScope(earlier, {
          features: bundle.featureMap
            ?.filter(f => f.requirementIds.includes(link.requirementId))
            .map(f => ({ path: f.path, relationships: [] })),
        })
      )
        throw new ServiceError(
          'Equivalent behavior must reference an earlier active project behavior with the same feature and interaction path.',
          'CONFLICT',
        )
    }
  }
  if (bundle.reviewKnowledgeIds?.length) {
    const ids = new Set(
      (await activeKnowledge(revision.targetProjectId, tx)).map(item =>
        understandingId(revision.targetProjectId, item),
      ),
    )
    if (bundle.reviewKnowledgeIds.some(id => !ids.has(id)))
      throw new ServiceError('Review flags must reference current project knowledge.', 'CONFLICT')
  }
  if (bundle.featureMap?.length) {
    const artifact = await tx.qualityJourneyArtifact.findUniqueOrThrow({ where: { id: revision.analysisArtifactId } })
    const approved = approvedRequirementSetHash(artifact.artifactJson)
    if (
      approved.hash !== revision.approvedRequirementSetHash ||
      bundle.featureMap.some(f => f.requirementIds.some(id => !approved.requirementIds.includes(id)))
    )
      throw new ServiceError('Feature references must belong to the approved analysis.', 'CONFLICT')
  }
  const design = await readVerifiedDesign(
    { journeyId: revision.journeyId, targetProjectId: revision.targetProjectId, discoveryRevisionId: revision.id },
    tx,
  )
  if (
    design &&
    (bundle.targetSnapshot.snapshotId !== 'design:' + hash(design.checks.map(c => c.evidenceHash)).slice(7) ||
      json(bundle.observations.map(o => o.fact).sort()) !==
        json(design.checks.map(c => [c.subject, c.signal].join(' · ')).sort()))
  )
    throw new ServiceError('The selection must include every verified observation.', 'CONFLICT')
  if (design)
    await checkpoint(
      tx,
      {
        journeyId: revision.journeyId,
        targetProjectId: revision.targetProjectId,
        discoveryRevisionId: revision.id,
        runId: request.attemptId,
      },
      'verify_product_knowledge',
      'ACCEPTED',
    )
  assertBundleBase(bundle, revision, analysis, revision.scoutWorkItemId, revision.scoutInputHash)
  const { item, attempt, authorization } = await assertAttempt(
    { ...bundle, ownerToken: request.ownerToken, leaseId: request.leaseId },
    'SCOUT',
    tx,
  )
  if (request.expectedScopeHash !== scopeHashForAuthorization(item.authorizationScopeJson))
    throw new ServiceError('Scout assignment scope hash is stale.', 'CONFLICT')
  const scope = JSON.parse(revision.scoutScopeJson) as { environmentIds: string[]; routes: string[] }
  if (
    bundle.observations.some(
      observation =>
        !scope.environmentIds.includes(observation.environmentId) || !scope.routes.includes(observation.routeId),
    )
  )
    throw new ServiceError('Scout observations exceed the frozen target scope.', 'CONFLICT')
  const evidence = internal && scope.routes.length > 1 ? await readInternalScoutEvidence(revision, tx) : null
  const reviewed =
    evidence &&
    (design
      ? designScoutEvidence(evidence, design.snapshotId)
      : await readSealedManagedScoutEvidence(revision, evidence, tx))
  if (reviewed) {
    const expected = new Map(reviewed.map(page => [page.artifactId, page.contentHash]))
    if (
      bundle.evidenceReceipts.length !== expected.size ||
      bundle.evidenceReceipts.some(receipt => expected.get(receipt.artifactId) !== receipt.contentHash)
    )
      throw new ServiceError('Scout observations must cover the exact reviewed pages.', 'CONFLICT')
  } else if (bundle.targetSnapshot.snapshotId === managedScoutSnapshotId(revision.id)) {
    throw new ServiceError('The inspected pages have not been reviewed for this Scout assignment.', 'CONFLICT')
  }
  await assertDiscoveryBrowserReceiptAdmission(
    bundle,
    revision,
    tx,
    internal ? bundle.targetSnapshot : undefined,
    reviewed !== null,
  )
  await assertDiscoverySubmissionModeLineageInTransaction(
    {
      journeyId: request.journeyId,
      targetProjectId: request.targetProjectId,
      workItemId: item.id,
      attemptId: attempt.id,
      authorizationId: authorization.id,
      leaseId: request.leaseId,
      inputHash: bundle.inputHash,
      expectedRole: 'SCOUT',
    },
    tx,
    coordinatorSession,
    externalBinding,
  )
  // Retain the staged E2 terminal gate until integrated verification and exact review.
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, request)
  await beforeWrite(tx, request)
  const updated = await tx.qualityJourneyDiscoveryRevision.updateMany({
    where: { id: revision.id, status: 'COLLECTING', targetObservationHash: null },
    data: {
      targetObservationJson: json(bundle),
      targetObservationHash: bundleHash,
      targetObservationIdempotencyKey: request.idempotencyKey,
      targetObservationSubmittedAt: new Date(),
      rowVersion: { increment: 1 },
    },
  })
  if (!updated.count) throw new ServiceError('Scout output raced with another submission.', 'CONFLICT')
  const terminal = await completeDiscoveryAttempt(
    {
      journeyId: request.journeyId,
      targetProjectId: request.targetProjectId,
      attemptId: attempt.id,
      authorizationId: authorization.id,
      leaseId: request.leaseId,
      itemId: item.id,
      bundle,
      bundleHash,
    },
    tx,
    beforeWrite,
    queueAttemptTerminal,
    coordinatorSession,
  )
  return { replayed: false, discoveryRevision: await completeIfReady(revision.id, tx, beforeWrite, terminal) }
}

export async function submitQualityJourneyTargetObservation(
  input: unknown,
  client: Db = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const request = submissionEnvelopeSchema.parse(input)
  const originalCoordinatorSession = snapshotDiscoveryCoordinatorSession(coordinatorSession)
  return withTransaction(client, async tx => {
    await assertCoordinatorMutationSession(originalCoordinatorSession, request, tx)
    await assertManagedDiscoverySubmissionAttempt(request, tx)
    const bundle = targetObservationBundleSchema.parse(request.bundle)
    const bundleHash = hashTargetObservationBundle(bundle)
    return withJourneyBusinessWriteJoinInTransaction(
      tx,
      request,
      originalCoordinatorSession,
      (beforeWrite, queueAttemptTerminal) =>
        submitQualityJourneyTargetObservationInTransaction(
          request,
          bundle,
          bundleHash,
          tx,
          beforeWrite,
          queueAttemptTerminal,
          originalCoordinatorSession,
        ),
    )
  })
}

export async function submitExternalQualityJourneyTargetObservation(
  input: unknown,
  principal: ExternalAnalyzerProjectPrincipal,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const request = externalSubmissionEnvelopeSchema.parse(input)
  const { canonical, acceptance } = projectExternalQualityJourneySubmission(
    request,
    { role: 'SCOUT', operation: 'TARGET_OBSERVATION_SUBMIT' },
    principal,
    coordinatorSession,
  )
  const originalBinding = snapshotExternalDiscoverySubmissionBinding(acceptance)
  return client.$transaction(async tx => {
    const accepted = await acceptExternalQualityJourneySubmissionInTransaction(
      { ...acceptance, ...originalBinding },
      tx,
      async (beforeWrite, queueAttemptTerminal) => {
        await assertCoordinatorMutationSession(originalBinding, canonical, tx)
        const bundle = targetObservationBundleSchema.parse(canonical.bundle)
        return submitQualityJourneyTargetObservationInTransaction(
          canonical,
          bundle,
          hashTargetObservationBundle(bundle),
          tx,
          beforeWrite,
          queueAttemptTerminal,
          originalBinding,
          originalBinding,
        )
      },
    )
    return { ...accepted.outcome, replayed: accepted.replayed || accepted.outcome.replayed }
  })
}

/** Only selected, accepted resolution publication participates in resource Use.
 * Inventory compilation is inspection and never creates claims for visible rows.
 */
async function selectedResourceResolutionUseRequest(
  tx: Prisma.TransactionClient,
  revision: Awaited<ReturnType<typeof getDiscoveryRevision>>,
  originalCredentials: CoordinatorSessionCredentials | undefined,
) {
  if ((await readJourneyBusinessEnrollmentKindInTransaction(tx, revision)) === 'LEGACY') return null
  if (
    !originalCredentials ||
    typeof originalCredentials !== 'object' ||
    !originalCredentials.coordinatorSessionId ||
    !originalCredentials.coordinatorGeneration ||
    originalCredentials.journeyId !== revision.journeyId ||
    originalCredentials.targetProjectId !== revision.targetProjectId
  )
    throw new ServiceError('E2 resource resolution requires the original current coordinator binding.', 'UNAUTHORIZED')
  return resolveResourceResolutionUseRequestInTransaction(tx, {
    scope: {
      journeyId: revision.journeyId,
      targetProjectId: revision.targetProjectId,
      coordinatorSessionId: originalCredentials.coordinatorSessionId,
      generation: originalCredentials.coordinatorGeneration,
      credentials: { ...originalCredentials, journeyId: revision.journeyId, targetProjectId: revision.targetProjectId },
    },
    discoveryRevisionId: revision.id,
    resourceResolutionHash: revision.resourceResolutionHash ?? '',
  })
}

function assertInternalResourceEvidence(bundle: ResourceResolutionBundle, requirementSetHash: string) {
  if (hash({ requirementIds: bundle.approvedRequirementIds }) !== requirementSetHash)
    throw new ServiceError('Resource Explorer requirements do not match the approved charter.', 'CONFLICT')
  if (
    bundle.evidenceReceipts.some(
      receipt =>
        !bundle.inputArtifacts.some(
          artifact => artifact.artifactId === receipt.artifactId && artifact.contentHash === receipt.contentHash,
        ),
    )
  )
    throw new ServiceError(
      'Resource Explorer evidence must reference exact Appraise-issued assignment artifacts.',
      'CONFLICT',
    )
}

async function submitQualityJourneyResourceResolutionInTransaction(
  request: z.infer<typeof submissionEnvelopeSchema>,
  bundle: ReturnType<typeof resourceResolutionBundleSchema.parse>,
  bundleHash: string,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  queueAttemptTerminal: QueueAttemptTerminal,
  coordinatorSession?: CoordinatorSessionCredentials,
  externalBinding?: ExternalQualityJourneySubmissionBinding,
) {
  assertSubmissionEnvelopeMatchesBundle(request, bundle, 'Resource')
  const { revision, replayed, analysis, internal } = await prepareDiscoverySubmission(
    request,
    bundleHash,
    'RESOURCE_RESOLUTION',
    tx,
  )
  if (replayed) {
    await assertReplayAuthority(bundle, request, 'RESOURCE_EXPLORER', tx)
    const useRequest = await selectedResourceResolutionUseRequest(tx, revision, coordinatorSession)
    if (useRequest) await validateActiveSharedResourceUseInTransaction(tx, useRequest)
    return { replayed: true, discoveryRevision: revision }
  }
  if (!analysis) throw new ServiceError('Discovery analysis authority is unavailable.', 'CONFLICT')
  const design = await readVerifiedDesign(
    { journeyId: revision.journeyId, targetProjectId: revision.targetProjectId, discoveryRevisionId: revision.id },
    tx,
  )
  if (design) {
    const compatible = new Set(bundle.reusable.map(item => item.resourceId))
    for (const check of design.checks)
      if (designPlan(design.origin, check).resources.some(id => !compatible.has(id)))
        throw new ServiceError('A required verified operation is missing from the resource selection.', 'CONFLICT')
    await checkpoint(
      tx,
      {
        journeyId: revision.journeyId,
        targetProjectId: revision.targetProjectId,
        discoveryRevisionId: revision.id,
        runId: request.attemptId,
      },
      'lookup_project_resources',
      'ACCEPTED',
    )
  }
  assertBundleBase(bundle, revision, analysis, revision.resourceWorkItemId, revision.resourceInputHash)
  const { item, attempt, authorization } = await assertAttempt(
    { ...bundle, ownerToken: request.ownerToken, leaseId: request.leaseId },
    'RESOURCE_EXPLORER',
    tx,
  )
  if (request.expectedScopeHash !== scopeHashForAuthorization(item.authorizationScopeJson))
    throw new ServiceError('Resource Explorer assignment scope hash is stale.', 'CONFLICT')
  const scope = JSON.parse(revision.resourceScopeJson) as { resources: FrozenResource[] }
  assertResourceResolutionWithinFrozenScope(bundle, scope, request.targetProjectId)
  if (internal) assertInternalResourceEvidence(bundle, revision.approvedRequirementSetHash)
  await assertDiscoverySubmissionModeLineageInTransaction(
    {
      journeyId: request.journeyId,
      targetProjectId: request.targetProjectId,
      workItemId: item.id,
      attemptId: attempt.id,
      authorizationId: authorization.id,
      leaseId: request.leaseId,
      inputHash: bundle.inputHash,
      expectedRole: 'RESOURCE_EXPLORER',
    },
    tx,
    coordinatorSession,
    externalBinding,
  )
  await beforeWrite(tx, request)
  const updated = await tx.qualityJourneyDiscoveryRevision.updateMany({
    where: { id: revision.id, status: 'COLLECTING', resourceResolutionHash: null },
    data: {
      resourceResolutionJson: json(bundle),
      resourceResolutionHash: bundleHash,
      resourceResolutionIdempotencyKey: request.idempotencyKey,
      resourceResolutionSubmittedAt: new Date(),
      rowVersion: { increment: 1 },
    },
  })
  if (!updated.count) throw new ServiceError('Resource output raced with another submission.', 'CONFLICT')
  // Typed source must exist before acquisition; terminal retirement remains OPEN
  // until the owning join's awaited finalizer runs after this callback returns.
  const retained = await tx.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: revision.id } })
  const useRequest = await selectedResourceResolutionUseRequest(tx, retained, coordinatorSession)
  if (useRequest) await acquireSharedResourceUseInBusinessGroupInTransaction(tx, useRequest, beforeWrite)
  const terminal = await completeDiscoveryAttempt(
    {
      journeyId: request.journeyId,
      targetProjectId: request.targetProjectId,
      attemptId: attempt.id,
      authorizationId: authorization.id,
      leaseId: request.leaseId,
      itemId: item.id,
      bundle,
      bundleHash,
    },
    tx,
    beforeWrite,
    queueAttemptTerminal,
    coordinatorSession,
  )
  return { replayed: false, discoveryRevision: await completeIfReady(revision.id, tx, beforeWrite, terminal) }
}

export async function submitQualityJourneyResourceResolution(
  input: unknown,
  client: Db = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const request = submissionEnvelopeSchema.parse(input)
  const originalCoordinatorSession = snapshotDiscoveryCoordinatorSession(coordinatorSession)
  const bundle = resourceResolutionBundleSchema.parse(request.bundle)
  const bundleHash = hashResourceResolutionBundle(bundle)
  return withTransaction(client, async tx => {
    await assertCoordinatorMutationSession(originalCoordinatorSession, request, tx)
    await assertManagedDiscoverySubmissionAttempt(request, tx)
    return withJourneyBusinessWriteJoinInTransaction(
      tx,
      request,
      originalCoordinatorSession,
      (beforeWrite, queueAttemptTerminal) =>
        submitQualityJourneyResourceResolutionInTransaction(
          request,
          bundle,
          bundleHash,
          tx,
          beforeWrite,
          queueAttemptTerminal,
          originalCoordinatorSession,
        ),
    )
  })
}

export async function submitExternalQualityJourneyResourceResolution(
  input: unknown,
  principal: ExternalAnalyzerProjectPrincipal,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const request = externalSubmissionEnvelopeSchema.parse(input)
  const { canonical, acceptance } = projectExternalQualityJourneySubmission(
    request,
    { role: 'RESOURCE_EXPLORER', operation: 'RESOURCE_RESOLUTION_SUBMIT' },
    principal,
    coordinatorSession,
  )
  const originalBinding = snapshotExternalDiscoverySubmissionBinding(acceptance)
  const bundle = resourceResolutionBundleSchema.parse(canonical.bundle)
  return client.$transaction(async tx => {
    const accepted = await acceptExternalQualityJourneySubmissionInTransaction(
      { ...acceptance, ...originalBinding },
      tx,
      async (beforeWrite, queueAttemptTerminal) => {
        await assertCoordinatorMutationSession(originalBinding, canonical, tx)
        return submitQualityJourneyResourceResolutionInTransaction(
          canonical,
          bundle,
          hashResourceResolutionBundle(bundle),
          tx,
          beforeWrite,
          queueAttemptTerminal,
          originalBinding,
          originalBinding,
        )
      },
    )
    // Existing external acceptance can return before its specialized callback.
    // Validate its retained selected Use on that replay path as well.
    if (accepted.replayed) {
      const revision = await getDiscoveryRevision(canonical, tx)
      const useRequest = await selectedResourceResolutionUseRequest(tx, revision, originalBinding)
      if (useRequest) await validateActiveSharedResourceUseInTransaction(tx, useRequest)
    }
    return { ...accepted.outcome, replayed: accepted.replayed || accepted.outcome.replayed }
  })
}

const retrySchema = z
  .object({
    journeyId: z.string().min(1),
    targetProjectId: z.string().min(1),
    expectedActiveDiscoveryRevisionId: z.string().min(1),
    idempotencyKey: z.string().min(1),
    reason: z.string().trim().min(1).max(8_000),
  })
  .strict()

export async function retryQualityJourneyDiscovery(
  input: unknown,
  client: Db = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const request = retrySchema.parse(input)
  const requestHash = hash(request)
  return withTransaction(client, async tx => {
    await assertCoordinatorMutationSession(coordinatorSession, request, tx)
    const predecessor = await getDiscoveryRevision(
      { ...request, discoveryRevisionId: request.expectedActiveDiscoveryRevisionId },
      tx,
    )
    const replay = await tx.qualityJourneyDiscoveryRevision.findFirst({
      where: { predecessorRevisionId: predecessor.id },
    })
    if (replay) {
      if (replay.retryIdempotencyKey === request.idempotencyKey && replay.retryRequestHash === requestHash)
        return { replayed: true, discoveryRevision: replay }
      throw new ServiceError('Discovery retry already has a competing successor.', 'CONFLICT')
    }
    const journeyState = await tx.qualityJourney.findUniqueOrThrow({ where: { id: predecessor.journeyId } })
    assertQualityJourneyMutable(journeyState)
    if (journeyState.activeDiscoveryRevisionId !== predecessor.id)
      throw new ServiceError('Discovery retry does not bind the active discovery revision.', 'CONFLICT')
    if (predecessor.status === 'COLLECTING')
      throw new ServiceError('Discovery retry requires a terminal or invalidated predecessor.', 'CONFLICT')
    const journey = await tx.qualityJourney.findUniqueOrThrow({ where: { id: predecessor.journeyId } })
    await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, request)
    return withJourneyBusinessWriteJoinInTransaction(tx, request, coordinatorSession, async beforeWrite => {
      await beforeWrite(tx, request)
      await tx.qualityJourney.update({ where: { id: journey.id }, data: { activeDiscoveryRevisionId: null } })
      await tx.qualityJourneyDiscoveryRevision.update({
        where: { id: predecessor.id },
        data: { status: 'SUPERSEDED', supersededAt: new Date(), rowVersion: { increment: 1 } },
      })
      const predecessorWorkItemIds = [predecessor.scoutWorkItemId, predecessor.resourceWorkItemId]
      const cancelledAt = new Date()
      await tx.qualityJourneyWorkAttempt.updateMany({
        where: {
          workItemId: { in: predecessorWorkItemIds },
          status: { notIn: ['COMPLETED', 'CANCELLED', 'REFUSED', 'FAILED', 'EXPIRED'] },
        },
        data: {
          status: 'CANCELLED',
          cancelledAt,
          cancelledBy: 'RUNNER',
          cancellationReason: 'Discovery revision superseded by an authorized retry.',
        },
      })
      await tx.qualityJourneyWorkAuthorization.updateMany({
        where: { workItemId: { in: predecessorWorkItemIds }, revokedAt: null },
        data: {
          revokedAt: cancelledAt,
          revokedBy: 'RUNNER',
          revocationReason: 'Discovery revision superseded by an authorized retry.',
        },
      })
      await tx.qualityJourneyWorkItem.updateMany({
        where: { id: { in: predecessorWorkItemIds }, status: { not: 'COMPLETED' } },
        data: { status: 'SUPERSEDED', version: { increment: 1 } },
      })
      const fresh = await ensureQualityJourneyDiscoveryForApprovedAnalysis(
        {
          journeyId: journey.id,
          targetProjectId: journey.targetProjectId,
          predecessorRevisionId: predecessor.id,
          retryIdempotencyKey: request.idempotencyKey,
          retryRequestHash: requestHash,
        },
        tx,
        beforeWrite,
      )
      return { replayed: false, discoveryRevision: fresh }
    })
  })
}

registerQualityJourneyDiscoveryBootstrap(
  ensureQualityJourneyDiscoveryForApprovedAnalysis,
  readInternalDiscoveryAssignment,
)

export async function revalidateQualityJourneyDiscovery(
  input: { journeyId: string; targetProjectId: string; expectedActiveDiscoveryRevisionId: string },
  client: Db = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const request = {
    journeyId: input.journeyId,
    targetProjectId: input.targetProjectId,
    expectedActiveDiscoveryRevisionId: input.expectedActiveDiscoveryRevisionId,
  }
  const originalCoordinatorSession = snapshotDiscoveryCoordinatorSession(coordinatorSession)
  return withTransaction(client, async tx => {
    await assertCoordinatorMutationSession(originalCoordinatorSession, request, tx)
    const revision = await getDiscoveryRevision(
      { ...request, discoveryRevisionId: request.expectedActiveDiscoveryRevisionId },
      tx,
    )
    const journey = await tx.qualityJourney.findUniqueOrThrow({ where: { id: revision.journeyId } })
    assertQualityJourneyMutable(journey)
    if (journey.activeDiscoveryRevisionId !== revision.id)
      throw new ServiceError('Discovery revalidation does not bind the active discovery revision.', 'CONFLICT')
    try {
      await registryStillCurrent(revision, tx)
      if (revision.resourceResolutionHash) {
        const useRequest = await selectedResourceResolutionUseRequest(tx, revision, originalCoordinatorSession)
        if (useRequest) await validateActiveSharedResourceUseInTransaction(tx, useRequest)
      }
      return { valid: true, discoveryRevision: revision }
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error
      await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, request)
      const invalidated = await tx.qualityJourneyDiscoveryRevision.update({
        where: { id: revision.id },
        data: { status: 'INVALIDATED', invalidatedAt: new Date(), rowVersion: { increment: 1 } },
      })
      return { valid: false, discoveryRevision: invalidated, reason: error.message }
    }
  })
}
