import { hasReviewedPlacement, placementConflicts } from './reviewed-placement'
import { omitFields } from './omit-fields'
import { assertDesignMappings, currentDesignPlans } from './journey-design-gates-service'
import { exactReviewedScenarioRevision } from './prepared-scenario-approval'
import { assertDesignRecheck, checkpoint } from './journey-design-knowledge'
import { requireCompatibleProjectAutomation } from '@/lib/quality-journey/project-automation-framework'
import { hasVerifiedPreparedIntent, preparedIntentRelations } from './prepared-approved-intent'
import { assertSavedLocatorInventory, captureSavedLocatorInventory } from '@/lib/quality-journey/saved-locator-snapshot'
import { assertApprovedBrowserAssertions } from '@/lib/quality-journey/approved-browser-assertions'
import { exploreEvidenceMismatch } from './managed-automator-preparation-rejection'
import {
  explorePreparationOperations,
  exploreWaitOperation,
  explorePreparationScenario,
  type ExplorePreparationEvidence,
} from './explore-preparation-evidence'
import { exploreOperationInputs, readExploreSuccessorEvidence } from './explore-preparation-recovery-record'
import {
  externalQualityJourneyAssignmentFields,
  projectExternalQualityJourneySubmission,
} from './quality-journey-external-submission-input'
import { createHash } from 'node:crypto'
import type { Prisma, PrismaClient, QualityJourney, QualityJourneyWorkItem } from '@prisma/client'
import { z } from 'zod'

import prisma from '@/config/db-config'
import {
  assertInternalScenarioAutomationAssignment,
  registerInternalScenarioAutomationReadiness,
} from './quality-journey-scenario-automation-readiness'
import { readCompletedInternalDiscovery } from './quality-journey-discovery-service'
import { qualityJourneyRemediationScope } from './quality-journey-remediation-scope'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { currentReviewedGroup } from './journey-suite-custody'
import { reviewedPlacements, reviewedModule, type ModuleResolution } from '@/lib/quality-journey/journey-suite-grouping'
import { defaultOperationDefinitions } from '@/lib/operation-catalog'
import {
  canonicalStepDefinitionJson,
  computeStepDefinitionHashes,
  computeStepReferenceHash,
  stepDefinitionContentHash,
  stepDefinitionSchema,
  stepExecutionBindingSchema,
  stepInvocationSchema,
  validateStepInvocationInputs,
} from '../../../packages/cucumber-runtime/src/step-definitions/contracts.ts'
import {
  automationMaterializationRequestSchema,
  automationTargetBindingSchema,
  hashAutomationMaterialization,
  targetHashes,
  targetSemanticHash,
  hashScenarioPortfolio,
  scenarioPortfolioSchema,
  workerResultEnvelopeSchema,
  preparedRuntimeCapsuleSchema,
  qualityJourneyWorkItemId,
  resourceResolutionBundleSchema,
  type AssignmentManifest,
  type WorkerResultEnvelope,
} from '@/lib/quality-journey'
import { ServiceError } from '@/services/shared/errors'
import {
  preservesOrderedScenarioSteps,
  operatorLocatorRequirementId,
  validateAutomationLocatorSemantics,
} from '@/lib/quality-journey/automation-contracts'
import { assertOperatorAutomationLocatorAuthority } from './app-managed-automation-operator-authority'
import {
  assertCoordinatorMutationSession,
  type CoordinatorSessionCredentials,
} from './quality-journey-coordinator-session'
import {
  acceptExternalQualityJourneySubmissionInTransaction,
  completeAutomatorWorkWithBusinessJoinInTransaction,
  externalAnalyzerAdmissionProtocol,
  externalAssignmentSecretHash,
  issueQualityJourneySpecializedWorkItemWithBusinessJoinInTransaction,
  setQualityJourneyActiveWorkItemsWithBusinessJoinInTransaction,
  type ExternalAnalyzerProjectPrincipal,
} from './quality-journey-service'
import {
  assertJourneyBusinessGroupSupportsNoInvalidationInTransaction,
  readJourneyBusinessEnrollmentKindInTransaction,
  withJourneyBusinessWriteJoinInTransaction,
  type BeforeJourneyBusinessWrite,
  type QueueAttemptTerminal,
} from './quality-journey-business-write-join'
import type { E2BusinessScope } from './quality-journey-e2-retirement-service'
import {
  prepareSharedResourceMutationInTransaction,
  type SharedResourceMutationKey,
} from './quality-journey-shared-resource-guard-service'
import {
  acquireSharedResourceUseInBusinessGroupInTransaction,
  resolveAutomationMaterializationUseRequestInTransaction,
  resolveResourceResolutionUseRequestInTransaction,
  validateActiveSharedResourceUseInTransaction,
  validateAutomationMaterializationOwnersInTransaction,
} from './quality-journey-shared-resource-use-service'

type Db = PrismaClient | Prisma.TransactionClient
const json = canonicalContractJson
const hash = hashAutomationMaterialization
const idFor = (kind: string, ...parts: string[]) =>
  `qja_${kind}_${createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 24)}`
const tokenHash = (value: string) => createHash('sha256').update(value).digest('hex')

type ApprovedInput = {
  reviewedPlacement?: boolean | 'current'
  correctionSequence?: number
  remediation?: NonNullable<Awaited<ReturnType<typeof qualityJourneyRemediationScope>>>
  journey: Awaited<ReturnType<typeof activeAutomationJourney>>
  portfolio: {
    id: string
    cycleId: string
    artifactId: string
    artifactRevisionId: string
    discoveryRevisionId: string
    discoveryCompletionHash: string
    contentHash: string
    approvedIntentHash: string | null
    decisionSetHash: string | null
    scenarios: Array<
      import('@prisma/client').QualityJourneyScenarioRevision & {
        decisions: Array<{ id: string; decision: string; contentHash: string }>
      }
    >
  }
}

type AutomationMaterializationRequest = ReturnType<typeof automationMaterializationRequestSchema.parse>
const externalAutomationMaterializationRequestSchema = z
  .object({
    journeyId: z.string().min(1).max(200),
    targetProjectId: z.string().min(1).max(200),
    workItemId: z.string().min(1).max(200),
    attemptId: z.string().min(1).max(200),
    leaseId: z.string().min(1).max(200),
    expectedInputHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    expectedScopeHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    scenarios: z.unknown().optional(),
    result: z.unknown().optional(),
    ...externalQualityJourneyAssignmentFields,
  })
  .strict()
type AutomationProposal = AutomationMaterializationRequest['scenarios'][number]
type ApprovedScenario = ApprovedInput['portfolio']['scenarios'][number]
type ScenarioIntent = {
  coverageChecks?: { assertionStepIndex: number }[]
  title: string
  narrative: string
  steps: Array<{ stepId: string; action: string; expected: string }>
}
type ReadyDefinition = {
  definition: ReturnType<typeof stepDefinitionSchema.parse>
  execution: ReturnType<typeof stepExecutionBindingSchema.parse> | null
}
type MappedStep = {
  source: ScenarioIntent['steps'][number]
  mapping: AutomationProposal['steps'][number]
  definition: ReturnType<typeof stepDefinitionSchema.parse>
  operation: (typeof defaultOperationDefinitions)[number]
  invocation: ReturnType<typeof stepInvocationSchema.parse>
}
type AutomationTargetBinding = ReturnType<typeof automationTargetBindingSchema.parse>
type AutomationResourceAuthority = {
  verifiedDesign?: boolean
  discoveryRevisionId: string
  resourceResolutionHash: string
  resolution: ModuleResolution
  destinationModuleId: string
  allowedResourceIds: string[]
  stepDefinitionReferences: Set<string>
  locatorIds: Set<string>
  operationReferences: Set<string>
  frozenResourceHashes: Array<{ id: string; contentHash: string }>
}

/** Capture original authentication scalars before any await, preserving M03 legacy credentials. */
function snapshotAutomationCoordinatorCredentials(
  value: CoordinatorSessionCredentials | undefined,
): CoordinatorSessionCredentials | undefined {
  if (!value || typeof value !== 'object') return value
  return {
    journeyId: value.journeyId,
    targetProjectId: value.targetProjectId,
    coordinatorSessionId: value.coordinatorSessionId,
    coordinatorGeneration: value.coordinatorGeneration,
    coordinatorHandoffId: value.coordinatorHandoffId,
    coordinatorPrincipalId: value.coordinatorPrincipalId,
  }
}

/** Original caller authority only. Retained source rows never supply credentials. */
async function automationSharedUseScope(
  tx: Prisma.TransactionClient,
  request: Pick<AutomationMaterializationRequest, 'journeyId' | 'targetProjectId'>,
  original: CoordinatorSessionCredentials | undefined,
): Promise<E2BusinessScope | null> {
  if ((await readJourneyBusinessEnrollmentKindInTransaction(tx, request)) === 'LEGACY') return null
  if (
    !original ||
    typeof original !== 'object' ||
    !original.coordinatorSessionId ||
    !original.coordinatorGeneration ||
    original.journeyId !== request.journeyId ||
    original.targetProjectId !== request.targetProjectId
  )
    throw new ServiceError(
      'E2 Automator materialization requires the original current coordinator binding.',
      'UNAUTHORIZED',
    )
  return {
    journeyId: request.journeyId,
    targetProjectId: request.targetProjectId,
    coordinatorSessionId: original.coordinatorSessionId,
    generation: original.coordinatorGeneration,
    credentials: { ...original, journeyId: original.journeyId, targetProjectId: original.targetProjectId },
  }
}

async function validateSelectedAutomationResources(
  tx: Prisma.TransactionClient,
  ownScope: E2BusinessScope | null,
  resources: AutomationResourceAuthority,
): Promise<void> {
  if (!ownScope) return
  const request = await resolveResourceResolutionUseRequestInTransaction(tx, {
    scope: ownScope,
    discoveryRevisionId: resources.discoveryRevisionId,
    resourceResolutionHash: resources.resourceResolutionHash,
  })
  await validateActiveSharedResourceUseInTransaction(tx, request)
}

/** Retained replay results are metadata until their exact own Use and complete root-owner closure pass. */
async function validateRetainedAutomationMaterialization(
  tx: Prisma.TransactionClient,
  ownScope: E2BusinessScope,
  materialization: { id: string; materializationHash: string },
): Promise<void> {
  const request = await resolveAutomationMaterializationUseRequestInTransaction(tx, {
    scope: ownScope,
    materializationId: materialization.id,
    materializationHash: materialization.materializationHash,
  })
  await validateActiveSharedResourceUseInTransaction(tx, request)
  const associations = await tx.qualityJourneyAutomationMaterializationBinding.findMany({
    where: { materializationId: materialization.id },
    orderBy: { bindingId: 'asc' },
    take: 4097,
  })
  if (associations.length !== 1 || associations[0]!.materializationId !== materialization.id)
    throw new ServiceError('Retained Automator materialization requires its exact binding association.', 'CONFLICT')
  await validateAutomationMaterializationOwnersInTransaction(tx, {
    scope: ownScope,
    targetBindingId: associations[0]!.bindingId,
  })
}

async function activeAutomationJourney(journeyId: string, targetProjectId: string, db: Db) {
  const journey = await db.qualityJourney.findFirst({
    where: { id: journeyId, targetProjectId },
    include: { designer: { select: { journeyId: true } } },
  })
  if (!journey) throw new ServiceError('Quality Journey not found.', 'NOT_FOUND')
  if (journey.stage !== 'AUTOMATION')
    throw new ServiceError('Automator materialization is not active for this journey.', 'CONFLICT')
  if (!journey.activeScenarioPortfolioRevisionId)
    throw new ServiceError('Automator materialization requires an active approved Scenario Portfolio.', 'CONFLICT')
  return journey
}

function assertApprovedPortfolio(
  journey: Awaited<ReturnType<typeof activeAutomationJourney>>,
  portfolio: NonNullable<Awaited<ReturnType<PrismaClient['qualityJourneyScenarioPortfolioRevision']['findUnique']>>> & {
    scenarios: ApprovedInput['portfolio']['scenarios']
  },
) {
  if (portfolio.journeyId !== journey.id || portfolio.status !== 'APPROVED' || !portfolio.approvedIntentHash)
    throw new ServiceError('Automator materialization requires the exact approved Scenario Portfolio.', 'CONFLICT')
  if (!portfolio.scenarios.some(scenario => scenario.decisions.some(decision => decision.decision === 'APPROVED')))
    throw new ServiceError(
      'Automator materialization requires at least one exact approved scenario decision.',
      'CONFLICT',
    )
  return portfolio
}

async function approvedInput(journeyId: string, targetProjectId: string, db: Db): Promise<ApprovedInput> {
  const journey = await activeAutomationJourney(journeyId, targetProjectId, db)
  const portfolioRevisionId = journey.activeScenarioPortfolioRevisionId
  if (!portfolioRevisionId)
    throw new ServiceError('Automator materialization requires an active approved Scenario Portfolio.', 'CONFLICT')
  const portfolio = await db.qualityJourneyScenarioPortfolioRevision.findUnique({
    where: { id: portfolioRevisionId },
    include: { scenarios: { include: { decisions: true }, orderBy: { scenarioRevisionId: 'asc' } } },
  })
  if (!portfolio)
    throw new ServiceError('Automator materialization requires the exact approved Scenario Portfolio.', 'CONFLICT')
  const approvedPortfolio = assertApprovedPortfolio(journey, portfolio)
  const reviewedPlacement =
    journey.hostingMode === 'APP_SERVER_LOCAL_V1' &&
    (await hasReviewedPlacement(db, approvedPortfolio, targetProjectId, journeyId))
  const remediation = await qualityJourneyRemediationScope(journey.id, journey.activeCycleId, db)
  if (remediation) {
    const selected = approvedPortfolio.scenarios.filter(s =>
      remediation.scenarioRevisionIds.includes(s.scenarioRevisionId),
    )
    if (
      selected.length !== remediation.scenarioRevisionIds.length ||
      selected.some(s => !s.decisions.some(d => d.decision === 'APPROVED'))
    )
      throw new ServiceError('Remediation selection is outside approved scenario authority.', 'CONFLICT')
    const cycle = await db.qualityJourneyCycle.findUniqueOrThrow({
      where: { id: journey.activeCycleId },
      select: { sequence: true },
    })
    return {
      journey,
      portfolio: { ...approvedPortfolio, scenarios: selected },
      remediation,
      reviewedPlacement,
      correctionSequence: reviewedPlacement ? cycle.sequence : undefined,
    }
  }
  return { journey, portfolio: approvedPortfolio, reviewedPlacement }
}

function approvedScenarios(value: ApprovedInput) {
  return value.portfolio.scenarios.filter(scenario =>
    scenario.decisions.some(decision => decision.decision === 'APPROVED'),
  )
}

function inputArtifacts(
  value: ApprovedInput,
  resources: AutomationResourceAuthority,
): AssignmentManifest['inputArtifacts'] {
  return [
    ...(value.remediation
      ? [
          {
            kind: 'REMEDIATION_APPROVAL' as const,
            artifactId: `remediation:${value.remediation.reportRevisionId}`,
            contentHash: hash(value.remediation),
          },
        ]
      : []),
    {
      kind: 'SCENARIO_PORTFOLIO_REVISION' as const,
      artifactId: value.portfolio.artifactId,
      revisionId: value.portfolio.artifactRevisionId,
      contentHash: value.portfolio.contentHash,
    },
    ...approvedScenarios(value).map(scenario => ({
      kind: 'SCENARIO_REVISION' as const,
      artifactId: scenario.stableScenarioId,
      revisionId: scenario.scenarioRevisionId,
      contentHash: scenario.contentHash,
    })),
    {
      kind: 'RESOURCE_RESOLUTION_BUNDLE' as const,
      artifactId: value.portfolio.id,
      contentHash: resources.resourceResolutionHash,
    },
  ].sort((left, right) => json(left).localeCompare(json(right))) as AssignmentManifest['inputArtifacts']
}

async function automationResourceAuthority(value: ApprovedInput, db: Db): Promise<AutomationResourceAuthority> {
  const discovery = await db.qualityJourneyDiscoveryRevision.findUnique({
    where: { id: value.portfolio.discoveryRevisionId },
    select: {
      journeyId: true,
      targetProjectId: true,
      status: true,
      resourceResolutionHash: true,
      resourceResolutionJson: true,
    },
  })
  if (
    !discovery ||
    discovery.journeyId !== value.journey.id ||
    discovery.targetProjectId !== value.journey.targetProjectId ||
    discovery.status !== 'COMPLETED' ||
    !discovery.resourceResolutionHash ||
    !discovery.resourceResolutionJson
  )
    throw new ServiceError(
      'Automator materialization requires the exact completed Resource Resolution Bundle.',
      'CONFLICT',
    )
  const bundle = resourceResolutionBundleSchema.parse(JSON.parse(discovery.resourceResolutionJson))
  if (hash(bundle) !== discovery.resourceResolutionHash)
    throw new ServiceError('The frozen Resource Resolution Bundle has changed.', 'CONFLICT')
  const destination = bundle.reusable.find(
    resource => resource.resourceKind === 'MODULE' && resource.resourceId === `module:${bundle.destinationModuleId}`,
  )
  if (!destination)
    throw new ServiceError('Automator materialization requires a compatible frozen destination module.', 'CONFLICT')
  const repair = value.remediation?.verifiedExploreRepair
  const repairStep = `step:${exploreWaitOperation}:1`
  const repairOperation = `operation:${exploreWaitOperation}:1`
  const allowedResourceIds = [
    ...new Set([
      ...bundle.reusable.map(resource => resource.resourceId),
      ...(repair ? [repairStep, repairOperation] : []),
    ]),
  ].sort()
  const frozenScope = await db.qualityJourneyDiscoveryRevision.findUniqueOrThrow({
    where: { id: value.portfolio.discoveryRevisionId },
    select: { resourceScopeJson: true },
  })
  const frozenScopeContents = JSON.parse(frozenScope.resourceScopeJson) as {
    resources: Array<{ id: string; contentHash: string }>
  }
  const frozenResourceHashes = frozenScopeContents.resources
    .filter(resource => allowedResourceIds.includes(resource.id))
    .map(resource => ({ id: resource.id, contentHash: resource.contentHash }))
    .sort((left, right) => left.id.localeCompare(right.id))
  if (frozenResourceHashes.length !== allowedResourceIds.length)
    throw new ServiceError('Automator materialization has incomplete frozen Resource Explorer authority.', 'CONFLICT')
  const operationReferences = new Set(
    bundle.reusable.filter(resource => resource.resourceKind === 'OPERATION').map(resource => resource.resourceId),
  )
  if (repair) {
    const operation = defaultOperationDefinitions.find(row => row.id === exploreWaitOperation && row.version === '1')
    if (
      !operation ||
      frozenResourceHashes.find(resource => resource.id === repairOperation)?.contentHash !== hash(operation)
    )
      throw new ServiceError('Timing repair requires the exact frozen wait operation.', 'CONFLICT')
    operationReferences.add(repairOperation)
  }
  // A manual successor may consume the exact canonical operation already pinned by
  // an approved READY definition, only with its original frozen Discovery hash.
  const manual =
    value.journey.hostingMode === 'APP_SERVER_LOCAL_V1'
      ? await db.qualityJourneyWorkAttempt.findFirst({
          where: {
            workItemId: { in: JSON.parse(value.journey.activeWorkItemIdsJson) as string[] },
            replacesAttemptId: { not: null },
            externalAdmittedAt: { not: null },
          },
          orderBy: { attempt: 'desc' },
        })
      : null
  const directed = manual && (await readExploreSuccessorEvidence(manual, db))
  let manualObservation = Boolean(manual && !directed)
  if (manual && !directed)
    await assertOperatorAutomationLocatorAuthority(
      {
        journeyId: value.journey.id,
        targetProjectId: value.journey.targetProjectId,
        workItemId: manual.workItemId,
        attemptId: manual.id,
      },
      db,
    )
  else if (!manual && value.journey.hostingMode === 'APP_SERVER_LOCAL_V1') {
    // Read-only recovery observation never claims/admits work or grants
    // submission authority. Its leaf module has no mutation-service dependency.
    const recovery = await import('./app-managed-automation-manual-recovery-observation')
    const observedScope = { journeyId: value.journey.id, targetProjectId: value.journey.targetProjectId }
    manualObservation = Boolean(
      (await recovery.getAppManagedAutomatorManualRecovery(observedScope, db)) ??
      (await recovery.observePendingManualAutomationRecovery(observedScope, db)),
    )
  }
  if (manualObservation) {
    const definitions = await db.stepDefinition.findMany({
      where: {
        status: 'ready',
        OR: bundle.reusable
          .filter(row => row.resourceKind === 'STEP_DEFINITION')
          .map(row => {
            const [, id, version] = row.resourceId.split(':')
            return { id, version }
          }),
      },
      include: { executionBinding: true },
    })
    const ready = readyDefinitionIndex(definitions)
    for (const { definition } of ready.values()) {
      const ref = `step:${definition.identity.id}:${definition.identity.version}`
      if (
        frozenResourceHashes.find(resource => resource.id === ref)?.contentHash !==
        computeStepDefinitionHashes(definition).definitionHash
      )
        throw new ServiceError('Manual preparation requires the exact approved READY definition bytes.', 'CONFLICT')
      if (definition.execution.kind !== 'operation') continue
      const execution = definition.execution
      const operation = defaultOperationDefinitions.find(
        row =>
          row.id === definition.identity.id &&
          row.version === definition.identity.version &&
          row.handler.id === execution.handlerId &&
          row.handler.version === execution.handlerVersion,
      )
      if (!operation) continue
      const operationRef = `operation:${operation.id}:${operation.version}`
      const frozen = frozenScopeContents.resources.find(row => row.id === operationRef)
      if (!frozen || frozen.contentHash !== hash(operation))
        throw new ServiceError('Manual preparation requires the exact frozen canonical operation bytes.', 'CONFLICT')
      operationReferences.add(operationRef)
      if (!frozenResourceHashes.some(row => row.id === operationRef))
        frozenResourceHashes.push({ id: operationRef, contentHash: frozen.contentHash })
    }
    frozenResourceHashes.sort((a, b) => a.id.localeCompare(b.id))
  }
  return {
    discoveryRevisionId: value.portfolio.discoveryRevisionId,
    resourceResolutionHash: discovery.resourceResolutionHash,
    resolution: bundle,
    destinationModuleId: bundle.destinationModuleId,
    allowedResourceIds,
    stepDefinitionReferences: new Set([
      ...bundle.reusable
        .filter(resource => resource.resourceKind === 'STEP_DEFINITION')
        .map(resource => resource.resourceId),
      ...(repair ? [repairStep] : []),
    ]),
    locatorIds: new Set(
      bundle.reusable.filter(resource => resource.resourceKind === 'LOCATOR').map(resource => resource.resourceId),
    ),
    operationReferences,
    frozenResourceHashes,
  }
}

async function scope(value: ApprovedInput, db: Db) {
  const resources = await automationResourceAuthority(value, db)
  const scenarioDecisions = approvedScenarios(value).map(scenario => {
    // A portfolio may deliberately contain rejected scenarios. The frozen
    // Automator authority is only the exact approved decision for each input.
    const decision = scenario.decisions.find(candidate => candidate.decision === 'APPROVED')!
    return {
      scenarioRevisionId: scenario.scenarioRevisionId,
      contentHash: scenario.contentHash,
      behavioralIntentHash: scenario.behavioralIntentHash,
      decisionId: decision.id,
      decisionHash: decision.contentHash,
    }
  })
  const frozen = {
    ...(value.remediation ? { remediation: value.remediation } : {}),
    journeyId: value.journey.id,
    targetProjectId: value.journey.targetProjectId,
    cycleId: value.journey.activeCycleId,
    portfolioRevisionId: value.portfolio.artifactRevisionId,
    portfolioHash: value.portfolio.contentHash,
    approvedIntentHash: value.portfolio.approvedIntentHash,
    decisionSetHash: value.portfolio.decisionSetHash,
    resourceResolutionHash: resources.resourceResolutionHash,
    destinationModuleId: resources.destinationModuleId,
    allowedResourceIds: resources.allowedResourceIds,
    scenarioDecisions,
    operationCatalogHash: hash(defaultOperationDefinitions),
  }
  return {
    frozen,
    resources,
    inputHash: hash(frozen),
    scopeHash: hash({ ...frozen, scope: 'automator-materialization/v1' }),
  }
}

/** Called immediately after final Phase 5 approval. It gives Automator a
 * narrow, immutable assignment rather than allowing generic issuance to infer
 * a later catalog or scenario state. */
export async function ensureQualityJourneyAutomationForApprovedScenarios(
  input: { journeyId: string; targetProjectId: string },
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  if (typeof beforeWrite !== 'function')
    throw new ServiceError('Automation bootstrap requires its owning business write join.', 'UNAUTHORIZED')
  const target = await tx.targetProject.findUnique({
    where: { id: input.targetProjectId },
    select: { automationFramework: true },
  })
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1') {
    if (target?.automationFramework !== 'PLAYWRIGHT' && target?.automationFramework !== 'SELENIUM')
      throw new ServiceError('Choose the project native automation engine.', 'CONFLICT', 409)
  } else requireCompatibleProjectAutomation(input.targetProjectId, target?.automationFramework)
  const approved = await approvedInput(input.journeyId, input.targetProjectId, tx)
  const compiled = await scope(approved, tx)
  const initial = qualityJourneyWorkItemId(approved.journey.id, approved.journey.activeCycleId, 'AUTOMATOR')
  const repaired =
    approved.journey.designer &&
    (await tx.qualityJourneyWorkItem.findFirst({
      where: { id: initial, ...input, role: 'AUTOMATOR', status: 'SUPERSEDED', currentAttempt: 0 },
    }))
  const workItemId = repaired
    ? qualityJourneyWorkItemId(
        approved.journey.id,
        approved.journey.activeCycleId + ':' + approved.portfolio.id,
        'AUTOMATOR',
      )
    : initial

  const item = await issueQualityJourneySpecializedWorkItemWithBusinessJoinInTransaction(
    approved.journey,
    {
      id: workItemId,
      role: 'AUTOMATOR',
      inputHash: compiled.inputHash,
      inputArtifacts: inputArtifacts(approved, compiled.resources),
      authorizationScope: {
        allowedTargetRoutes: [],
        allowedResourceIds: compiled.resources.allowedResourceIds,
        scope: {
          permittedTools: ['catalog.search', 'automation.write', 'runtime-capsule.publish'],
          permittedCommands: ['work.output.submit'],
          filesystemPaths: [],
          networkOrigins: [],
          credentialGrantIds: [],
          targetAccess: 'NONE',
        },
      },
      completionCriteria: [
        'Materialize only exact approved scenario revisions.',
        'Persist source-revision, Step Definition, and operation catalog lineage.',
        'Write only to reviewed compatible destination modules in the frozen Resource Resolution Bundle.',
        'Prepare a typed capsule without creating a TestRun or RuntimeCapsule.',
      ],
    },
    tx,
    beforeWrite,
  )
  await setQualityJourneyActiveWorkItemsWithBusinessJoinInTransaction(approved.journey.id, [item.id], tx, beforeWrite)
  return { workItemId: item.id, inputHash: compiled.inputHash, scopeHash: compiled.scopeHash }
}

async function loadMaterializationReferences(
  request: Pick<AutomationMaterializationRequest, 'targetProjectId'>,
  resources: AutomationResourceAuthority,
  db: Prisma.TransactionClient,
) {
  return Promise.all([
    db.module.findMany({
      where: {
        id: { in: resources.allowedResourceIds.filter(id => id.startsWith('module:')).map(id => id.slice(7)) },
        targetProjectId: request.targetProjectId,
        archivedAt: null,
      },
      select: { id: true, name: true, updatedAt: true },
    }),
    db.stepDefinition.findMany({
      where: {
        status: 'ready',
        OR: [...resources.stepDefinitionReferences].map(reference => {
          const [, id, version] = reference.split(':')
          return { id, version }
        }),
      },
      select: {
        id: true,
        version: true,
        definitionHash: true,
        definitionJson: true,
        executionBinding: { select: { bindingJson: true, bindingHash: true } },
      },
      orderBy: [{ id: 'asc' }, { version: 'asc' }],
    }),
    db.locator.findMany({
      where: {
        targetProjectId: request.targetProjectId,
        id: { in: [...resources.locatorIds].map(reference => reference.slice('locator:'.length)) },
      },
      select: { id: true, value: true, updatedAt: true, targetProjectId: true },
    }),
  ])
}

function assertFrozenResourceContent(
  resources: AutomationResourceAuthority,
  modules: Array<{ id: string; name: string; updatedAt: Date }>,
  definitions: Array<{ id: string; version: string; definitionHash?: string }>,
  locators: Array<{ id: string; value: string; updatedAt: Date; targetProjectId: string }>,
) {
  const current = new Map<string, string>()
  for (const destination of modules) current.set(`module:${destination.id}`, hash(destination))
  for (const definition of definitions)
    if (definition.definitionHash) current.set(`step:${definition.id}:${definition.version}`, definition.definitionHash)
  for (const locator of locators) current.set(`locator:${locator.id}`, hash(locator))
  for (const operation of defaultOperationDefinitions)
    current.set(`operation:${operation.id}:${operation.version}`, hash(operation))
  if (resources.frozenResourceHashes.some(resource => current.get(resource.id) !== resource.contentHash))
    throw new ServiceError('Automator materialization resource authority is stale or mutated.', 'CONFLICT')
}

/** Current assignment inputs only. Locator values remain with Appraise. */
export async function readInternalAutomatorAssignment(
  journey: QualityJourney,
  item: QualityJourneyWorkItem,
  tx: Prisma.TransactionClient,
) {
  assertInternalScenarioAutomationAssignment(journey, item, 'AUTOMATOR', 'AUTOMATION')
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, item)
  const approved = await approvedInput(journey.id, journey.targetProjectId, tx)
  // A correction retains the original approved scenario and Discovery lineage.
  const discoveryCycleId = approved.remediation ? approved.portfolio.cycleId : journey.activeCycleId
  const { revision } = await readCompletedInternalDiscovery(journey, tx, discoveryCycleId)
  if (
    approved.portfolio.discoveryRevisionId !== revision.id ||
    approved.portfolio.discoveryCompletionHash !== revision.completionHash
  )
    throw new ServiceError('Automator assignment does not bind accepted Discovery.', 'CONFLICT')
  const { frozen, resources, inputHash, scopeHash } = await scope(approved, tx)
  const refs = inputArtifacts(approved, resources)
  if (item.inputHash !== inputHash || json(JSON.parse(item.inputArtifactRefsJson)) !== json(refs))
    throw new ServiceError(
      'Automator assignment does not bind current approved scenario and resource authority.',
      'CONFLICT',
    )
  const artifact = await tx.qualityJourneyArtifact.findFirstOrThrow({
    where: {
      journeyId: journey.id,
      targetProjectId: journey.targetProjectId,
      kind: 'SCENARIO_PORTFOLIO_REVISION',
      artifactId: approved.portfolio.artifactId,
      revisionId: approved.portfolio.artifactRevisionId,
      contentHash: approved.portfolio.contentHash,
    },
  })
  const portfolio = scenarioPortfolioSchema.parse(JSON.parse(artifact.artifactJson))
  if (hashScenarioPortfolio(portfolio) !== approved.portfolio.contentHash)
    throw new ServiceError('Approved Scenario Portfolio content has changed.', 'CONFLICT')
  const scenarios = approvedScenarios(approved).map(row => {
    const scenario = portfolio.scenarios.find(candidate => candidate.scenarioRevisionId === row.scenarioRevisionId)
    if (
      !scenario ||
      hash(scenario) !== row.contentHash ||
      json(scenario.behavioralIntent) !== row.behavioralIntentJson ||
      json(scenario.enrichment) !== row.enrichmentJson
    )
      throw new ServiceError('Approved scenario revision content has changed.', 'CONFLICT')
    return scenario
  })
  const designPlans = await currentDesignPlans(
    { journeyId: journey.id, targetProjectId: journey.targetProjectId, discoveryRevisionId: revision.id },
    tx,
  )
  const [modules, definitions, locators] = await loadMaterializationReferences(item, resources, tx)
  assertFrozenResourceContent(resources, modules, definitions, locators)
  return {
    inputHash,
    scopeHash,
    scope: frozen,
    inputArtifacts: refs,
    scenarios,
    ...(designPlans ? { designPlans } : {}),
    resourceBindings: resources.frozenResourceHashes,
    stepDefinitions: [...readyDefinitionIndex(definitions).values()].map(({ definition }) => ({
      definition,
      definitionHash: computeStepReferenceHash(definition),
    })),
    operations: defaultOperationDefinitions.filter(operation =>
      resources.operationReferences.has(`operation:${operation.id}:${operation.version}`),
    ),
  }
}

function parseAndValidateScenarioIntent(scenario: ApprovedScenario, proposal: AutomationProposal): ScenarioIntent {
  const intent = JSON.parse(scenario.behavioralIntentJson) as ScenarioIntent
  if (
    proposal.scenarioRevisionId !== scenario.scenarioRevisionId ||
    !preservesOrderedScenarioSteps(
      intent.steps.map(step => step.stepId),
      proposal.steps.map(step => step.sourceScenarioStepId),
    )
  )
    throw new ServiceError('Automator proposal does not preserve exact source scenario step IDs and order.', 'CONFLICT')
  return intent
}

function readyDefinitionIndex(
  definitions: Array<{
    id: string
    version: string
    definitionHash: string
    definitionJson: string
    executionBinding: { bindingJson: string; bindingHash: string } | null
  }>,
): Map<string, ReadyDefinition> {
  return new Map(
    definitions.map(row => {
      const definition = stepDefinitionSchema.parse(JSON.parse(row.definitionJson))
      const hashes = computeStepDefinitionHashes(definition)
      if (row.definitionHash !== hashes.definitionHash)
        throw new ServiceError('Automator Step Definition content hash is stale or forged.', 'CONFLICT')
      const execution = row.executionBinding
        ? stepExecutionBindingSchema.parse(JSON.parse(row.executionBinding.bindingJson))
        : null
      if (
        !execution ||
        row.executionBinding!.bindingHash !== hashes.executionHash ||
        stepDefinitionContentHash(execution) !== hashes.executionHash ||
        json(execution) !== json(definition.execution)
      )
        throw new ServiceError('Automator Step Definition execution binding is stale or forged.', 'CONFLICT')
      return [`${row.id}:${row.version}`, { definition, execution }]
    }),
  )
}

function resolvedStepDefinition(
  mapping: AutomationProposal['steps'][number],
  definitions: Map<string, ReadyDefinition>,
) {
  const resolved = definitions.get(`${mapping.stepDefinition.id}:${mapping.stepDefinition.version}`)
  if (!resolved || computeStepReferenceHash(resolved.definition) !== mapping.stepDefinition.definitionHash)
    throw new ServiceError('Automator proposal references a missing, stale, or non-ready Step Definition.', 'CONFLICT')
  return resolved
}

function canonicalOperation(mapping: AutomationProposal['steps'][number], operationReferences: ReadonlySet<string>) {
  const reference = `operation:${mapping.operation.id}:${mapping.operation.version}`
  if (!operationReferences.has(reference))
    throw new ServiceError(
      'Automator proposal operation is outside the compatible Resource Explorer authority.',
      'CONFLICT',
    )
  const operation = defaultOperationDefinitions.find(
    candidate => candidate.id === mapping.operation.id && candidate.version === mapping.operation.version,
  )
  if (!operation || json(operation.handler) !== json(mapping.operation.handler))
    throw new ServiceError('Automator proposal references an unknown or stale canonical operation.', 'CONFLICT')
  return operation
}

function validateExecutionBinding(
  mapping: AutomationProposal['steps'][number],
  execution: ReadyDefinition['execution'],
) {
  if (
    execution?.kind !== 'operation' ||
    execution.handlerId !== mapping.operation.handler.id ||
    execution.handlerVersion !== mapping.operation.handler.version
  )
    throw new ServiceError(
      'Automator proposal operation does not match the selected Step Definition execution binding.',
      'CONFLICT',
    )
}

function addParameterInputs(
  mapping: AutomationProposal['steps'][number],
  operation: (typeof defaultOperationDefinitions)[number],
) {
  const supplied = new Set<string>()
  for (const parameter of mapping.parameters) {
    const input = operation.inputs.find(candidate => candidate.name === parameter.name)
    if (!input || input.type === 'locator' || input.type !== parameter.type || supplied.has(parameter.name))
      throw new ServiceError('Automator parameters do not match the selected operation contract.', 'CONFLICT')
    supplied.add(parameter.name)
  }
  return supplied
}

function addTestDataInputs(
  mapping: AutomationProposal['steps'][number],
  operation: (typeof defaultOperationDefinitions)[number],
  supplied: Set<string>,
) {
  for (const requirement of mapping.testData) {
    const input = operation.inputs.find(candidate => candidate.name === requirement.key)
    if (!input || input.type === 'locator' || input.type !== requirement.type || supplied.has(requirement.key))
      throw new ServiceError('Automator test data does not match the selected operation contract.', 'CONFLICT')
    supplied.add(requirement.key)
  }
}

function addLocatorInputs(
  mapping: AutomationProposal['steps'][number],
  operation: (typeof defaultOperationDefinitions)[number],
  knownLocators: Set<string>,
  supplied: Set<string>,
) {
  try {
    validateAutomationLocatorSemantics(operation.id, mapping.locatorRequirements)
  } catch (error) {
    throw new ServiceError(
      error instanceof Error ? error.message : 'Automation locator semantics are invalid.',
      'CONFLICT',
    )
  }
  for (const requirement of mapping.locatorRequirements) {
    if (requirement.locatorId && !knownLocators.has(requirement.locatorId))
      throw new ServiceError('Automator locator requirement is missing or belongs to another target.', 'CONFLICT')
    const input = operation.inputs.find(candidate => candidate.name === requirement.parameterName)
    if (!input || (requirement.runtimeParameter && input.type !== 'locator'))
      throw new ServiceError(
        'Automator runtime locator parameter is not permitted by the selected operation.',
        'CONFLICT',
      )
    if (input.type !== 'locator' || supplied.has(requirement.parameterName))
      throw new ServiceError(
        'Automator locator requirement does not match the selected operation contract.',
        'CONFLICT',
      )
    supplied.add(requirement.parameterName)
  }
}

function materializeStep(
  source: ScenarioIntent['steps'][number],
  mapping: AutomationProposal['steps'][number],
  definitions: Map<string, ReadyDefinition>,
  knownLocators: Set<string>,
  operationReferences: ReadonlySet<string>,
): MappedStep {
  const resolved = resolvedStepDefinition(mapping, definitions)
  const operation = canonicalOperation(mapping, operationReferences)
  validateExecutionBinding(mapping, resolved.execution)
  const supplied = addParameterInputs(mapping, operation)
  addTestDataInputs(mapping, operation, supplied)
  addLocatorInputs(mapping, operation, knownLocators, supplied)
  if (operation.inputs.some(input => input.required && !supplied.has(input.name)))
    throw new ServiceError('Automator proposal omits a required operation input.', 'CONFLICT')
  const inputs = Object.fromEntries([
    ...mapping.parameters.map(parameter => [parameter.name, parameter.value]),
    ...mapping.testData.map(requirement => [requirement.key, requirement.value]),
    ...mapping.locatorRequirements.map(requirement => [
      requirement.parameterName,
      requirement.locatorId ?? requirement.requirementId,
    ]),
  ])
  const invocation = stepInvocationSchema.parse({
    step: mapping.stepDefinition,
    inputs,
    presentation: { keyword: 'Then', description: source.expected },
  })
  validateStepInvocationInputs(resolved.definition, invocation.inputs)
  return { source, mapping, definition: resolved.definition, operation, invocation }
}

function materializeSteps(
  proposal: AutomationProposal,
  intent: ScenarioIntent,
  definitions: Map<string, ReadyDefinition>,
  knownLocators: Set<string>,
  operationReferences: ReadonlySet<string>,
  verifiedDesign: boolean,
) {
  const mapped = proposal.steps.map(mapping =>
    materializeStep(
      intent.steps.find(step => step.stepId === mapping.sourceScenarioStepId)!,
      mapping,
      definitions,
      knownLocators,
      operationReferences,
    ),
  )
  assertApplicationPageEstablished(mapped)
  for (const check of intent.coverageChecks ?? []) {
    const step = intent.steps[check.assertionStepIndex]
    if (
      !step ||
      !proposal.steps.some(
        mapping => mapping.sourceScenarioStepId === step.stepId && /\.assertions?\./.test(mapping.operation.id),
      )
    )
      throw new ServiceError(
        'A required outcome has no executable assertion. Revise the scenario before running it.',
        'CONFLICT',
      )
  }
  if (!verifiedDesign) assertApprovedBrowserAssertions(intent.steps, proposal.steps)
  return mapped
}

// The observed element checks need an established application page. Keep this
// preparation guard outside frozen operation definitions and their hashes.
const applicationPageRequiredOperations = new Set([
  'browser.wait.wait.for.element',
  'browser.text.assertion.assert.element.equals.text',
])

function assertApplicationPageEstablished(steps: readonly MappedStep[]) {
  let established = false
  for (const step of steps) {
    if (
      (step.operation.pageContext === 'requires' || applicationPageRequiredOperations.has(step.operation.id)) &&
      !established
    )
      throw new ServiceError(
        'Automator proposal must establish the application page before checking an element in this scenario.',
        'CONFLICT',
      )
    if (step.operation.pageContext === 'establishes') established = true
  }
}

async function findMaterializationReplay(
  request: AutomationMaterializationRequest,
  scenario: ApprovedScenario,
  proposal: AutomationProposal,
  requestHash: string,
  replayKey: string,
  db: Prisma.TransactionClient,
) {
  const materializationHash = materializationContentHash(request, proposal)
  const idempotencyReceipt = await db.qualityJourneyAutomationMaterialization.findFirst({
    where: { journeyId: request.journeyId, idempotencyKey: replayKey },
    include: { preparedCapsule: true },
  })
  if (idempotencyReceipt) {
    if (idempotencyReceipt.requestHash !== requestHash)
      throw new ServiceError('Automator materialization idempotency key was reused with different input.', 'CONFLICT')
    if (idempotencyReceipt.status === 'FAILED') {
      const failure = idempotencyReceipt.failureJson
        ? (JSON.parse(idempotencyReceipt.failureJson) as { message?: string })
        : null
      throw new ServiceError(
        failure?.message ?? 'Automator materialization previously failed for this exact request.',
        'CONFLICT',
        409,
        { failureKind: idempotencyReceipt.failureKind ?? 'AUTOMATION_ERROR', replayed: true },
      )
    }
    return idempotencyReceipt
  }
  return db.qualityJourneyAutomationMaterialization
    .findFirst({
      where: {
        journeyId: request.journeyId,
        scenarioRevisionId: scenario.scenarioRevisionId,
        inputHash: request.expectedInputHash,
        status: 'MATERIALIZED',
      },
      include: { preparedCapsule: true },
    })
    .then(receipt => {
      if (receipt && receipt.materializationHash !== materializationHash)
        throw new ServiceError(
          'Automator materialization input conflicts with immutable approved-scenario output.',
          'CONFLICT',
        )
      return receipt
    })
}

function materializationContentHash(request: AutomationMaterializationRequest, proposal: AutomationProposal) {
  return hash({
    journeyId: request.journeyId,
    targetProjectId: request.targetProjectId,
    expectedInputHash: request.expectedInputHash,
    expectedScopeHash: request.expectedScopeHash,
    workItemId: request.workItemId,
    attemptId: request.attemptId,
    leaseId: request.leaseId,
    scenario: proposal,
  })
}

type TargetCase = {
  id: string
  title: string
  description: string
  TestSuite: Array<{ id: string; name: string; description: string | null; moduleId: string; targetProjectId: string }>
  steps: Array<{ order: number; gherkinStep: string; label: string; icon: string; invocationJson: string }>
}

function expectedTargetSteps(mappedSteps: MappedStep[]) {
  return mappedSteps.map((mapped, order) => ({
    order,
    gherkinStep: executableScenarioAction(
      mappedSteps.filter(step => step.source.stepId === mapped.source.stepId).length > 1
        ? `${mapped.source.action} [operation ${order + 1}: ${mapped.definition.intent.title}]`
        : mapped.source.action,
      mapped.invocation.presentation?.keyword,
    ),
    label: mapped.source.expected,
    icon: 'VALIDATION' as const,
    invocationJson: canonicalStepDefinitionJson(mapped.invocation),
  }))
}

function executableScenarioAction(action: string, keyword: 'Given' | 'When' | 'Then' | 'And' | undefined) {
  if (!action || action !== action.trim() || /[\r\n\u2028\u2029]/.test(action))
    throw new ServiceError('Automator approved scenario action must be a single Gherkin line.', 'CONFLICT')
  if (/^(?:Given|When|Then|And|But) \S/.test(action)) return action
  if (/^(?:Given|When|Then|And|But)(?:\s|$)/.test(action) || !keyword)
    throw new ServiceError('Automator approved scenario action needs an executable Gherkin keyword.', 'CONFLICT')
  return `${keyword} ${action}`
}

function targetBindingPacket(
  targetProjectId: string,
  moduleId: string,
  suite: AutomationTargetBinding['suite'],
  testCase: { id: string; title: string; description: string },
  steps: AutomationTargetBinding['testCase']['steps'],
): AutomationTargetBinding {
  return automationTargetBindingSchema.parse({
    schemaVersion: 'appraise.quality-journey/v1',
    targetProjectId,
    moduleId,
    suite,
    testCase: { ...testCase, steps },
  })
}

function isUniqueConflict(error: unknown) {
  return Boolean(error && typeof error === 'object' && (error as { code?: unknown }).code === 'P2002')
}

function bindingMatchesCandidate(
  testCase: TargetCase,
  request: AutomationMaterializationRequest,
  intent: ScenarioIntent,
  moduleId: string,
  steps: ReturnType<typeof expectedTargetSteps>,
) {
  if (testCase.TestSuite.length !== 1 || testCase.steps.length !== steps.length) return false
  const suite = testCase.TestSuite[0]!
  if (
    suite.targetProjectId !== request.targetProjectId ||
    suite.moduleId !== moduleId ||
    suite.name !== intent.title ||
    suite.description !== intent.narrative
  )
    return false
  return testCase.steps.every((step, index) => json(step) === json(steps[index]))
}

async function loadTargetCase(id: string, targetProjectId: string, db: Prisma.TransactionClient) {
  return db.testCase.findFirst({
    where: { id, targetProjectId },
    include: {
      TestSuite: { select: { id: true, name: true, description: true, moduleId: true, targetProjectId: true } },
      steps: {
        select: { order: true, gherkinStep: true, label: true, icon: true, invocationJson: true },
        orderBy: { order: 'asc' },
      },
    },
  })
}

function assertReusableTarget(
  existingCase: Awaited<ReturnType<typeof loadTargetCase>>,
  request: AutomationMaterializationRequest,
  intent: ScenarioIntent,
  moduleId: string,
  steps: ReturnType<typeof expectedTargetSteps>,
): asserts existingCase is NonNullable<Awaited<ReturnType<typeof loadTargetCase>>> {
  if (existingCase?.archivedAt)
    throw new ServiceError(
      'This approved behavior is bound to an archived test. Review the retired test before reusing it.',
      'CONFLICT',
    )
  if (!existingCase || !bindingMatchesCandidate(existingCase, request, intent, moduleId, steps))
    throw new ServiceError(
      'Durable target materialization binding no longer matches its canonical content.',
      'CONFLICT',
    )
}

async function resolveDurableTargetBinding(
  durable: NonNullable<
    Awaited<ReturnType<Prisma.TransactionClient['qualityJourneyAutomationTargetBinding']['findFirst']>>
  >,
  request: AutomationMaterializationRequest,
  intent: ScenarioIntent,
  moduleId: string,
  steps: ReturnType<typeof expectedTargetSteps>,
  semanticHash: string,
  resources: AutomationResourceAuthority,
  db: Prisma.TransactionClient,
  ownScope: E2BusinessScope | null,
) {
  if (!ownScope)
    throw new ServiceError(
      'Legacy Automator cannot add an unsupported retained materialization owner to a durable target.',
      'CONFLICT',
      409,
      { reason: 'UNSUPPORTED_LEGACY_MATERIALIZATION_OWNER_LINEAGE' },
    )
  await validateAutomationMaterializationOwnersInTransaction(db, { scope: ownScope, targetBindingId: durable.id })
  const existingCase = await loadTargetCase(durable.testCaseId, request.targetProjectId, db)
  assertReusableTarget(existingCase, request, intent, moduleId, steps)
  const suite = existingCase.TestSuite[0]!
  const binding = targetBindingPacket(
    request.targetProjectId,
    moduleId,
    { id: suite.id, name: suite.name, description: suite.description },
    { id: existingCase.id, title: existingCase.title, description: existingCase.description },
    steps,
  )
  const hashes = targetHashes(binding)
  if (
    durable.bindingJson !== json(binding) ||
    durable.suiteHash !== hashes.suiteHash ||
    durable.testCaseHash !== hashes.testCaseHash ||
    durable.stepHash !== hashes.stepHash ||
    durable.resourceHashJson !== json(resources.frozenResourceHashes)
  )
    throw new ServiceError('Durable target materialization binding hash is incompatible.', 'CONFLICT')
  return { suite, testCase: existingCase, binding, semanticHash, targetBindingId: durable.id }
}

type PlannedMaterializationTarget = {
  suite: { id: string; name: string; description: string | null }
  testCase: { id: string; title: string; description: string }
  binding: AutomationTargetBinding
  semanticHash: string
  targetBindingId: string
  fresh: boolean
  steps: Array<ReturnType<typeof expectedTargetSteps>[number] & { id: string }>
}
type RetainedAutomationMaterialization = Prisma.QualityJourneyAutomationMaterializationGetPayload<{
  include: { preparedCapsule: true }
}>
type MaterializationResult = { materialization: RetainedAutomationMaterialization; replayed: boolean }
type PlannedMaterialization = {
  scenario: ApprovedScenario
  proposal: AutomationProposal
  requestHash: string
} & (
  | { replay: RetainedAutomationMaterialization; fresh: null }
  | {
      replay: null
      fresh: { materializationId: string; mappedSteps: MappedStep[]; target: PlannedMaterializationTarget }
    }
)

async function planMaterializationTarget(
  request: AutomationMaterializationRequest,
  intent: ScenarioIntent,
  mappedSteps: MappedStep[],
  materializationId: string,
  moduleId: string,
  resources: AutomationResourceAuthority,
  tx: Prisma.TransactionClient,
  ownScope: E2BusinessScope | null,
  targets: Map<string, PlannedMaterializationTarget>,
): Promise<PlannedMaterializationTarget> {
  const steps = expectedTargetSteps(mappedSteps)
  const suite = { id: idFor('suite', materializationId), name: intent.title, description: intent.narrative }
  const testCase = { id: idFor('case', materializationId), title: intent.title, description: intent.narrative }
  const provisional = targetBindingPacket(request.targetProjectId, moduleId, suite, testCase, steps)
  const semanticHash = targetSemanticHash(provisional)
  const planned = targets.get(semanticHash)
  if (planned) return planned
  const durable = await tx.qualityJourneyAutomationTargetBinding.findFirst({
    where: { targetProjectId: request.targetProjectId, semanticHash },
  })
  let target: PlannedMaterializationTarget
  if (durable) {
    const existing = await resolveDurableTargetBinding(
      durable,
      request,
      intent,
      moduleId,
      steps,
      semanticHash,
      resources,
      tx,
      ownScope,
    )
    target = { ...existing, fresh: false, steps: [] }
  } else {
    target = {
      suite,
      testCase,
      binding: provisional,
      semanticHash,
      targetBindingId: idFor('target-binding', materializationId),
      fresh: true,
      steps: steps.map((step, index) => ({ id: idFor('step', materializationId, String(index)), ...step })),
    }
  }
  targets.set(semanticHash, target)
  return target
}

/** Only form new groups from the exact approved, currently authorized subset. An existing
 * singleton always retains its suite. A grouped binding remains immutable: equivalent groups
 * reuse their complete packet, never adopt by a mutable name or add to a retained suite. */
async function groupNewManagedTargets(
  request: AutomationMaterializationRequest,
  distinguishLive: boolean,
  plans: PlannedMaterialization[],
  resources: AutomationResourceAuthority,
  tx: Prisma.TransactionClient,
  ownScope: E2BusinessScope | null,
) {
  const byRevision = new Map(plans.map(plan => [plan.scenario.scenarioRevisionId, plan]))
  const groups = reviewedPlacements(
    plans.map(plan => plan.scenario),
    resources.resolution,
    distinguishLive,
  )
  if (!groups) throw new ServiceError('Review one compatible destination module for each scenario.', 'CONFLICT')
  for (const group of groups) {
    const members = group.scenarioRevisionIds.map(id => byRevision.get(id)!)
    if (members.length < 2 || members.every(plan => plan.replay)) continue
    if (members.some(plan => !plan.fresh?.target.fresh))
      throw new ServiceError('The reviewed group overlaps an existing test. Review its original placement.', 'CONFLICT')
    const originals = members.map(plan => plan.fresh!.target)
    // Repeated identical authored checks are still one semantic test, not duplicate cases.
    const distinct = new Set(originals.map(target => target.semanticHash)).size
    if (group.sharedTarget && distinct === 1) continue
    if (group.sharedTarget || distinct !== originals.length)
      throw new ServiceError('Review duplicate scenarios before preparing this group.', 'CONFLICT')
    const groupHash = hash(originals.map(target => target.semanticHash).sort())
    const suiteId = idFor('suite-group-v1', request.targetProjectId, group.moduleId, groupHash)
    const testCases = originals.map((target, index) => ({
      ...target.testCase,
      title: group.caseTitles?.[index] ?? target.testCase.title,
      id: idFor('case-group-v1', suiteId, target.semanticHash),
    }))
    const suite: AutomationTargetBinding['suite'] = {
      id: suiteId,
      name: group.name,
      description: 'Prepared together from the same reviewed page or requirement set.',
      membership: { version: 'REVIEWED_REQUIREMENT_GROUP_V1', caseIds: testCases.map(test => test.id).sort() },
    }
    const provisional = originals.map((target, index) =>
      targetBindingPacket(
        request.targetProjectId,
        group.moduleId,
        suite,
        testCases[index]!,
        target.binding.testCase.steps,
      ),
    )
    const existing = await Promise.all(
      provisional.map(binding =>
        tx.qualityJourneyAutomationTargetBinding.findUnique({
          where: {
            targetProjectId_semanticHash: {
              targetProjectId: request.targetProjectId,
              semanticHash: targetSemanticHash(binding),
            },
          },
        }),
      ),
    )
    if (existing.some(Boolean) && !existing.every(Boolean))
      throw new ServiceError('A reviewed grouped suite has incomplete retained member bindings.', 'CONFLICT')
    if (existing.every(Boolean)) {
      if (!ownScope)
        throw new ServiceError('Grouped suite reuse requires a retained materialization owner.', 'CONFLICT')
      if (!(await currentReviewedGroup(tx, provisional[0]!)))
        throw new ServiceError('The reviewed grouped suite membership changed.', 'CONFLICT')
      for (const [index, row] of existing.entries()) {
        const retained = row!,
          packet = provisional[index]!,
          hashes = targetHashes(packet)
        await validateAutomationMaterializationOwnersInTransaction(tx, {
          scope: ownScope,
          targetBindingId: retained.id,
        })
        if (
          retained.bindingJson !== json(packet) ||
          retained.suiteId !== suite.id ||
          retained.testCaseId !== packet.testCase.id ||
          retained.suiteHash !== hashes.suiteHash ||
          retained.testCaseHash !== hashes.testCaseHash ||
          retained.stepHash !== hashes.stepHash ||
          retained.resourceHashJson !== json(resources.frozenResourceHashes)
        )
          throw new ServiceError('The reviewed grouped suite binding changed.', 'CONFLICT')
      }
    }
    for (const [index, member] of members.entries()) {
      const target = originals[index]!,
        binding = provisional[index]!,
        retained = existing[index]
      member.fresh!.target = {
        ...target,
        suite,
        testCase: testCases[index]!,
        binding,
        semanticHash: targetSemanticHash(binding),
        targetBindingId: retained?.id ?? idFor('target-binding-group-v1', suite.id, target.semanticHash),
        fresh: !retained,
        steps: retained
          ? []
          : target.steps.map((step, order) => ({
              ...step,
              id: idFor('step-group-v1', binding.testCase.id, String(order)),
            })),
      }
    }
  }
}

async function applyReviewedPlacement(
  approved: ApprovedInput,
  request: AutomationMaterializationRequest,
  plans: PlannedMaterialization[],
  resources: AutomationResourceAuthority,
  tx: Prisma.TransactionClient,
  ownScope: E2BusinessScope | null,
) {
  if (approved.reviewedPlacement && !approved.remediation) {
    await groupNewManagedTargets(request, approved.reviewedPlacement === 'current', plans, resources, tx, ownScope)
  }
  if (approved.reviewedPlacement) await assertDistinctNewTargets(request.targetProjectId, plans, tx)
}
async function assertDistinctNewTargets(
  targetProjectId: string,
  plans: PlannedMaterialization[],
  tx: Prisma.TransactionClient,
) {
  const targets = plans.flatMap(plan => (plan.fresh?.target.fresh ? [plan.fresh.target] : []))
  if (!targets.length) return
  const groups = new Map<string, { moduleId: string; name: string; titles: string[] }>()
  const distinct = new Map(targets.map(target => [target.semanticHash, target]))
  for (const { suite, testCase, binding } of distinct.values()) {
    const group = groups.get(suite.id) ?? { moduleId: binding.moduleId, name: suite.name, titles: [] }
    group.titles.push(testCase.title)
    groups.set(suite.id, group)
  }
  if (await placementConflicts(tx, targetProjectId, [...groups.values()]))
    throw new ServiceError(
      'A suite or scenario already uses this name in the reviewed module. Review its placement before preparing.',
      'CONFLICT',
    )
}

/** No target lookup or identity substitution occurs after the complete effect batch. */
async function insertPlannedMaterializationTarget(
  request: AutomationMaterializationRequest,
  target: PlannedMaterializationTarget,
  db: Prisma.TransactionClient,
  insertedSuites: Set<string>,
) {
  if (!insertedSuites.has(target.suite.id)) {
    const { id, name, description } = target.suite
    await db.testSuite.create({
      data: { id, name, description, moduleId: target.binding.moduleId, targetProjectId: request.targetProjectId },
    })
    insertedSuites.add(id)
  }
  await db.testCase.create({
    data: {
      ...target.testCase,
      targetProjectId: request.targetProjectId,
      TestSuite: { connect: { id: target.suite.id } },
      steps: { create: target.steps },
    },
  })
}

async function materializeOne(
  request: AutomationMaterializationRequest,
  approved: ApprovedInput,
  resources: AutomationResourceAuthority,
  plan: PlannedMaterialization,
  db: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  ownScope: E2BusinessScope | null,
  insertedTargets: Set<string>,
): Promise<MaterializationResult> {
  // The complete planning pass validated every E2 replay before any writer.
  if (plan.replay) return { materialization: plan.replay, replayed: true }
  const { materializationId, mappedSteps, target } = plan.fresh
  const createTargetBinding = target.fresh && !insertedTargets.has(target.semanticHash)
  if (createTargetBinding) {
    insertedTargets.add(target.semanticHash)
  }
  return persistMaterialization(
    {
      request,
      approved,
      resources,
      scenario: plan.scenario,
      proposal: plan.proposal,
      decision: plan.scenario.decisions.find(candidate => candidate.decision === 'APPROVED')!,
      requestHash: plan.requestHash,
      materializationId,
      suite: target.suite,
      testCase: target.testCase,
      binding: target.binding,
      semanticHash: target.semanticHash,
      targetBindingId: target.targetBindingId,
      createTargetBinding,
    },
    mappedSteps,
    db,
    beforeWrite,
    ownScope,
  )
}

type MaterializationPersistenceInput = {
  request: AutomationMaterializationRequest
  approved: ApprovedInput
  scenario: ApprovedScenario
  proposal: AutomationProposal
  decision: ApprovedScenario['decisions'][number]
  requestHash: string
  materializationId: string
  suite: { id: string }
  testCase: { id: string }
  binding: AutomationTargetBinding
  semanticHash: string
  targetBindingId: string
  createTargetBinding: boolean
  resources: AutomationResourceAuthority
}

async function persistMaterialization(
  value: MaterializationPersistenceInput,
  mappedSteps: MappedStep[],
  db: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  ownScope: E2BusinessScope | null,
) {
  const {
    request,
    approved,
    scenario,
    proposal,
    decision,
    requestHash,
    materializationId,
    suite,
    testCase,
    binding,
    semanticHash,
    targetBindingId,
  } = value
  if (value.resources.verifiedDesign) {
    await checkpoint(
      db,
      {
        journeyId: request.journeyId,
        targetProjectId: request.targetProjectId,
        discoveryRevisionId: value.resources.discoveryRevisionId,
        runId: request.attemptId,
      },
      'verify_scenario',
      'PREPARED',
      { materializationId, scenarioRevisionId: scenario.scenarioRevisionId, scenarioContentHash: scenario.contentHash },
    )
  }
  const locatorRequirements = mappedSteps.flatMap(step => step.mapping.locatorRequirements)
  const savedReferences = locatorRequirements.flatMap(requirement =>
    requirement.locatorId ? [requirement.locatorId] : [],
  )
  const savedLocators =
    !ownScope && savedReferences.length
      ? await captureSavedLocatorInventory(
          db,
          request.targetProjectId,
          value.resources.frozenResourceHashes
            .filter(resource => resource.id.startsWith('locator:'))
            .map(resource => resource.id.slice('locator:'.length)),
        )
      : undefined
  if (savedLocators) {
    assertSavedLocatorInventory(
      request.targetProjectId,
      savedLocators,
      savedReferences,
      value.resources.frozenResourceHashes,
    )
    const supplemental = locatorRequirements.flatMap(requirement =>
      requirement.reviewedSelector
        ? [{ id: requirement.requirementId, name: requirement.reviewedSelector.reason }]
        : [],
    )
    if (
      savedLocators.some(row =>
        supplemental.some(other => other.id === row.id || other.id === row.name || other.name === row.id),
      )
    )
      throw new ServiceError('Saved and supplemental locator bindings collide.', 'CONFLICT', 409)
  }
  const manifest = {
    schemaVersion: 'appraise.quality-journey/v1',
    kind: 'PREPARED_RUNTIME_CAPSULE',
    materializationId,
    sourceScenarioRevisionId: scenario.scenarioRevisionId,
    sourceScenarioContentHash: scenario.contentHash,
    suiteId: suite.id,
    testCaseId: testCase.id,
    steps: mappedSteps.map(({ source, mapping }) => ({
      stepId: source.stepId,
      definition: mapping.stepDefinition,
      operation: mapping.operation,
      parameters: mapping.parameters,
      testData: mapping.testData,
      locatorRequirements: mapping.locatorRequirements,
    })),
    dataRequirements: mappedSteps.flatMap(step => step.mapping.testData),
    locatorRequirements,
    ...(savedLocators ? { savedLocators } : {}),
  }
  const artifactJson = {
    ...manifest,
    decision: { id: decision.id, contentHash: decision.contentHash },
    portfolioRevisionId: approved.portfolio.artifactRevisionId,
    portfolioHash: approved.portfolio.contentHash,
  }
  const artifact = await db.qualityJourneyArtifact.create({
    data: {
      id: idFor('artifact', materializationId),
      identityKey: `AUTOMATION:${scenario.scenarioRevisionId}:${request.expectedInputHash}`,
      journeyId: request.journeyId,
      targetProjectId: request.targetProjectId,
      cycleId: approved.journey.activeCycleId,
      kind: 'RUNTIME_CAPSULE',
      artifactId: materializationId,
      contentHash: hash(artifactJson),
      artifactJson: json(artifactJson),
    },
  })
  const materialization = await db.qualityJourneyAutomationMaterialization.create({
    data: {
      id: materializationId,
      journeyId: request.journeyId,
      targetProjectId: request.targetProjectId,
      cycleId: approved.journey.activeCycleId,
      scenarioRevisionId: scenario.scenarioRevisionId,
      scenarioContentHash: scenario.contentHash,
      portfolioRevisionId: approved.portfolio.artifactRevisionId,
      portfolioRecordId: approved.portfolio.id,
      portfolioContentHash: approved.portfolio.contentHash,
      decisionId: decision.id,
      decisionHash: decision.contentHash,
      workItemId: request.workItemId,
      attemptId: request.attemptId,
      leaseId: request.leaseId,
      ownerTokenHash: tokenHash(request.ownerToken),
      inputHash: request.expectedInputHash,
      idempotencyKey: `${request.idempotencyKey}:${scenario.scenarioRevisionId}`,
      requestHash,
      materializationHash: materializationContentHash(request, proposal),
      sourceProofVersion: 'M06_MATERIALIZATION_ARTIFACT_V1',
      suiteId: suite.id,
      testCaseId: testCase.id,
      artifactRecordId: artifact.id,
      artifactJson: json(artifactJson),
    },
  })
  await db.qualityJourneyAutomationMaterializationSourceProof.create({
    data: {
      materializationId,
      expectedScopeHash: request.expectedScopeHash,
      reconstructionVersion: 'M06_MATERIALIZATION_ARTIFACT_V1',
    },
  })
  const bindingHashes = targetHashes(binding)
  let resolvedTargetBindingId = targetBindingId
  if (value.createTargetBinding) {
    try {
      const targetBinding = await db.qualityJourneyAutomationTargetBinding.create({
        data: {
          id: targetBindingId,
          journeyId: request.journeyId,
          targetProjectId: request.targetProjectId,
          semanticHash,
          suiteId: suite.id,
          testCaseId: testCase.id,
          suiteHash: bindingHashes.suiteHash,
          testCaseHash: bindingHashes.testCaseHash,
          stepHash: bindingHashes.stepHash,
          bindingJson: json(binding),
          resourceHashJson: json(value.resources.frozenResourceHashes),
        },
      })
      resolvedTargetBindingId = targetBinding.id
    } catch (error) {
      // An E2 collision cannot change the already guarded whole-request target plan.
      if (ownScope || !isUniqueConflict(error)) throw error
      // Legacy cannot acquire a final Use for a newly added retained owner.
      // Even identical future scalar IDs do not prove a concurrent binding's
      // complete owner set. Refuse adoption and roll back the owning transaction.
      throw new ServiceError(
        'Concurrent Automator binding requires unsupported legacy retained-owner publication.',
        'CONFLICT',
        409,
        { reason: 'UNSUPPORTED_LEGACY_MATERIALIZATION_OWNER_LINEAGE' },
      )
    }
  }
  await db.qualityJourneyAutomationMaterializationBinding.create({
    data: { materializationId, bindingId: resolvedTargetBindingId },
  })
  if (ownScope && !binding.suite.membership) {
    const useRequest = await resolveAutomationMaterializationUseRequestInTransaction(db, {
      scope: ownScope,
      materializationId,
      materializationHash: materialization.materializationHash,
    })
    await acquireSharedResourceUseInBusinessGroupInTransaction(db, useRequest, beforeWrite)
    await validateAutomationMaterializationOwnersInTransaction(db, {
      scope: ownScope,
      targetBindingId: resolvedTargetBindingId,
    })
    await validateSelectedAutomationResources(db, ownScope, value.resources)
  }
  const capsulePayload = preparedRuntimeCapsuleSchema.parse({
    schemaVersion: 'appraise.quality-journey/v1',
    capsuleId: idFor('prepared', materializationId),
    journeyId: request.journeyId,
    targetProjectId: request.targetProjectId,
    cycleId: approved.journey.activeCycleId,
    materializationId,
    inputHash: request.expectedInputHash,
    manifestHash: hash(manifest),
    status: 'PREPARED',
  })
  const capsule = await db.qualityJourneyPreparedRuntimeCapsule.create({
    data: {
      id: capsulePayload.capsuleId,
      journeyId: request.journeyId,
      targetProjectId: request.targetProjectId,
      cycleId: approved.journey.activeCycleId,
      materializationId,
      inputHash: request.expectedInputHash,
      capsuleHash: hash(capsulePayload),
      manifestJson: json(manifest),
      manifestHash: capsulePayload.manifestHash,
    },
  })
  const source = {
    kind: 'SCENARIO_REVISION',
    artifactId: scenario.stableScenarioId,
    revisionId: scenario.scenarioRevisionId,
    contentHash: scenario.contentHash,
  }
  const links = [
    { target: { kind: 'TEST_SUITE', artifactId: suite.id, contentHash: hash({ id: suite.id }) } },
    { target: { kind: 'TEST_CASE', artifactId: testCase.id, contentHash: hash({ id: testCase.id }) } },
    { target: { kind: 'RUNTIME_CAPSULE', artifactId: capsule.id, contentHash: capsule.capsuleHash } },
  ]
  await db.qualityJourneyArtifactLink.createMany({
    data: links.map(({ target }, index) => ({
      id: idFor('link', materializationId, String(index)),
      journeyId: request.journeyId,
      targetProjectId: request.targetProjectId,
      cycleId: approved.journey.activeCycleId,
      relation: 'MATERIALIZES',
      sourceJson: json(source),
      targetJson: json(target),
      linkHash: hash({ cycleId: approved.journey.activeCycleId, relation: 'MATERIALIZES', source, target }),
    })),
  })
  return { materialization: { ...materialization, preparedCapsule: capsule }, replayed: false }
}

type AutomationFailureKind = 'DESIGN_DEFECT' | 'OBSERVATION_STALE' | 'RESOURCE_GAP' | 'AUTOMATION_ERROR'

const automationFailureRules: ReadonlyArray<readonly [AutomationFailureKind, readonly string[]]> = [
  ['DESIGN_DEFECT', ['proposal', 'scenario', 'operation', 'step definition', 'input', 'lineage']],
  ['OBSERVATION_STALE', ['stale', 'lease', 'authority']],
  ['RESOURCE_GAP', ['missing', 'requires a target-owned module', 'locator']],
]

function classifyAutomationFailure(error: unknown): AutomationFailureKind {
  const message = error instanceof Error ? error.message.toLowerCase() : 'unknown error'
  return (
    automationFailureRules.find(([, terms]) => terms.some(term => message.includes(term)))?.[0] ?? 'AUTOMATION_ERROR'
  )
}

/** The materializing transaction deliberately rolls back on every error.
 * This second, compact transaction preserves a typed diagnosis and the exact
 * attempt binding without publishing a partially prepared capsule. */
async function loadFailureScenario(
  tx: Prisma.TransactionClient,
  request: AutomationMaterializationRequest,
  proposal: AutomationProposal,
) {
  const scenario = await tx.qualityJourneyScenarioRevision.findUnique({
    where: { scenarioRevisionId: proposal.scenarioRevisionId },
    include: {
      portfolioRevision: { include: { decisions: { where: { scenarioRevisionId: proposal.scenarioRevisionId } } } },
    },
  })
  if (
    !scenario ||
    scenario.portfolioRevision.journeyId !== request.journeyId ||
    scenario.portfolioRevision.targetProjectId !== request.targetProjectId
  )
    return null
  return scenario
}

async function createFailureMaterializationRecords(
  tx: Prisma.TransactionClient,
  request: AutomationMaterializationRequest,
  proposal: AutomationProposal,
  failure: { schemaVersion: string; failureKind: AutomationFailureKind; message: string },
  scenario: NonNullable<Awaited<ReturnType<typeof loadFailureScenario>>>,
  decision: NonNullable<Awaited<ReturnType<typeof loadFailureScenario>>>['portfolioRevision']['decisions'][number],
) {
  const materializationId = idFor(
    'failed-materialization',
    request.journeyId,
    proposal.scenarioRevisionId,
    request.expectedInputHash,
    request.idempotencyKey,
  )
  const artifactJson = {
    ...failure,
    materializationId,
    scenarioRevisionId: proposal.scenarioRevisionId,
    portfolioRevisionId: scenario.portfolioRevision.artifactRevisionId,
  }
  const artifact = await tx.qualityJourneyArtifact.create({
    data: {
      id: idFor('failed-artifact', materializationId),
      identityKey: `AUTOMATION_FAILURE:${proposal.scenarioRevisionId}:${request.expectedInputHash}:${request.idempotencyKey}`,
      journeyId: request.journeyId,
      targetProjectId: request.targetProjectId,
      cycleId: scenario.portfolioRevision.cycleId,
      kind: 'AUTOMATION_FAILURE',
      artifactId: materializationId,
      contentHash: hash(artifactJson),
      artifactJson: json(artifactJson),
    },
  })
  await tx.qualityJourneyAutomationMaterialization.create({
    data: {
      id: materializationId,
      journeyId: request.journeyId,
      targetProjectId: request.targetProjectId,
      cycleId: scenario.portfolioRevision.cycleId,
      scenarioRevisionId: scenario.scenarioRevisionId,
      scenarioContentHash: scenario.contentHash,
      portfolioRevisionId: scenario.portfolioRevision.artifactRevisionId,
      portfolioRecordId: scenario.portfolioRevision.id,
      portfolioContentHash: scenario.portfolioRevision.contentHash,
      decisionId: decision.id,
      decisionHash: decision.contentHash,
      workItemId: request.workItemId,
      attemptId: request.attemptId,
      leaseId: request.leaseId,
      ownerTokenHash: tokenHash(request.ownerToken),
      inputHash: request.expectedInputHash,
      idempotencyKey: `${request.idempotencyKey}:${proposal.scenarioRevisionId}`,
      requestHash: hash({ ...request, scenarios: [proposal] }),
      materializationHash: materializationContentHash(request, proposal),
      status: 'FAILED',
      failureKind: failure.failureKind,
      failureJson: json(failure),
      artifactRecordId: artifact.id,
      artifactJson: json(artifactJson),
    },
  })
}

async function persistFailureForScenario(
  tx: Prisma.TransactionClient,
  request: AutomationMaterializationRequest,
  proposal: AutomationProposal,
  failure: { schemaVersion: string; failureKind: AutomationFailureKind; message: string },
) {
  const scenario = await loadFailureScenario(tx, request, proposal)
  if (!scenario) return
  const replayKey = `${request.idempotencyKey}:${proposal.scenarioRevisionId}`
  if (
    await tx.qualityJourneyAutomationMaterialization.findFirst({
      where: { journeyId: request.journeyId, idempotencyKey: replayKey },
    })
  )
    return
  const decision = scenario.portfolioRevision.decisions.find(candidate => candidate.decision === 'APPROVED')
  if (!decision) return
  await createFailureMaterializationRecords(tx, request, proposal, failure, scenario, decision)
}

async function persistAutomationFailure(
  request: ReturnType<typeof automationMaterializationRequestSchema.parse>,
  error: unknown,
  client: PrismaClient,
  coordinatorSession: CoordinatorSessionCredentials | undefined,
) {
  const failureKind = classifyAutomationFailure(error)
  const message = error instanceof Error ? error.message : 'Automator materialization failed.'
  const failure = { schemaVersion: 'appraise.quality-journey/v1', failureKind, message }
  await client.$transaction(tx =>
    withJourneyBusinessWriteJoinInTransaction(tx, request, coordinatorSession, async beforeWrite => {
      // Recheck original legacy diagnostic eligibility before the M03 ownership writer.
      await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, request)
      await assertCoordinatorMutationSession(coordinatorSession, request, tx)
      await beforeWrite(tx, request)
      await tx.qualityJourneyWorkAttempt.updateMany({
        where: { id: request.attemptId, workItemId: request.workItemId, status: { not: 'COMPLETED' } },
        data: { failureJson: json(failure) },
      })
      const failedScenarioRevisionIds =
        error instanceof ServiceError && Array.isArray(error.details?.failedScenarioRevisionIds)
          ? new Set(
              error.details.failedScenarioRevisionIds.filter((value): value is string => typeof value === 'string'),
            )
          : null
      const diagnosis = {
        schemaVersion: 'appraise.quality-journey/v1',
        failure,
        scenarios: request.scenarios
          .map(proposal => ({
            scenarioRevisionId: proposal.scenarioRevisionId,
            disposition: failedScenarioRevisionIds?.has(proposal.scenarioRevisionId) ? 'FAILED' : 'VALID_ROLLED_BACK',
          }))
          .sort((left, right) => left.scenarioRevisionId.localeCompare(right.scenarioRevisionId)),
      }
      await tx.qualityJourneyAutomationRequestReceipt.create({
        data: {
          id: idFor('request-failure', request.journeyId, request.attemptId, request.idempotencyKey),
          journeyId: request.journeyId,
          workItemId: request.workItemId,
          attemptId: request.attemptId,
          ownerTokenHash: tokenHash(request.ownerToken),
          idempotencyKey: request.idempotencyKey,
          requestHash: hash(request),
          status: 'FAILED',
          resultJson: json(diagnosis),
        },
      })
      // A request-level failure has no trustworthy per-scenario attribution.
      // Keep only the attempt diagnosis rather than fabricating failures for
      // scenarios that may have been valid.
      if (failedScenarioRevisionIds)
        for (const proposal of request.scenarios)
          if (failedScenarioRevisionIds.has(proposal.scenarioRevisionId))
            await persistFailureForScenario(tx, request, proposal, failure)
    }),
  )
  return failureKind
}

function assertCurrentMaterializationScope(
  request: AutomationMaterializationRequest,
  compiled: Awaited<ReturnType<typeof scope>>,
) {
  if (request.expectedInputHash !== compiled.inputHash || request.expectedScopeHash !== compiled.scopeHash)
    throw new ServiceError('Automator materialization input authority is stale or forged.', 'CONFLICT')
}

function assertAuthorizedAutomatorAttempt(
  item: Awaited<ReturnType<Prisma.TransactionClient['qualityJourneyWorkItem']['findFirst']>>,
  attempt: Awaited<ReturnType<Prisma.TransactionClient['qualityJourneyWorkAttempt']['findUnique']>>,
) {
  if (!item) throw new ServiceError('Automator materialization work item authority is invalid.', 'UNAUTHORIZED')
  if (!attempt || attempt.workItemId !== item.id)
    throw new ServiceError('Automator materialization attempt authority is invalid.', 'UNAUTHORIZED')
  return attempt
}

function assertCurrentAutomatorLease(
  request: AutomationMaterializationRequest,
  attempt: NonNullable<Awaited<ReturnType<Prisma.TransactionClient['qualityJourneyWorkAttempt']['findUnique']>>>,
) {
  const external = attempt.executionMode === externalAnalyzerAdmissionProtocol
  const expectedOwnerHash = external ? externalAssignmentSecretHash(request.ownerToken) : tokenHash(request.ownerToken)
  if (attempt.leaseId !== request.leaseId || attempt.ownerTokenHash !== expectedOwnerHash)
    throw new ServiceError('Automator materialization lease authority is invalid.', 'UNAUTHORIZED')
  if (attempt.leaseExpiresAt <= new Date())
    throw new ServiceError('Automator materialization lease has expired.', 'UNAUTHORIZED')
  if (!external && !attempt.spawnReceiptHash)
    throw new ServiceError('Automator materialization requires a validated Factory receipt.', 'UNAUTHORIZED')
}

function assertCompleteApprovedScenarioCoverage(request: AutomationMaterializationRequest, approved: ApprovedInput) {
  const approvedRows = approvedScenarios(approved)
  const requested = new Set(request.scenarios.map(scenario => scenario.scenarioRevisionId))
  if (
    request.scenarios.length !== approvedRows.length ||
    approvedRows.some(scenario => !requested.has(scenario.scenarioRevisionId))
  )
    throw new ServiceError('Automator materialization must cover every exact approved Scenario revision.', 'CONFLICT')
  return approvedRows
}

async function findTerminalAutomatorReplay(
  request: AutomationMaterializationRequest,
  attempt: NonNullable<Awaited<ReturnType<Prisma.TransactionClient['qualityJourneyWorkAttempt']['findUnique']>>>,
  approvedRows: ApprovedScenario[],
  tx: Prisma.TransactionClient,
) {
  const requestReceipt = await tx.qualityJourneyAutomationRequestReceipt.findUnique({
    where: { journeyId_idempotencyKey: { journeyId: request.journeyId, idempotencyKey: request.idempotencyKey } },
  })
  if (requestReceipt) throwRequestReceiptReplay(request, requestReceipt)
  const replayKeys = request.scenarios.map(proposal => `${request.idempotencyKey}:${proposal.scenarioRevisionId}`)
  const receipts = await tx.qualityJourneyAutomationMaterialization.findMany({
    where: { journeyId: request.journeyId, idempotencyKey: { in: replayKeys } },
    include: { preparedCapsule: true },
  })
  if (!receipts.length) return null
  assertTerminalReplayAuthority(request, attempt, receipts)
  const matching = terminalReplayReceiptsForRequest(request, receipts)
  if (!matching) return null
  if (receipts.length !== approvedRows.length)
    throw new ServiceError('Automator materialization idempotency key was reused with different input.', 'CONFLICT')
  throwTerminalReplayFailure(receipts)
  return receipts.sort((left, right) => left.scenarioRevisionId.localeCompare(right.scenarioRevisionId))
}

function throwRequestReceiptReplay(
  request: AutomationMaterializationRequest,
  receipt: { attemptId: string; ownerTokenHash: string; requestHash: string; resultJson: string },
): never {
  if (receipt.attemptId !== request.attemptId || receipt.ownerTokenHash !== tokenHash(request.ownerToken))
    throw new ServiceError('Automator materialization lease authority is invalid.', 'UNAUTHORIZED')
  if (receipt.requestHash !== hash(request))
    throw new ServiceError('Automator materialization idempotency key was reused with different input.', 'CONFLICT')
  const diagnosis = JSON.parse(receipt.resultJson) as {
    failure?: { message?: string; failureKind?: string }
    scenarios?: unknown[]
  }
  throw new ServiceError(
    diagnosis.failure?.message ?? 'Automator materialization previously failed.',
    'CONFLICT',
    409,
    {
      failureKind: diagnosis.failure?.failureKind ?? 'AUTOMATION_ERROR',
      scenarios: diagnosis.scenarios ?? [],
      replayed: true,
    },
  )
}

type AutomationReplayReceipt = Awaited<
  ReturnType<Prisma.TransactionClient['qualityJourneyAutomationMaterialization']['findMany']>
>[number]

function assertTerminalReplayAuthority(
  request: AutomationMaterializationRequest,
  attempt: NonNullable<Awaited<ReturnType<Prisma.TransactionClient['qualityJourneyWorkAttempt']['findUnique']>>>,
  receipts: AutomationReplayReceipt[],
) {
  const receiptOwnerTokenHash = tokenHash(request.ownerToken)
  const attemptOwnerTokenHash =
    attempt.executionMode === externalAnalyzerAdmissionProtocol
      ? externalAssignmentSecretHash(request.ownerToken)
      : receiptOwnerTokenHash
  if (
    attempt.ownerTokenHash !== attemptOwnerTokenHash ||
    receipts.some(receipt => receipt.ownerTokenHash !== receiptOwnerTokenHash)
  )
    throw new ServiceError('Automator materialization lease authority is invalid.', 'UNAUTHORIZED')
  if (receipts.some(receipt => receipt.attemptId !== request.attemptId))
    throw new ServiceError('Automator materialization attempt authority is invalid.', 'UNAUTHORIZED')
}

function terminalReplayReceiptsForRequest(
  request: AutomationMaterializationRequest,
  receipts: AutomationReplayReceipt[],
) {
  const byKey = new Map(receipts.map(receipt => [receipt.idempotencyKey, receipt]))
  for (const proposal of request.scenarios) {
    const receipt = byKey.get(`${request.idempotencyKey}:${proposal.scenarioRevisionId}`)
    const requestHash = hash({ ...request, scenarios: [proposal] })
    if (!receipt || receipt.requestHash !== requestHash)
      throw new ServiceError('Automator materialization idempotency key was reused with different input.', 'CONFLICT')
    if (receipt.status !== 'MATERIALIZED' && receipt.status !== 'FAILED') return null
  }
  return receipts
}

function throwTerminalReplayFailure(receipts: AutomationReplayReceipt[]) {
  const failed = receipts.find(receipt => receipt.status === 'FAILED')
  if (failed) {
    const failure = failed.failureJson ? (JSON.parse(failed.failureJson) as { message?: string }) : null
    throw new ServiceError(
      failure?.message ?? 'Automator materialization previously failed for this exact request.',
      'CONFLICT',
      409,
      { failureKind: failed.failureKind ?? 'AUTOMATION_ERROR', replayed: true },
    )
  }
}

function assertExactExploreEvidenceBindings(
  scenarios: AutomationProposal[],
  approved: ApprovedScenario[],
  evidence: ExplorePreparationEvidence,
) {
  const plan = explorePreparationOperations(evidence)
  for (const proposal of scenarios) {
    const row = approved.find(candidate => candidate.scenarioRevisionId === proposal.scenarioRevisionId)!
    const intent = parseAndValidateScenarioIntent(row, proposal)
    const kind = explorePreparationScenario(intent)
    const expected =
      kind &&
      plan[kind].flatMap((operations, index) =>
        operations.map(operation => ({
          operation: operation.operation,
          source: intent.steps[index]!.stepId,
          ...exploreOperationInputs(operation, proposal.scenarioRevisionId, evidence),
        })),
      )
    const actual = proposal.steps.map(step => ({
      operation: step.operation.id,
      source: step.sourceScenarioStepId,
      parameters: step.parameters,
      locatorRequirements: step.locatorRequirements,
      testData: step.testData,
    }))
    if (!expected || json(expected) !== json(actual)) throw new ServiceError(exploreEvidenceMismatch, 'CONFLICT')
  }
}

async function assertOrdinaryReviewedLocatorBindings(
  request: AutomationMaterializationRequest,
  tx: Prisma.TransactionClient,
) {
  const reviewed = request.scenarios.flatMap(scenario =>
    scenario.steps.flatMap(step =>
      step.locatorRequirements.flatMap(({ reviewedSelector, requirementId }) =>
        reviewedSelector ? [{ scenarioRevisionId: scenario.scenarioRevisionId, reviewedSelector, requirementId }] : [],
      ),
    ),
  )
  if (!reviewed.length) return
  await assertOperatorAutomationLocatorAuthority(request, tx)
  for (const { scenarioRevisionId, reviewedSelector, requirementId } of reviewed) {
    if (
      reviewedSelector.evidenceHash ||
      requirementId !== operatorLocatorRequirementId(scenarioRevisionId, reviewedSelector)
    )
      throw new ServiceError(
        'Supplemental selector identity does not bind its exact scenario and reviewed content.',
        'CONFLICT',
      )
  }
}

async function authorizeMaterializationRequest(
  request: ReturnType<typeof automationMaterializationRequestSchema.parse>,
  tx: Prisma.TransactionClient,
) {
  const approved = await approvedInput(request.journeyId, request.targetProjectId, tx)
  const compiled = await scope(approved, tx)
  assertCurrentMaterializationScope(request, compiled)
  const item = await tx.qualityJourneyWorkItem.findFirst({
    where: {
      id: request.workItemId,
      journeyId: request.journeyId,
      targetProjectId: request.targetProjectId,
      role: 'AUTOMATOR',
      inputHash: compiled.inputHash,
    },
  })
  const attempt = await tx.qualityJourneyWorkAttempt.findUnique({ where: { id: request.attemptId } })
  const authorizedAttempt = assertAuthorizedAutomatorAttempt(item, attempt)
  const approvedRows = assertCompleteApprovedScenarioCoverage(request, approved)
  const verifiedDesign =
    Boolean(approved.journey.designer) &&
    (await assertDesignMappings(
      { ...request, discoveryRevisionId: approved.portfolio.discoveryRevisionId },
      approvedRows.map(row => {
        const scenario = exactReviewedScenarioRevision(row)
        if (!scenario) throw new ServiceError('Approved scenario revision content has changed.', 'CONFLICT')
        return scenario
      }),
      request.scenarios,
      tx,
    ))
  if (verifiedDesign) {
    await assertDesignRecheck(
      {
        journeyId: request.journeyId,
        targetProjectId: request.targetProjectId,
        discoveryRevisionId: approved.portfolio.discoveryRevisionId,
      },
      tx,
    )
  } else {
    const evidence = await readExploreSuccessorEvidence(authorizedAttempt, tx)
    if (evidence) assertExactExploreEvidenceBindings(request.scenarios, approvedRows, evidence)
    else await assertOrdinaryReviewedLocatorBindings(request, tx)
  }
  compiled.resources.verifiedDesign = verifiedDesign
  const replay = await findTerminalAutomatorReplay(request, authorizedAttempt, approvedRows, tx)
  if (replay) return { approved, compiled, approvedRows, replay }
  assertCurrentAutomatorLease(request, authorizedAttempt)
  return { approved, compiled, approvedRows, replay: null }
}

async function planAuthorizedScenarios(
  request: AutomationMaterializationRequest,
  approvedRows: ApprovedScenario[],
  resources: AutomationResourceAuthority,
  tx: Prisma.TransactionClient,
  ownScope: E2BusinessScope | null,
  approval: ApprovedInput,
) {
  const managed = approval.reviewedPlacement
  const plans: PlannedMaterialization[] = []
  const pending: Array<{ scenario: ApprovedScenario; proposal: AutomationProposal; requestHash: string }> = []
  // Every immutable consumed-key conflict precedes consumer references and planning.
  for (const proposal of [...request.scenarios].sort((left, right) =>
    left.scenarioRevisionId.localeCompare(right.scenarioRevisionId),
  )) {
    const scenario = approvedRows.find(candidate => candidate.scenarioRevisionId === proposal.scenarioRevisionId)!
    const requestHash = hash({ ...request, scenarios: [proposal] })
    const replay = await findMaterializationReplay(
      request,
      scenario,
      proposal,
      requestHash,
      `${request.idempotencyKey}:${scenario.scenarioRevisionId}`,
      tx,
    )
    if (replay) {
      if (ownScope) await validateRetainedAutomationMaterialization(tx, ownScope, replay)
      plans.push({ scenario, proposal, requestHash, replay, fresh: null })
    } else pending.push({ scenario, proposal, requestHash })
  }
  if (pending.length) {
    const [modules, definitions, locators] = await loadMaterializationReferences(request, resources, tx)
    if (!modules.some(row => row.id === resources.destinationModuleId))
      throw new ServiceError('Materialization requires the frozen target-owned destination module.', 'CONFLICT')
    assertFrozenResourceContent(resources, modules, definitions, locators)
    const readyDefinitions = readyDefinitionIndex(definitions)
    const knownLocators = new Set(locators.map(locator => locator.id))
    const targets = new Map<string, PlannedMaterializationTarget>()
    const failedScenarioRevisionIds: string[] = []
    let first: ServiceError | null = null
    for (const { scenario, proposal, requestHash } of pending) {
      try {
        const moduleId = managed ? reviewedModule(scenario, resources.resolution) : resources.destinationModuleId
        if (!moduleId || (managed && !exactReviewedScenarioRevision(scenario)))
          throw new ServiceError('The reviewed scenario or its module placement has changed.', 'CONFLICT')
        const intent = parseAndValidateScenarioIntent(scenario, proposal)
        const mappedSteps = materializeSteps(
          proposal,
          intent,
          readyDefinitions,
          knownLocators,
          resources.operationReferences,
          resources.verifiedDesign === true,
        )
        const materializationId = idFor(
          'materialization',
          request.journeyId,
          scenario.scenarioRevisionId,
          request.expectedInputHash,
        )
        const target = await planMaterializationTarget(
          request,
          approval.correctionSequence === undefined
            ? intent
            : { ...intent, title: intent.title + ' · correction ' + approval.correctionSequence },
          mappedSteps,
          materializationId,
          moduleId,
          resources,
          tx,
          ownScope,
          targets,
        )
        plans.push({ scenario, proposal, requestHash, replay: null, fresh: { materializationId, mappedSteps, target } })
      } catch (error) {
        failedScenarioRevisionIds.push(proposal.scenarioRevisionId)
        if (!first)
          first =
            error instanceof ServiceError
              ? error
              : new ServiceError('Automator proposal validation failed.', 'CONFLICT')
      }
    }
    if (first)
      throw new ServiceError(first.message, first.code, first.statusCode, {
        ...first.details,
        failedScenarioRevisionIds: failedScenarioRevisionIds.sort(),
      })
  }
  return plans.sort((left, right) => left.proposal.scenarioRevisionId.localeCompare(right.proposal.scenarioRevisionId))
}

async function materializeAuthorizedScenarios(
  request: AutomationMaterializationRequest,
  approved: ApprovedInput,
  resources: AutomationResourceAuthority,
  plans: PlannedMaterialization[],
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  ownScope: E2BusinessScope | null,
) {
  const targets = new Map<string, PlannedMaterializationTarget>()
  for (const plan of plans) if (plan.fresh?.target.fresh) targets.set(plan.fresh.target.semanticHash, plan.fresh.target)
  const roots = new Map<string, SharedResourceMutationKey>()
  for (const target of targets.values()) {
    roots.set(`suite:${target.suite.id}`, { kind: 'TEST_SUITE', resourceId: target.suite.id })
    roots.set(`case:${target.testCase.id}`, { kind: 'TEST_CASE', resourceId: target.testCase.id })
  }
  const newRoots = [...roots.values()].sort(
    (left, right) => left.kind.localeCompare(right.kind) || left.resourceId.localeCompare(right.resourceId),
  )
  // The unchanged Module parent is an FK read, not a mutable collection effect.
  // Fresh nested steps belong to their new Case roots. No existing target is changed.
  await beforeWrite(tx, request)
  await prepareSharedResourceMutationInTransaction(tx, request.targetProjectId, { existing: [], newRoots, deleted: [] })
  const results: MaterializationResult[] = []
  // Group membership must exist in full before any member's Use is published.
  const insertedSuites = new Set<string>()
  for (const target of targets.values()) await insertPlannedMaterializationTarget(request, target, tx, insertedSuites)
  const insertedTargets = new Set<string>()
  for (const plan of plans)
    results.push(await materializeOne(request, approved, resources, plan, tx, beforeWrite, ownScope, insertedTargets))
  if (ownScope)
    for (const [index, plan] of plans.entries()) {
      if (!plan.fresh?.target.binding.suite.membership) continue
      const row = results[index]!.materialization
      const useRequest = await resolveAutomationMaterializationUseRequestInTransaction(tx, {
        scope: ownScope,
        materializationId: row.id,
        materializationHash: row.materializationHash,
      })
      await acquireSharedResourceUseInBusinessGroupInTransaction(tx, useRequest, beforeWrite)
    }
  return results
}

function assertCompletedAutomatorResult(request: AutomationMaterializationRequest) {
  if (request.result.role !== 'AUTOMATOR' || request.result.status !== 'COMPLETED')
    throw new ServiceError('Automator materialization requires a completed Automator worker result.', 'CONFLICT')
}

function materializedOutputReferences(results: MaterializationResult[]): WorkerResultEnvelope['outputs'] {
  return results
    .flatMap(({ materialization }) => [
      {
        kind: 'TEST_SUITE' as const,
        artifactId: materialization.suiteId!,
        contentHash: hash({ id: materialization.suiteId }),
      },
      {
        kind: 'TEST_CASE' as const,
        artifactId: materialization.testCaseId!,
        contentHash: hash({ id: materialization.testCaseId }),
      },
      {
        kind: 'RUNTIME_CAPSULE' as const,
        artifactId: materialization.preparedCapsule!.id,
        contentHash: materialization.preparedCapsule!.capsuleHash,
      },
    ])
    .sort((left, right) => json(left).localeCompare(json(right)))
}

function assertSubmittedMaterializationOutputs(
  request: AutomationMaterializationRequest,
  expectedOutputs: WorkerResultEnvelope['outputs'],
) {
  const submittedOutputs = request.result.outputs
    .map(output => ({ kind: output.kind, artifactId: output.artifactId, contentHash: output.contentHash }))
    .sort((left, right) => json(left).localeCompare(json(right)))
  if (json(expectedOutputs) !== json(submittedOutputs))
    throw new ServiceError(
      'Automator worker result must reference exactly the materialized suite, case, and prepared capsule artifacts.',
      'CONFLICT',
    )
}

async function completeMaterializedAutomatorWork(
  request: AutomationMaterializationRequest,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  queueAttemptTerminal: QueueAttemptTerminal,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  return completeAutomatorWorkWithBusinessJoinInTransaction(
    {
      ...(typeof coordinatorSession === 'object' ? coordinatorSession : {}),
      journeyId: request.journeyId,
      targetProjectId: request.targetProjectId,
      workItemId: request.workItemId,
      leaseId: request.leaseId,
      ownerToken: request.ownerToken,
      result: request.result,
    },
    tx,
    beforeWrite,
    queueAttemptTerminal,
  )
}

async function assertManagedMaterializationAssignment(
  request: AutomationMaterializationRequest,
  journey: QualityJourney,
  tx: Prisma.TransactionClient,
  deriveManagedOutputs: boolean,
  replayed: boolean,
) {
  if (!deriveManagedOutputs && (replayed || journey.hostingMode !== 'APP_SERVER_LOCAL_V1')) return
  const item = await tx.qualityJourneyWorkItem.findUniqueOrThrow({ where: { id: request.workItemId } })
  await readInternalAutomatorAssignment(journey, item, tx)
}

function materializedAutomationResult(
  request: AutomationMaterializationRequest,
  results: MaterializationResult[],
  deriveManagedOutputs: boolean,
) {
  assertCompletedAutomatorResult(request)
  const outputs = materializedOutputReferences(results)
  if (deriveManagedOutputs)
    return {
      ...request,
      result: workerResultEnvelopeSchema.parse({
        ...request.result,
        outputs: [...new Map(outputs.map(output => [json(output), output])).values()],
      }),
    }
  assertSubmittedMaterializationOutputs(request, outputs)
  return request
}

async function materializeQualityJourneyApprovedScenariosInTransaction(
  request: AutomationMaterializationRequest,
  coordinatorSession: CoordinatorSessionCredentials | undefined,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  queueAttemptTerminal: QueueAttemptTerminal,
  observeLegacyDiagnosticEligibility?: () => void,
  deriveManagedOutputs = false,
) {
  await assertCoordinatorMutationSession(coordinatorSession, request, tx)
  const { approved, compiled, approvedRows, replay } = await authorizeMaterializationRequest(request, tx)
  await assertManagedMaterializationAssignment(request, approved.journey, tx, deriveManagedOutputs, Boolean(replay))
  const ownScope = await automationSharedUseScope(tx, request, coordinatorSession)
  await validateSelectedAutomationResources(tx, ownScope, compiled.resources)
  if (replay) {
    if (ownScope)
      for (const materialization of replay)
        await validateRetainedAutomationMaterialization(tx, ownScope, materialization)
    // Legacy exact replay exposes the already retained frozen receipt metadata;
    // it does not dereference a live target or mint an authoritative Use.
    return {
      replayed: true,
      stage: 'AUTOMATION' as const,
      materializations: replay,
      completion: { replayed: true, workItemId: request.workItemId, status: 'COMPLETED' as const },
    }
  }
  if (!ownScope) observeLegacyDiagnosticEligibility?.()
  // Retain the staged E2 terminal gate until integrated verification and exact review.
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, request)
  const plans = await planAuthorizedScenarios(request, approvedRows, compiled.resources, tx, ownScope, approved)
  await applyReviewedPlacement(approved, request, plans, compiled.resources, tx, ownScope)
  const results = await materializeAuthorizedScenarios(
    request,
    approved,
    compiled.resources,
    plans,
    tx,
    beforeWrite,
    ownScope,
  )
  await verifyRemediationChanged(approved, results, tx)
  const completedRequest = materializedAutomationResult(request, results, deriveManagedOutputs)
  await validateSelectedAutomationResources(tx, ownScope, compiled.resources)
  if (ownScope)
    for (const result of results) await validateRetainedAutomationMaterialization(tx, ownScope, result.materialization)
  const completion = await completeMaterializedAutomatorWork(
    completedRequest,
    tx,
    beforeWrite,
    queueAttemptTerminal,
    coordinatorSession,
  )
  return {
    replayed: results.every(result => result.replayed),
    stage: 'AUTOMATION' as const,
    materializations: results.map(result => result.materialization),
    completion,
  }
}

export async function materializeQualityJourneyApprovedScenarios(
  input: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  coordinatorSession = snapshotAutomationCoordinatorCredentials(coordinatorSession)
  const request = automationMaterializationRequestSchema.parse(input)
  let originalLegacyDiagnosticEligibility = false
  try {
    return await client.$transaction(tx =>
      withJourneyBusinessWriteJoinInTransaction(
        tx,
        request,
        coordinatorSession,
        async (beforeWrite, queueAttemptTerminal) => {
          const attempt = await tx.qualityJourneyWorkAttempt.findUnique({ where: { id: request.attemptId } })
          if (attempt?.executionMode === externalAnalyzerAdmissionProtocol)
            throw new ServiceError(
              'EXTERNAL_V1 Automator attempts must use the versioned external materialization operation.',
              'UNAUTHORIZED',
            )
          return materializeQualityJourneyApprovedScenariosInTransaction(
            request,
            coordinatorSession,
            tx,
            beforeWrite,
            queueAttemptTerminal,
            () => {
              originalLegacyDiagnosticEligibility = true
            },
          )
        },
      ),
    )
  } catch (error) {
    if (!originalLegacyDiagnosticEligibility) throw error
    if (
      error instanceof ServiceError &&
      (error.details?.replayed === true || error.message.includes('idempotency key was reused'))
    )
      throw error
    const failureKind = await persistAutomationFailure(request, error, client, coordinatorSession)
    if (error instanceof ServiceError)
      throw new ServiceError(error.message, error.code, error.statusCode, { ...error.details, failureKind })
    throw error
  }
}

export async function materializeExternalQualityJourneyApprovedScenarios(
  input: unknown,
  principal: ExternalAnalyzerProjectPrincipal,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  return acceptExternalAutomation(input, principal, client, coordinatorSession, false)
}

/** Trusted managed ingress. Appraise derives output identities inside the acceptance transaction. */
export function materializeInternalQualityJourneyApprovedScenarios(
  input: unknown,
  principal: ExternalAnalyzerProjectPrincipal,
  client: PrismaClient,
  coordinatorSession: CoordinatorSessionCredentials,
) {
  return acceptExternalAutomation(input, principal, client, coordinatorSession, true)
}

async function acceptExternalAutomation(
  input: unknown,
  principal: ExternalAnalyzerProjectPrincipal,
  client: PrismaClient,
  coordinatorSession: CoordinatorSessionCredentials | undefined,
  deriveManagedOutputs: boolean,
) {
  coordinatorSession = snapshotAutomationCoordinatorCredentials(coordinatorSession)
  const request = externalAutomationMaterializationRequestSchema.parse(input)
  const { canonical, acceptance } = projectExternalQualityJourneySubmission(
    request,
    { role: 'AUTOMATOR', operation: 'AUTOMATION_MATERIALIZE' },
    principal,
    coordinatorSession,
  )
  const normalized = automationMaterializationRequestSchema.parse(canonical)
  return client.$transaction(async tx => {
    const accepted = await acceptExternalQualityJourneySubmissionInTransaction(
      deriveManagedOutputs ? { ...acceptance, payload: { managed: true, request: acceptance.payload } } : acceptance,
      tx,
      (beforeWrite, queueAttemptTerminal) =>
        materializeQualityJourneyApprovedScenariosInTransaction(
          normalized,
          coordinatorSession,
          tx,
          beforeWrite,
          queueAttemptTerminal,
          undefined,
          deriveManagedOutputs,
        ),
    )
    if (accepted.replayed) {
      const ownScope = await automationSharedUseScope(tx, normalized, coordinatorSession)
      if (ownScope) {
        if (
          accepted.outcome.materializations.length !== normalized.scenarios.length ||
          new Set(accepted.outcome.materializations.map(row => row.scenarioRevisionId)).size !==
            normalized.scenarios.length
        )
          throw new ServiceError('Retained Automator replay has incomplete scenario materializations.', 'CONFLICT')
        const discoveries = new Set<string>()
        for (const materialization of accepted.outcome.materializations) {
          const retained = await tx.qualityJourneyAutomationMaterialization.findUnique({
            where: { id: materialization.id },
            select: {
              id: true,
              journeyId: true,
              targetProjectId: true,
              scenarioRevisionId: true,
              materializationHash: true,
              portfolioRecordId: true,
              portfolioRevisionId: true,
              portfolioContentHash: true,
            },
          })
          if (
            !retained ||
            retained.id !== materialization.id ||
            retained.journeyId !== normalized.journeyId ||
            retained.targetProjectId !== normalized.targetProjectId ||
            retained.materializationHash !== materialization.materializationHash ||
            retained.scenarioRevisionId !== materialization.scenarioRevisionId ||
            !normalized.scenarios.some(proposal => proposal.scenarioRevisionId === retained.scenarioRevisionId)
          )
            throw new ServiceError(
              'Retained Automator replay has foreign or changed materialization identity.',
              'CONFLICT',
            )
          const portfolio = await tx.qualityJourneyScenarioPortfolioRevision.findUnique({
            where: { id: retained.portfolioRecordId },
            select: {
              journeyId: true,
              targetProjectId: true,
              discoveryRevisionId: true,
              artifactRevisionId: true,
              contentHash: true,
            },
          })
          if (
            !portfolio ||
            portfolio.journeyId !== normalized.journeyId ||
            portfolio.targetProjectId !== normalized.targetProjectId ||
            portfolio.artifactRevisionId !== retained.portfolioRevisionId ||
            portfolio.contentHash !== retained.portfolioContentHash
          )
            throw new ServiceError(
              'Retained Automator replay has foreign or missing Discovery selection lineage.',
              'CONFLICT',
            )
          if (!discoveries.has(portfolio.discoveryRevisionId)) {
            const discovery = await tx.qualityJourneyDiscoveryRevision.findUnique({
              where: { id: portfolio.discoveryRevisionId },
              select: { resourceResolutionHash: true },
            })
            const selected = await resolveResourceResolutionUseRequestInTransaction(tx, {
              scope: ownScope,
              discoveryRevisionId: portfolio.discoveryRevisionId,
              resourceResolutionHash: discovery?.resourceResolutionHash ?? '',
            })
            await validateActiveSharedResourceUseInTransaction(tx, selected)
            discoveries.add(portfolio.discoveryRevisionId)
          }
          await validateRetainedAutomationMaterialization(tx, ownScope, materialization)
        }
      }
      // Legacy acceptance replay remains the existing authenticated frozen
      // outcome projection. No live Suite/Case read or new legacy Use occurs.
    }
    return { ...accepted.outcome, replayed: accepted.replayed || accepted.outcome.replayed }
  })
}

function preparationView(row: Parameters<typeof hasVerifiedPreparedIntent>[0]) {
  const record = omitFields(
    row,
    'scenarioRevision',
    'decision',
    'portfolioRevision',
    'artifact',
    'targetBindingAssociations',
  )
  return { ...record, preparationVerified: hasVerifiedPreparedIntent(row) }
}

export async function getQualityJourneyAutomationContext(
  input: { journeyId: string; targetProjectId: string },
  client: PrismaClient = prisma,
) {
  const journey = await client.qualityJourney.findFirst({
    where: { id: input.journeyId, targetProjectId: input.targetProjectId },
    select: { id: true, stage: true },
  })
  if (!journey) throw new ServiceError('Quality Journey not found.', 'NOT_FOUND')

  // Once the journey has left AUTOMATION, this is a receipt reader. It must
  // not recompile current resource/catalog authority or use a later stage to
  // authorize materialization. The receipts are immutable historical context.
  if (journey.stage !== 'AUTOMATION') return readHistoricalAutomationContext(input, client)

  const approved = await approvedInput(input.journeyId, input.targetProjectId, client)
  const compiled = await scope(approved, client)
  const materializations = await client.qualityJourneyAutomationMaterialization.findMany({
    where: {
      journeyId: input.journeyId,
      cycleId: approved.journey.activeCycleId,
      inputHash: compiled.inputHash,
      artifact: { is: { journeyId: input.journeyId, targetProjectId: input.targetProjectId } },
    },
    include: preparedIntentRelations,
    orderBy: { scenarioRevisionId: 'asc' },
  })
  return {
    inputHash: compiled.inputHash,
    inputHashes: [compiled.inputHash],
    scopeHash: compiled.scopeHash,
    remediation: approved.remediation ?? null,
    portfolioRevisionId: approved.portfolio.artifactRevisionId,
    scenarioRevisionIds: approvedScenarios(approved).map(s => s.scenarioRevisionId),
    materializations: materializations
      .filter(materialization => materialization.status !== 'MATERIALIZED' || materialization.preparedCapsule)
      .map(preparationView),
    failedMaterializations: materializations.filter(materialization => materialization.status === 'FAILED'),
  }
}

async function readHistoricalAutomationContext(
  input: { journeyId: string; targetProjectId: string },
  client: PrismaClient,
) {
  const materializations = await client.qualityJourneyAutomationMaterialization.findMany({
    where: { ...input, artifact: { is: { journeyId: input.journeyId, targetProjectId: input.targetProjectId } } },
    include: preparedIntentRelations,
    orderBy: [{ createdAt: 'asc' }, { scenarioRevisionId: 'asc' }],
  })
  const inputHashes = [...new Set(materializations.map(materialization => materialization.inputHash))]
  const visibleMaterializations = materializations.filter(
    materialization => materialization.status !== 'MATERIALIZED' || materialization.preparedCapsule,
  )
  return {
    inputHash: inputHashes.at(-1) ?? 'historical:no-materialization-receipt',
    inputHashes,
    scopeHash: null,
    remediation: null,
    portfolioRevisionId: materializations.at(-1)?.portfolioRevisionId ?? null,
    scenarioRevisionIds: [
      ...new Set(materializations.map(materialization => materialization.scenarioRevisionId)),
    ].sort(),
    materializations: visibleMaterializations.map(preparationView),
    failedMaterializations: materializations.filter(materialization => materialization.status === 'FAILED'),
  }
}

async function verifyRemediationChanged(
  approved: ApprovedInput,
  results: MaterializationResult[],
  tx: Prisma.TransactionClient,
) {
  const remediation = await qualityJourneyRemediationScope(approved.journey.id, approved.journey.activeCycleId, tx)
  if (!remediation) return
  const source = await tx.qualityJourneyExecutionCycle.findUniqueOrThrow({
    where: { id: remediation.sourceExecutionCycleId },
  })
  const frozen = JSON.parse(source.preparedCapsulesJson) as Array<{
    materializationId: string
    scenarioRevisionId: string
  }>
  for (const { materialization } of results) {
    const predecessorId = frozen.find(
      c => c.scenarioRevisionId === materialization.scenarioRevisionId,
    )?.materializationId
    if (!predecessorId) throw new ServiceError('Correction lacks predecessor materialization lineage.', 'CONFLICT')
    const predecessor = await tx.qualityJourneyAutomationMaterialization.findUniqueOrThrow({
      where: { id: predecessorId },
    })
    const before = JSON.parse(predecessor.artifactJson)
    const after = JSON.parse(materialization.artifactJson)
    if (hash(before.steps) === hash(after.steps))
      throw new ServiceError('Unchanged automation requires a rerun, not an automation correction.', 'CONFLICT')
    const link = {
      source: { kind: 'RUNTIME_CAPSULE', artifactId: materialization.id, contentHash: hash(after) },
      target: { kind: 'RUNTIME_CAPSULE', artifactId: predecessor.id, contentHash: hash(before) },
      relation: 'SUPERSEDES',
    }
    await tx.qualityJourneyArtifactLink.create({
      data: {
        id: idFor('remediation-link', materialization.id),
        journeyId: approved.journey.id,
        targetProjectId: approved.journey.targetProjectId,
        cycleId: approved.journey.activeCycleId,
        relation: link.relation,
        sourceJson: json(link.source),
        targetJson: json(link.target),
        linkHash: hash(link),
      },
    })
  }
}

registerInternalScenarioAutomationReadiness('AUTOMATOR', readInternalAutomatorAssignment)
