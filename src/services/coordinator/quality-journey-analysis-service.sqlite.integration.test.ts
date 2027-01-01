import { readSavedScenarioLineage } from '@/services/test-case/saved-scenario-lineage'
import { readReviewPlacement } from './reviewed-placement'
import { seedHistoricalJourney } from '@/test/historical-journey-fixture'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PrismaClient, type QualityJourney } from '@prisma/client'
import { afterEach, describe, expect, it } from 'vitest'
import {
  copyMigratedTestDatabase,
  createTargetProjectFixture,
  seedPreDesignerHistory,
} from '@/test/migrated-test-database'
import { managedSpecializedFixture } from '@/test/managed-journey-specialized-fixture'
import { clearAgentFactoryProviderAdaptersForTest, registerAgentFactoryProviderAdapter } from '@/lib/quality-journey'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import {
  acceptExternalQualityJourneySubmissionInTransaction,
  admitExternalQualityJourneyAnalyzer,
  cancelQualityJourneyWork,
  claimExternalQualityJourneyAnalyzer,
  claimQualityJourneyWork,
  dispatchQualityJourneyWork,
  getQualityJourney,
  resumeQualityJourney,
  revokeQualityJourneyWorkAuthorization,
  readExternalQualityJourneySubmissionOutcome,
  submitDurableQualityJourneyCommand,
} from './quality-journey-service'
import {
  answerQualityJourneyAnalysisQuestion,
  decideQualityJourneyAnalysis,
  getQualityJourneyAnalysis,
  publishQualityJourneyAnalysis,
  requestQualityJourneyAnalysisRevision,
  submitExternalQualityJourneyAnalysisSuccessor,
  submitQualityJourneyAnalysisSuccessor,
} from './quality-journey-analysis-service'
import {
  getQualityJourneyDiscovery,
  revalidateQualityJourneyDiscovery,
  retryQualityJourneyDiscovery,
  submitQualityJourneyResourceResolution,
  submitExternalQualityJourneyResourceResolution,
  submitExternalQualityJourneyTargetObservation,
  submitQualityJourneyTargetObservation,
} from './quality-journey-discovery-service'
import {
  commentQualityJourneyScenarioPortfolio,
  decideQualityJourneyScenarios,
  disposeQualityJourneyScenarioComment,
  getQualityJourneyScenarioPortfolio,
  internalScenarioPortfolioRevisionId,
  publishQualityJourneyScenarioPortfolio,
  requestQualityJourneyScenarioRevision,
  startQualityJourneyScenarioDesign,
  submitQualityJourneyScenarioPortfolio,
  submitExternalQualityJourneyScenarioPortfolio,
} from './quality-journey-scenario-service'
import {
  createQualityJourneyKernelState,
  discoveryBrowserReceiptIssuer,
  discoveryBrowserVerificationStrength,
  hashScenarioPortfolio,
  qualityJourneyRoleDefinitions,
  qualityJourneyRoleRegistryVersion,
} from '@/lib/quality-journey'
import { defaultOperationDefinitions } from '@/lib/operation-catalog'
import {
  builtInStepDefinitions,
  canonicalStepDefinitionJson,
  computeStepDefinitionHashes,
  computeStepReferenceHash,
  stepInvocationSchema,
} from '../../../packages/cucumber-runtime/src/step-definitions/index.ts'
import {
  getQualityJourneyAutomationContext,
  materializeQualityJourneyApprovedScenarios,
  materializeExternalQualityJourneyApprovedScenarios,
} from './quality-journey-automation-service'
import { approveQualityJourneyRemediation } from './quality-journey-triage-service'
import {
  getQualityJourneyLibraryArtifact,
  listQualityJourneyArtifactLibrary,
} from './quality-journey-artifact-library-service'

const workspaces: string[] = []
const databasePaths = new WeakMap<PrismaClient, string>()
const digest = (character: string) => `sha256:${character.repeat(64)}`
const hash = (value: unknown) => `sha256:${createHash('sha256').update(canonicalContractJson(value)).digest('hex')}`
const phaseSixId = (kind: string, ...parts: string[]) =>
  `qja_${kind}_${createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 24)}`

async function seedDiscoveryBrowserReceipt(
  client: PrismaClient,
  input: {
    artifactId: string
    journeyId: string
    targetProjectId: string
    cycleId: string
    discoveryRevisionId: string
    workItemId: string
    snapshotId: string
  },
) {
  const receipt = {
    schemaVersion: 'appraise.discovery-browser-receipt/v1' as const,
    issuer: discoveryBrowserReceiptIssuer,
    verificationStrength: discoveryBrowserVerificationStrength,
    artifactId: input.artifactId,
    sessionId: `${input.artifactId}-session`,
    sessionGeneration: 1,
    processInstanceId: 'browser-process-1',
    journeyId: input.journeyId,
    targetProjectId: input.targetProjectId,
    cycleId: input.cycleId,
    discoveryRevisionId: input.discoveryRevisionId,
    workItemId: input.workItemId,
    environmentId: 'environment-analysis-1',
    environmentScopeVersion: 1,
    routeId: '/checkout',
    snapshotId: input.snapshotId,
    accessMode: 'ANONYMOUS' as const,
    accessOutcome: 'ACTIVE' as const,
    capturedAt: '2026-09-04T00:00:00.000Z',
    url: 'https://example.test/checkout',
    title: 'Checkout',
    observationFacts: ['Checkout is visible.'],
    observationFactsHash: hash(['Checkout is visible.']),
    note: 'Human-confirmed browser access records local access only; it does not identify a natural person or attest IdP identity.',
  }
  const contentHash = hash(receipt)
  await client.qualityJourneyArtifact.create({
    data: {
      id: `${input.artifactId}-record`,
      identityKey: `test-discovery-browser-receipt:${input.artifactId}`,
      journeyId: input.journeyId,
      targetProjectId: input.targetProjectId,
      cycleId: input.cycleId,
      kind: 'DISCOVERY_BROWSER_RECEIPT',
      artifactId: input.artifactId,
      contentHash,
      artifactJson: canonicalContractJson(receipt),
    },
  })
  return { artifactId: input.artifactId, contentHash }
}

afterEach(async () => {
  clearAgentFactoryProviderAdaptersForTest()
  await Promise.all(workspaces.splice(0).map(workspace => fs.rm(workspace, { recursive: true, force: true })))
})

async function fixture() {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-quality-journey-analysis-'))
  workspaces.push(workspace)
  const databasePath = path.join(workspace, 'appraise.db')
  await copyMigratedTestDatabase(databasePath)
  const client = new PrismaClient({ datasources: { db: { url: `file:${databasePath}` } } })
  databasePaths.set(client, databasePath)
  await createTargetProjectFixture(client, {
    id: 'target-analysis-1',
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: `path:${workspace}`,
    canonicalPath: workspace,
    displayName: 'Analysis fixture',
    fingerprint: digest('a'),
  })
  await client.environment.create({
    data: {
      id: 'environment-analysis-1',
      name: 'local',
      baseUrl: 'https://example.test',
      targetProjectId: 'target-analysis-1',
    },
  })
  await client.module.create({
    data: { id: 'module-analysis-1', name: 'Checkout', targetProjectId: 'target-analysis-1' },
  })
  await client.locatorGroup.create({
    data: {
      id: 'locator-group-analysis-1',
      name: 'Checkout route',
      route: '/checkout',
      moduleId: 'module-analysis-1',
      targetProjectId: 'target-analysis-1',
    },
  })
  return client
}

function reconnect(client: PrismaClient) {
  const databasePath = databasePaths.get(client)
  if (!databasePath) throw new Error('Fixture database path is unavailable.')
  const replacement = new PrismaClient({ datasources: { db: { url: `file:${databasePath}` } } })
  databasePaths.set(replacement, databasePath)
  return replacement
}

function frozenRouteAssertionDefinition() {
  const operation = defaultOperationDefinitions.find(
    candidate => candidate.id === 'browser.navigation.assertion.assert.url.route.equals',
  )!
  const definition = builtInStepDefinitions.find(
    candidate =>
      candidate.execution.kind === 'operation' &&
      candidate.execution.handlerId === operation.handler.id &&
      candidate.execution.handlerVersion === operation.handler.version,
  )!
  return definition
}

function reportReviewKernelState(reportReview: QualityJourney) {
  return createQualityJourneyKernelState({
    journeyId: reportReview.id,
    targetProjectId: reportReview.targetProjectId,
    activeCycleId: reportReview.activeCycleId,
    stage: 'REPORT_REVIEW',
    activeRevisionIds: JSON.parse(reportReview.activeRevisionIdsJson),
    ...(reportReview.analysisReviewHash ? { analysisReviewHash: reportReview.analysisReviewHash } : {}),
    unresolvedQuestionIds: JSON.parse(reportReview.unresolvedQuestionIdsJson),
    blockerIds: JSON.parse(reportReview.blockerIdsJson),
    activeWorkItemIds: JSON.parse(reportReview.activeWorkItemIdsJson),
  })
}

function charter(journeyId: string, cycleId: string, requirementRevisionId: string, suffix = '1') {
  return {
    schemaVersion: 'appraise.quality-journey/v1' as const,
    charterId: `analysis-charter-${suffix}`,
    analysisRevisionId: `analysis-revision-${suffix}`,
    journeyId,
    targetProjectId: 'target-analysis-1',
    cycleId,
    requirementRevisionId,
    objectives: ['Allow checkout.'],
    scope: { included: ['Checkout'], excluded: [] },
    actors: ['Shopper'],
    requirements: [
      { requirementId: 'REQ-CHECKOUT-1', statement: 'A shopper can reach checkout.', sourceRefs: ['brief:1'] },
    ],
    obligations: [
      {
        obligationId: 'OBL-CHECKOUT-1',
        requirementId: 'REQ-CHECKOUT-1',
        statement: 'The checkout page opens.',
        acceptanceSignals: ['Checkout route'],
      },
    ],
    constraints: [],
    assumptions: ['The user is authenticated.'],
    risks: [],
    acceptanceSignals: ['Checkout route'],
    retiredRequirementIds: [],
    questions: [
      {
        questionId: 'question-payment',
        prompt: 'Which payment method is in scope?',
        required: true,
        rationale: 'The scenario depends on it.',
      },
    ],
    resolvedQuestionAnswerIds: [],
  }
}

async function readyAnalyzer(client: PrismaClient, managed = false) {
  const created = await seedHistoricalJourney(
    {
      targetProjectId: 'target-analysis-1',
      idempotencyKey: 'create-analysis',
      requirement: { objective: 'Checkout' },
      ...(managed ? { hostingMode: 'APP_SERVER_LOCAL_V1' as const } : {}),
    },
    client,
  )
  if (managed) await seedPreDesignerHistory(client, created.journey.journeyId)
  const authority = managed
    ? await managedSpecializedFixture(client, {
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
      })
    : undefined
  const requirementRevision = await client.qualityJourneyRevision.findUniqueOrThrow({
    where: { id: created.journey.activeRevisionIds.journey },
  })
  await submitDurableQualityJourneyCommand(
    {
      schemaVersion: 'appraise.quality-journey/v1',
      commandId: 'submit-requirement',
      journeyId: created.journey.journeyId,
      targetProjectId: 'target-analysis-1',
      actor: 'USER',
      command: 'SUBMIT_REQUIREMENT',
      expectedStateHash: created.journey.stateHash,
      idempotencyKey: 'submit-requirement',
      inputArtifactRefs: [],
      payload: {
        journeyRevisionId: created.journey.activeRevisionIds.journey,
        requirementHash: requirementRevision.contentHash,
      },
    },
    client,
    authority?.human,
  )
  const state = await getQualityJourney(
    { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
    client,
  )
  const claim = authority
    ? await authority.claim('REQUIREMENT_ANALYZER')
    : await claimQualityJourneyWork(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1', role: 'REQUIREMENT_ANALYZER' },
        client,
      )
  registerAgentFactoryProviderAdapter({
    adapterId: 'analysis-test-adapter',
    supports: request => request.attemptId === claim.attempt.id,
    dispatch: async request => ({
      schemaVersion: 'appraise.quality-journey/v1',
      outcome: 'STARTED',
      spawnReceiptId: `receipt-${request.attemptId}`,
      assignmentId: request.assignmentId,
      workItemId: request.workItemId,
      attemptId: request.attemptId,
      roleDefinitionDigest: request.roleDefinitionDigest,
      capabilityProfileDigest: request.capabilityProfileDigest,
      effectiveWorker: {
        modelId: 'provider-selected',
        reasoningLevel: 'HIGH',
        latencyPreference: 'DELIBERATE',
        toolIds: request.scope.permittedTools,
      },
      boundaries: request.requiredBoundaries.map(boundary => ({
        boundary: boundary.boundary,
        requested: boundary.allowedValues,
        effective: boundary.allowedValues,
        status: 'VERIFIED',
        evidence: [digest('f')],
      })),
      startedAt: '2026-09-01T00:00:00.000Z',
    }),
  })
  if (!authority)
    await dispatchQualityJourneyWork(
      {
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        workItemId: claim.workItem.id,
        leaseId: claim.attempt.leaseId,
        ownerToken: claim.ownerToken,
      },
      client,
    )
  return { created, state, claim, authority }
}

const externalPrincipal = { principalId: 'coordinator:fixture-project', assurance: 'PROJECT_CREDENTIAL_ONLY' as const }

async function readyExternalAnalyzer(client: PrismaClient, suffix = '') {
  const created = await seedHistoricalJourney(
    {
      targetProjectId: 'target-analysis-1',
      idempotencyKey: `create-external-analysis${suffix}`,
      requirement: { objective: 'Checkout' },
    },
    client,
  )
  const revision = await client.qualityJourneyRevision.findUniqueOrThrow({
    where: { id: created.journey.activeRevisionIds.journey },
  })
  await submitDurableQualityJourneyCommand(
    {
      schemaVersion: 'appraise.quality-journey/v1',
      commandId: `submit-external-requirement${suffix}`,
      journeyId: created.journey.journeyId,
      targetProjectId: 'target-analysis-1',
      actor: 'USER',
      command: 'SUBMIT_REQUIREMENT',
      expectedStateHash: created.journey.stateHash,
      idempotencyKey: `submit-external-requirement${suffix}`,
      inputArtifactRefs: [],
      payload: { journeyRevisionId: revision.id, requirementHash: revision.contentHash },
    },
    client,
  )
  return created
}

function registerStartedAnalyzerAdapter(
  attemptId: string,
  adapterId: string,
  latencyPreference: 'FAST' | 'DELIBERATE' = 'DELIBERATE',
) {
  registerAgentFactoryProviderAdapter({
    adapterId,
    supports: request => request.attemptId === attemptId,
    dispatch: async request => ({
      schemaVersion: 'appraise.quality-journey/v1',
      outcome: 'STARTED',
      spawnReceiptId: `receipt-${request.attemptId}`,
      assignmentId: request.assignmentId,
      workItemId: request.workItemId,
      attemptId: request.attemptId,
      roleDefinitionDigest: request.roleDefinitionDigest,
      capabilityProfileDigest: request.capabilityProfileDigest,
      effectiveWorker: {
        modelId: 'provider-selected',
        reasoningLevel: 'HIGH',
        latencyPreference,
        toolIds: request.scope.permittedTools,
      },
      boundaries: request.requiredBoundaries.map(boundary => ({
        boundary: boundary.boundary,
        requested: boundary.allowedValues,
        effective: boundary.allowedValues,
        status: 'VERIFIED',
        evidence: [digest('f')],
      })),
      startedAt: '2026-09-01T00:00:00.000Z',
    }),
  })
}

/** Builds the smallest real Phase 3/4 lineage needed by the Phase 5 successor
 * tests.  It deliberately goes through the public services: a revision
 * successor must not be tested against synthetic discovery authority. */
function fixtureResolutionEvidence(
  managed: boolean,
  discovery: { analysisRevisionArtifactId: string; analysisRevisionContentHash: string },
  observationReceipt: { artifactId: string; contentHash: string },
) {
  return managed
    ? { artifactId: discovery.analysisRevisionArtifactId, contentHash: discovery.analysisRevisionContentHash }
    : observationReceipt
}

async function completedDiscovery(client: PrismaClient, suffix: string, managed = false) {
  const { created, claim, authority } = await readyAnalyzer(client, managed)
  type WorkerInput = Parameters<NonNullable<typeof authority>['write']>[1]
  const submitAnalysis = (input: WorkerInput, fixtureClient: PrismaClient) =>
    authority
      ? authority.write('ANALYSIS_SUBMIT', input, submitExternalQualityJourneyAnalysisSuccessor)
      : submitQualityJourneyAnalysisSuccessor(input, fixtureClient)
  const submitObservation = (input: WorkerInput, fixtureClient: PrismaClient) =>
    authority
      ? authority.write('TARGET_OBSERVATION_SUBMIT', input, submitExternalQualityJourneyTargetObservation)
      : submitQualityJourneyTargetObservation(input, fixtureClient)
  const submitResources = (input: WorkerInput, fixtureClient: PrismaClient) =>
    authority
      ? authority.write('RESOURCE_RESOLUTION_SUBMIT', input, submitExternalQualityJourneyResourceResolution)
      : submitQualityJourneyResourceResolution(input, fixtureClient)
  const submitted = await submitAnalysis(
    {
      journeyId: created.journey.journeyId,
      targetProjectId: 'target-analysis-1',
      workItemId: claim.workItem.id,
      attemptId: claim.attempt.id,
      leaseId: claim.attempt.leaseId,
      ownerToken: claim.ownerToken,
      idempotencyKey: `${suffix}-analysis-submit`,
      charter: {
        ...charter(
          created.journey.journeyId,
          created.journey.activeCycleId,
          created.journey.activeRevisionIds.journey,
          suffix,
        ),
        // This fixture targets the five specialized session boundaries. Managed
        // human-follow-up rounds are exercised by the dedicated M06 lineage case.
        ...(managed ? { questions: [] } : {}),
      },
    },
    client,
  )
  if (!managed)
    await answerQualityJourneyAnalysisQuestion(
      {
        idempotencyKey: `${suffix}-answer`,
        answer: {
          schemaVersion: 'appraise.quality-journey/v1',
          answerId: `${suffix}-answer`,
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          analysisRevisionId: submitted.analysisRevision.id,
          questionId: 'question-payment',
          answer: 'Card payment.',
          actor: 'USER',
        },
      },
      client,
      authority?.human,
    )
  const analysisRef = {
    kind: 'ANALYSIS_CHARTER_REVISION' as const,
    artifactId: `analysis-charter-${suffix}`,
    revisionId: `analysis-revision-${suffix}`,
    contentHash: submitted.analysisRevision.contentHash,
  }
  const readyForPublish = await getQualityJourney(
    { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
    client,
  )
  await publishQualityJourneyAnalysis(
    {
      schemaVersion: 'appraise.quality-journey/v1',
      commandId: `${suffix}-publish-analysis`,
      journeyId: created.journey.journeyId,
      targetProjectId: 'target-analysis-1',
      actor: 'RUNNER',
      command: 'PUBLISH_ANALYSIS',
      expectedStateHash: readyForPublish.journey.stateHash,
      idempotencyKey: `${suffix}-publish-analysis`,
      inputArtifactRefs: [analysisRef],
      payload: {
        artifactRevisionId: submitted.analysisRevision.id,
        artifactHash: submitted.analysisRevision.contentHash,
      },
    },
    client,
    authority?.credentials,
  )
  const readyForDecision = await getQualityJourney(
    { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
    client,
  )
  await decideQualityJourneyAnalysis(
    {
      schemaVersion: 'appraise.quality-journey/v1',
      commandId: `${suffix}-approve-analysis`,
      journeyId: created.journey.journeyId,
      targetProjectId: 'target-analysis-1',
      actor: 'USER',
      command: 'DECIDE_ANALYSIS',
      expectedStateHash: readyForDecision.journey.stateHash,
      idempotencyKey: `${suffix}-approve-analysis`,
      inputArtifactRefs: [analysisRef],
      payload: {
        revisionId: submitted.analysisRevision.id,
        contentHash: submitted.analysisRevision.contentHash,
        decision: 'APPROVED',
      },
    },
    client,
    authority?.human,
  )
  const discovery = (
    await getQualityJourneyDiscovery(
      { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
      client,
    )
  ).revisions[0]
  const observationReceipt = await seedDiscoveryBrowserReceipt(client, {
    artifactId: `${suffix}-evidence`,
    journeyId: created.journey.journeyId,
    targetProjectId: 'target-analysis-1',
    cycleId: created.journey.activeCycleId,
    discoveryRevisionId: discovery.id,
    workItemId: discovery.scoutWorkItemId,
    snapshotId: `${suffix}-snapshot`,
  })
  const [scout, resource] = await Promise.all([
    authority
      ? authority.claim('SCOUT')
      : claimQualityJourneyWork(
          { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1', role: 'SCOUT' },
          client,
        ),
    authority
      ? authority.claim('RESOURCE_EXPLORER')
      : claimQualityJourneyWork(
          { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1', role: 'RESOURCE_EXPLORER' },
          client,
        ),
  ])
  registerStartedAnalyzerAdapter(scout.attempt.id, `${suffix}-scout-adapter`, 'FAST')
  registerStartedAnalyzerAdapter(resource.attempt.id, `${suffix}-resource-adapter`, 'FAST')
  if (!authority)
    await Promise.all(
      [scout, resource].map(work =>
        dispatchQualityJourneyWork(
          {
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            workItemId: work.workItem.id,
            leaseId: work.attempt.leaseId,
            ownerToken: work.ownerToken,
          },
          client,
        ),
      ),
    )
  const inputArtifacts = JSON.parse(discovery.scoutWorkItem.inputArtifactRefsJson)
  const baseBundle = {
    schemaVersion: 'appraise.quality-journey/v1' as const,
    journeyId: created.journey.journeyId,
    targetProjectId: 'target-analysis-1',
    cycleId: created.journey.activeCycleId,
    analysisRevision: {
      artifactId: discovery.analysisRevisionArtifactId,
      revisionId: submitted.analysisRevision.id,
      contentHash: discovery.analysisRevisionContentHash,
    },
    analysisApproval: {
      artifactId: discovery.analysisApprovalArtifactId,
      contentHash: discovery.analysisApprovalContentHash,
    },
    approvedRequirementSetHash: discovery.approvedRequirementSetHash,
    inputArtifacts,
    evidenceReceipts: [observationReceipt],
  }
  const scoutScope = JSON.parse(discovery.scoutWorkItem.authorizationScopeJson)
  await submitObservation(
    {
      journeyId: created.journey.journeyId,
      targetProjectId: 'target-analysis-1',
      discoveryRevisionId: discovery.id,
      workItemId: scout.workItem.id,
      attemptId: scout.attempt.id,
      leaseId: scout.attempt.leaseId,
      ownerToken: scout.ownerToken,
      idempotencyKey: `${suffix}-observation`,
      expectedInputHash: discovery.scoutInputHash,
      expectedScopeHash: hash(scoutScope),
      bundle: {
        ...baseBundle,
        bundleId: `${suffix}-observation-bundle`,
        workItemId: scout.workItem.id,
        attemptId: scout.attempt.id,
        authorizationId: scout.attempt.authorizationId!,
        inputHash: discovery.scoutInputHash,
        assignmentScopeHash: hash(scoutScope),
        observedAt: '2026-09-04T00:00:00.000Z',
        targetSnapshot: {
          snapshotId: `${suffix}-snapshot`,
          capturedAt: '2026-09-04T00:00:00.000Z',
          contentHash: observationReceipt.contentHash,
        },
        observations: [
          {
            observationId: `${suffix}-observation`,
            snapshotId: `${suffix}-snapshot`,
            routeId: '/checkout',
            environmentId: 'environment-analysis-1',
            fact: 'Checkout is visible.',
            evidenceReceiptIds: [`${suffix}-evidence`],
            confidence: 'HIGH' as const,
            confidenceRationale: 'The snapshot directly shows the checkout.',
            stability: 'STABLE' as const,
            stabilityRationale: 'The route is part of the registered target.',
            revalidationPolicy: { triggers: ['environment_registry_changed'] },
          },
        ],
      },
    },
    client,
  )
  const frozenResources = (
    JSON.parse(discovery.resourceScopeJson) as {
      resources: Array<{ id: string; kind: string }>
    }
  ).resources
  const frozenResource = frozenResources.find(resource => resource.kind !== 'MODULE')!
  const frozenModule = frozenResources.find(resource => resource.kind === 'MODULE')!
  const resourceScope = JSON.parse(discovery.resourceWorkItem.authorizationScopeJson)
  const resolutionEvidence = fixtureResolutionEvidence(managed, discovery, observationReceipt)
  await submitResources(
    {
      journeyId: created.journey.journeyId,
      targetProjectId: 'target-analysis-1',
      discoveryRevisionId: discovery.id,
      workItemId: resource.workItem.id,
      attemptId: resource.attempt.id,
      leaseId: resource.attempt.leaseId,
      ownerToken: resource.ownerToken,
      idempotencyKey: `${suffix}-resource`,
      expectedInputHash: discovery.resourceInputHash,
      expectedScopeHash: hash(resourceScope),
      bundle: {
        ...baseBundle,
        bundleId: `${suffix}-resource-bundle`,
        workItemId: resource.workItem.id,
        attemptId: resource.attempt.id,
        authorizationId: resource.attempt.authorizationId!,
        inputHash: discovery.resourceInputHash,
        assignmentScopeHash: hash(resourceScope),
        evidenceReceipts: [resolutionEvidence],
        resolvedAt: '2026-09-04T00:00:00.000Z',
        destinationModuleId: frozenModule.id.slice('module:'.length),
        approvedRequirementIds: ['REQ-CHECKOUT-1'],
        reusable: frozenResources.map((resource, index) => ({
          resourceId: resource.id,
          resourceKind: resource.kind,
          requirementId: 'REQ-CHECKOUT-1',
          rank: index + 1,
          explanation: 'The frozen resource is compatible.',
          evidenceReceiptIds: [resolutionEvidence.artifactId],
          reasonCode: 'COMPATIBLE' as const,
        })),
        incompatible: [],
        stale: [],
        crossTarget: [],
        missing: [],
      },
    },
    client,
  )
  const completed = await client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: discovery.id } })
  return { created, submitted, discovery: completed, frozenResource, authority }
}

async function seedDiscoveryBuiltIns(client: PrismaClient) {
  const discoveryDefinition = frozenRouteAssertionDefinition()
  const discoveryDefinitionHashes = computeStepDefinitionHashes(discoveryDefinition)
  await client.stepDefinition.create({
    data: {
      id: discoveryDefinition.identity.id,
      version: discoveryDefinition.identity.version,
      status: 'ready',
      title: discoveryDefinition.intent.title,
      description: discoveryDefinition.intent.description,
      definitionJson: canonicalContractJson(discoveryDefinition),
      definitionHash: discoveryDefinitionHashes.definitionHash,
      humanProjectionHash: discoveryDefinitionHashes.humanProjectionHash,
      executionHash: discoveryDefinitionHashes.executionHash,
      provenanceJson: canonicalContractJson(discoveryDefinition.provenance),
      executionBinding: {
        create: {
          kind: 'operation',
          bindingJson: canonicalContractJson(discoveryDefinition.execution),
          bindingHash: discoveryDefinitionHashes.executionHash,
        },
      },
    },
  })
  const otherBuiltIns = builtInStepDefinitions.filter(
    definition => definition.identity.id !== discoveryDefinition.identity.id,
  )
  const wrongHashDefinition = otherBuiltIns[0]!
  const wrongProvenanceDefinition = otherBuiltIns[1]!
  const wrongProvenanceHash = computeStepDefinitionHashes(wrongProvenanceDefinition).definitionHash
  await client.stepDefinition.createMany({
    data: [
      {
        id: wrongHashDefinition.identity.id,
        version: wrongHashDefinition.identity.version,
        status: 'ready',
        title: wrongHashDefinition.intent.title,
        description: wrongHashDefinition.intent.description,
        definitionJson: canonicalContractJson(wrongHashDefinition),
        definitionHash: digest('f'),
        provenanceJson: canonicalContractJson(wrongHashDefinition.provenance),
      },
      {
        id: wrongProvenanceDefinition.identity.id,
        version: wrongProvenanceDefinition.identity.version,
        status: 'ready',
        title: wrongProvenanceDefinition.intent.title,
        description: wrongProvenanceDefinition.intent.description,
        definitionJson: canonicalContractJson(wrongProvenanceDefinition),
        definitionHash: wrongProvenanceHash,
        provenanceJson: canonicalContractJson({ ...wrongProvenanceDefinition.provenance, createdBy: 'other' }),
      },
    ],
  })
  return { discoveryDefinition, discoveryDefinitionHashes }
}

async function seedRemediationAssertionDefinitions(
  client: PrismaClient,
  discoveryDefinition: ReturnType<typeof frozenRouteAssertionDefinition>,
) {
  const rebindAssertion = (suffix: string) => ({
    ...discoveryDefinition,
    identity: { ...discoveryDefinition.identity, id: `${discoveryDefinition.identity.id}-${suffix}` },
  })
  const correctedDefinition = rebindAssertion('correction')
  const mixedCorrectionDefinition = rebindAssertion('mixed-correction')
  for (const definition of [correctedDefinition, mixedCorrectionDefinition]) {
    const definitionHashes = computeStepDefinitionHashes(definition)
    await client.stepDefinition.create({
      data: {
        id: definition.identity.id,
        version: definition.identity.version,
        status: 'ready',
        title: definition.intent.title,
        description: definition.intent.description,
        definitionJson: canonicalContractJson(definition),
        definitionHash: definitionHashes.definitionHash,
        humanProjectionHash: definitionHashes.humanProjectionHash,
        executionHash: definitionHashes.executionHash,
        provenanceJson: canonicalContractJson(definition.provenance),
        executionBinding: {
          create: {
            kind: 'operation',
            bindingJson: canonicalContractJson(definition.execution),
            bindingHash: definitionHashes.executionHash,
          },
        },
      },
    })
    await client.projectResourceOwnership.create({
      data: {
        entityType: 'step-definition',
        entityId: definition.identity.id,
        targetProjectId: 'target-analysis-1',
        scope: 'project',
        origin: 'SYNTHETIC_FIXTURE_ONLY',
        contentHash: definitionHashes.definitionHash,
      },
    })
  }
  return [correctedDefinition, mixedCorrectionDefinition] as const
}

describe('Quality Journey Phase 3 through Phase 5 control plane', () => {
  it('covers replay, revocation, stale sessions and changed payloads for Analyzer, Scout, Explorer, Designer and Automator', async () => {
    const client = await fixture()
    try {
      await seedDiscoveryBuiltIns(client)
      const { created, discovery, frozenResource, authority } = await completedDiscovery(
        client,
        'managed-boundaries',
        true,
      )
      if (!authority) throw new Error('Managed authority fixture was not activated.')
      const scenarioStartState = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await startQualityJourneyScenarioDesign(
        {
          schemaVersion: 'appraise.quality-journey/v1',
          commandId: 'start-scenarios-1',
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          actor: 'RUNNER',
          expectedStateHash: scenarioStartState.journey.stateHash,
          idempotencyKey: 'start-scenarios-1',
          inputArtifactRefs: [],
          command: 'START_SCENARIO_DESIGN',
          payload: {},
        },
        client,
        authority.credentials,
      )
      const designerClaim = await authority.claim('TEST_SCENARIO_DESIGNER')
      const portfolioId = `qjs_designer_${createHash('sha256')
        .update(`${created.journey.journeyId}:${created.journey.activeCycleId}`)
        .digest('hex')
        .slice(0, 24)}`
      const portfolioRevisionId = internalScenarioPortfolioRevisionId(
        created.journey.journeyId,
        designerClaim.attempt.id,
      )
      const scenarioPortfolio = {
        schemaVersion: 'appraise.quality-journey/v1' as const,
        portfolioId,
        portfolioRevisionId,
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        cycleId: created.journey.activeCycleId,
        discoveryRevisionId: discovery.id,
        discoveryCompletionHash: (
          await client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: discovery.id } })
        ).completionHash!,
        coverageRationale: 'The set covers checkout confirmation while retaining an explicitly deferred branch.',
        graph: {
          edges: [
            {
              sourceScenarioRevisionId: 'scenario-1-r1',
              targetScenarioRevisionId: 'scenario-2-r1',
              relation: 'BRANCHES_TO' as const,
              rationale: 'A shopper can continue through the alternate checkout branch.',
            },
          ],
          sharedSetup: [
            {
              setupId: 'checkout-session',
              label: 'Authenticated checkout session',
              scenarioRevisionIds: ['scenario-1-r1', 'scenario-2-r1'],
            },
          ],
        },
        scenarios: ['scenario-1', 'scenario-2', 'scenario-3'].map((stableScenarioId, index) => ({
          stableScenarioId,
          scenarioRevisionId: `${stableScenarioId}-r1`,
          behavioralIntent: {
            // The two approved revisions deliberately have equivalent target
            // intent so the second materialization must reuse the first
            // durable semantic binding, not rediscover an arbitrary case.
            title: index < 2 ? 'Checkout' : 'Checkout 3',
            narrative: 'A shopper completes checkout.',
            requirementIds: ['REQ-CHECKOUT-1'],
            coverageChecks: [
              {
                criterionIndex: 0,
                actionStepIndex: 0,
                assertionStepIndex: 0,
                wouldFailIf: 'Checkout opened the wrong route.',
              },
            ],
            expectedSignals: ['Checkout route'],
            steps: [{ stepId: `${stableScenarioId}-step`, action: 'Assert URL route equals', expected: '/checkout' }],
          },
          enrichment: {
            observationIds: ['managed-boundaries-observation'],
            resourceAssumptionIds: [frozenResource.id],
            feasibilityNotes: [],
          },
          layout: { x: index * 100, y: 0, sequence: index },
        })),
      }
      const portfolioHash = hashScenarioPortfolio(scenarioPortfolio)
      const scenarioOutputs = [
        {
          kind: 'SCENARIO_PORTFOLIO_REVISION' as const,
          artifactId: portfolioId,
          revisionId: portfolioRevisionId,
          contentHash: portfolioHash,
        },
        ...scenarioPortfolio.scenarios.map(scenario => ({
          kind: 'SCENARIO_REVISION' as const,
          artifactId: scenario.stableScenarioId,
          revisionId: scenario.scenarioRevisionId,
          contentHash: hash(scenario),
        })),
      ]
      const result = {
        schemaVersion: 'appraise.quality-journey/v1' as const,
        assignmentId: designerClaim.assignment.assignmentId,
        workItemId: designerClaim.workItem.id,
        attemptId: designerClaim.attempt.id,
        roleContractDigest: designerClaim.assignment.roleDefinition.digest,
        inputHash: designerClaim.assignment.inputHash,
        role: 'TEST_SCENARIO_DESIGNER' as const,
        status: 'COMPLETED' as const,
        outputs: scenarioOutputs,
        evidenceReceipts: [],
        assumptions: [],
        blockers: [],
        unresolvedQuestions: [],
        submittedAt: '2026-09-04T00:00:00.000Z',
      }
      const scenarioSubmission = {
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        workItemId: designerClaim.workItem.id,
        attemptId: designerClaim.attempt.id,
        leaseId: designerClaim.attempt.leaseId,
        ownerToken: designerClaim.ownerToken,
        idempotencyKey: 'scenario-submit-1',
        expectedInputHash: designerClaim.assignment.inputHash,
        expectedScopeHash: hash(JSON.parse(designerClaim.workItem.authorizationScopeJson)),
        portfolio: scenarioPortfolio,
        result,
      }
      const externalSubmission = <T extends { ownerToken: string }>(
        { ownerToken, ...payload }: T,
        claim: typeof designerClaim,
      ) => ({
        ...payload,
        assignmentId: claim.assignment.assignmentId,
        assignmentGeneration: claim.assignmentGeneration,
        assignmentSecret: ownerToken,
      })
      for (const override of [{ portfolioId: 'foreign-portfolio' }, { portfolioRevisionId: 'foreign-revision' }]) {
        const portfolio = { ...scenarioPortfolio, ...override }
        await expect(
          submitExternalQualityJourneyScenarioPortfolio(
            externalSubmission(
              {
                ...scenarioSubmission,
                portfolio,
                result: {
                  ...result,
                  outputs: [
                    {
                      kind: 'SCENARIO_PORTFOLIO_REVISION',
                      artifactId: portfolio.portfolioId,
                      revisionId: portfolio.portfolioRevisionId,
                      contentHash: hashScenarioPortfolio(portfolio),
                    },
                    ...scenarioOutputs.slice(1),
                  ],
                },
              },
              designerClaim,
            ),
            authority.principal,
            client,
            authority.credentials,
          ),
        ).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('Appraise-issued portfolio') })
      }
      expect(await client.qualityJourneyScenarioPortfolioRevision.count()).toBe(0)
      await authority.write(
        'SCENARIO_PORTFOLIO_SUBMIT',
        scenarioSubmission,
        submitExternalQualityJourneyScenarioPortfolio,
      )
      const submittedScenarioState = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const portfolioRef = {
        kind: 'SCENARIO_PORTFOLIO_REVISION' as const,
        artifactId: portfolioId,
        revisionId: portfolioRevisionId,
        contentHash: portfolioHash,
      }
      await publishQualityJourneyScenarioPortfolio(
        {
          schemaVersion: 'appraise.quality-journey/v1',
          commandId: 'publish-scenarios-1',
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          actor: 'RUNNER',
          command: 'PUBLISH_SCENARIO_PORTFOLIO',
          expectedStateHash: submittedScenarioState.journey.stateHash,
          idempotencyKey: 'publish-scenarios-1',
          inputArtifactRefs: [portfolioRef],
          payload: { artifactRevisionId: portfolioRevisionId, artifactHash: portfolioHash },
        },
        client,
        authority.credentials,
      )
      const reviewed = await getQualityJourneyScenarioPortfolio(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const placement = await readReviewPlacement(
        client,
        {
          ...reviewed.portfolio,
          scenarios: reviewed.portfolio.scenarios.filter(row => row.scenarioRevisionId !== 'scenario-3-r1'),
        },
        'target-analysis-1',
        created.journey.journeyId,
        'SCENARIO_REVIEW',
        'APP_SERVER_LOCAL_V1',
      )
      expect(placement?.groups).toMatchObject([{ suite: 'Checkout', sharedTarget: true }])
      expect(placement?.conflict).toBeNull()
      await decideQualityJourneyScenarios(
        {
          placementHash: placement!.hash,
          expectedReviewHash: reviewed.portfolio.reviewHash,
          approvedScenarioRevisionIds: ['scenario-1-r1', 'scenario-2-r1'],
          rejectedScenarioRevisionIds: ['scenario-3-r1'],
          feedback: 'The third scenario is deferred.',
          command: {
            schemaVersion: 'appraise.quality-journey/v1',
            commandId: 'managed-decide-scenarios',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            actor: 'USER',
            command: 'DECIDE_SCENARIOS',
            expectedStateHash: (
              await getQualityJourney(
                { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
                client,
              )
            ).journey.stateHash,
            idempotencyKey: 'managed-decide-scenarios',
            inputArtifactRefs: [portfolioRef],
            payload: {
              portfolioRevisionId,
              portfolioHash,
              approvedScenarioRevisionIds: ['scenario-1-r1', 'scenario-2-r1'],
              rejectedScenarioRevisionIds: ['scenario-3-r1'],
            },
          },
        },
        client,
        authority.human,
      )
      const operation = defaultOperationDefinitions.find(
        candidate => candidate.id === 'browser.navigation.assertion.assert.url.route.equals',
      )!
      const readyDefinition = builtInStepDefinitions.find(
        candidate =>
          candidate.execution.kind === 'operation' &&
          candidate.execution.handlerId === operation.handler.id &&
          candidate.execution.handlerVersion === operation.handler.version,
      )!
      const definitionHashes = computeStepDefinitionHashes(readyDefinition)
      await client.stepDefinition.upsert({
        where: { id_version: { id: readyDefinition.identity.id, version: readyDefinition.identity.version } },
        create: {
          id: readyDefinition.identity.id,
          version: readyDefinition.identity.version,
          status: 'ready',
          title: readyDefinition.intent.title,
          description: readyDefinition.intent.description,
          definitionJson: canonicalContractJson(readyDefinition),
          definitionHash: definitionHashes.definitionHash,
          humanProjectionHash: definitionHashes.humanProjectionHash,
          executionHash: definitionHashes.executionHash,
          provenanceJson: canonicalContractJson(readyDefinition.provenance),
          executionBinding: {
            create: {
              kind: 'operation',
              bindingJson: canonicalContractJson(readyDefinition.execution),
              bindingHash: definitionHashes.executionHash,
            },
          },
        },
        update: {},
      })
      const automatorClaim = await authority.claim('AUTOMATOR')
      const automationContext = await getQualityJourneyAutomationContext(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      // Scenario-3 was deliberately rejected; only exact approved decisions materialize.
      expect(automationContext.scenarioRevisionIds).toEqual(['scenario-1-r1', 'scenario-2-r1'])
      const approvedScenarios = await client.qualityJourneyScenarioRevision.findMany({
        where: { scenarioRevisionId: { in: automationContext.scenarioRevisionIds } },
        orderBy: { scenarioRevisionId: 'asc' },
      })
      const proposals = approvedScenarios.map(scenario => ({
        scenarioRevisionId: scenario.scenarioRevisionId,
        steps: [
          {
            sourceScenarioStepId: `${scenario.stableScenarioId}-step`,
            stepDefinition: {
              id: readyDefinition.identity.id,
              version: readyDefinition.identity.version,
              definitionHash: computeStepReferenceHash(readyDefinition),
            },
            operation: { id: operation.id, version: operation.version, handler: operation.handler },
            parameters: [{ name: 'route', type: 'string', value: '/checkout' }],
            testData: [],
            locatorRequirements: [],
          },
        ],
      }))
      const expectedOutputs = approvedScenarios.flatMap(scenario => {
        const materializationId = phaseSixId(
          'materialization',
          created.journey.journeyId,
          scenario.scenarioRevisionId,
          automationContext.inputHash,
        )
        const sharedTargetMaterializationId = phaseSixId(
          'materialization',
          created.journey.journeyId,
          approvedScenarios[0]!.scenarioRevisionId,
          automationContext.inputHash,
        )
        const suiteId = phaseSixId('suite', sharedTargetMaterializationId)
        const caseId = phaseSixId('case', sharedTargetMaterializationId)
        const proposal = proposals.find(candidate => candidate.scenarioRevisionId === scenario.scenarioRevisionId)!
        const source = JSON.parse(scenario.behavioralIntentJson).steps[0]
        const manifest = {
          schemaVersion: 'appraise.quality-journey/v1',
          kind: 'PREPARED_RUNTIME_CAPSULE',
          materializationId,
          sourceScenarioRevisionId: scenario.scenarioRevisionId,
          sourceScenarioContentHash: scenario.contentHash,
          suiteId,
          testCaseId: caseId,
          steps: [
            {
              stepId: source.stepId,
              definition: proposal.steps[0]!.stepDefinition,
              operation: proposal.steps[0]!.operation,
              parameters: proposal.steps[0]!.parameters,
              testData: [],
              locatorRequirements: [],
            },
          ],
          dataRequirements: [],
          locatorRequirements: [],
        }
        const capsuleId = phaseSixId('prepared', materializationId)
        const capsuleHash = hash({
          schemaVersion: 'appraise.quality-journey/v1',
          capsuleId,
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          cycleId: created.journey.activeCycleId,
          materializationId,
          inputHash: automationContext.inputHash,
          manifestHash: hash(manifest),
          status: 'PREPARED',
        })
        return [
          { kind: 'TEST_SUITE' as const, artifactId: suiteId, contentHash: hash({ id: suiteId }) },
          { kind: 'TEST_CASE' as const, artifactId: caseId, contentHash: hash({ id: caseId }) },
          { kind: 'RUNTIME_CAPSULE' as const, artifactId: capsuleId, contentHash: capsuleHash },
        ]
      })
      const materializeInput = {
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        workItemId: automatorClaim.workItem.id,
        attemptId: automatorClaim.attempt.id,
        leaseId: automatorClaim.attempt.leaseId,
        ownerToken: automatorClaim.ownerToken,
        idempotencyKey: 'phase-6-materialize',
        expectedInputHash: automationContext.inputHash,
        expectedScopeHash: automationContext.scopeHash,
        scenarios: proposals,
        result: {
          schemaVersion: 'appraise.quality-journey/v1' as const,
          assignmentId: automatorClaim.assignment.assignmentId,
          workItemId: automatorClaim.workItem.id,
          attemptId: automatorClaim.attempt.id,
          roleContractDigest: automatorClaim.assignment.roleDefinition.digest,
          inputHash: automatorClaim.assignment.inputHash,
          role: 'AUTOMATOR' as const,
          status: 'COMPLETED' as const,
          outputs: expectedOutputs,
          evidenceReceipts: [],
          assumptions: [],
          blockers: [],
          unresolvedQuestions: [],
          submittedAt: '2026-09-05T00:00:00.000Z',
        },
      }
      const environment = await client.environment.findUniqueOrThrow({ where: { id: 'environment-analysis-1' } })
      await client.environment.update({
        where: { id: environment.id },
        data: { baseUrl: 'https://changed-after-admission.example.test' },
      })
      await expect(
        materializeExternalQualityJourneyApprovedScenarios(
          externalSubmission(materializeInput, automatorClaim),
          authority.principal,
          client,
          authority.credentials,
        ),
      ).rejects.toMatchObject({
        code: 'CONFLICT',
        message: expect.stringContaining('Discovery registry authority is stale'),
      })
      expect(await client.qualityJourneyAutomationMaterialization.count()).toBe(0)
      await client.environment.update({ where: { id: environment.id }, data: { baseUrl: environment.baseUrl } })
      await authority.write(
        'AUTOMATION_MATERIALIZE',
        materializeInput,
        materializeExternalQualityJourneyApprovedScenarios,
      )
      expect(
        await client.qualityJourneyAutomationMaterialization.count({
          where: { journeyId: created.journey.journeyId, status: 'MATERIALIZED' },
        }),
      ).toBe(2)
      expect(await client.testCase.count({ where: { targetProjectId: 'target-analysis-1', title: 'Checkout' } })).toBe(1)
      const sharedCase = await client.testCase.findFirstOrThrow({
        where: { targetProjectId: 'target-analysis-1', title: 'Checkout' },
        include: { steps: true, TestSuite: true },
      })
      const saved = { ...sharedCase, testSuiteIds: sharedCase.TestSuite.map(suite => suite.id) }
      const approvals = await client.qualityJourneyAutomationMaterialization.findMany({
        where: { testCaseId: saved.id },
        include: { preparedCapsule: true, scenarioRevision: true },
      })
      expect(approvals).toHaveLength(2)
      for (const approval of approvals) {
        const capsuleId = approval.preparedCapsule!.id
        expect(await readSavedScenarioLineage('target-analysis-1', saved, capsuleId, client)).toMatchObject({
          revisionId: approval.scenarioRevisionId,
          approvedSteps: [approval.scenarioRevision.stableScenarioId + '-step'],
        })
        expect(await readSavedScenarioLineage('foreign', saved, capsuleId, client)).toBeNull()
      }
      expect(await readSavedScenarioLineage('target-analysis-1', saved, 'missing', client)).toBeNull()
      await authority.fenceAndReadAccepted([
        'ANALYSIS_SUBMIT',
        'TARGET_OBSERVATION_SUBMIT',
        'RESOURCE_RESOLUTION_SUBMIT',
        'SCENARIO_PORTFOLIO_SUBMIT',
        'AUTOMATION_MATERIALIZE',
      ])
    } finally {
      await client.$disconnect()
    }
  }, 60_000)

  it('rolls back a canonical artifact effect when fault injection prevents its external acceptance receipt', async () => {
    const client = await fixture()
    try {
      const created = await readyExternalAnalyzer(client, '-external-acceptance-fault')
      const claim = await claimExternalQualityJourneyAnalyzer(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          principal: externalPrincipal,
          assignmentSecret: 'f'.repeat(32),
          idempotencyKey: 'external-acceptance-fault-claim',
        },
        client,
      )
      await admitExternalQualityJourneyAnalyzer(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: claim.workItem.id,
          attemptId: claim.attempt.id,
          assignmentId: claim.assignment.assignmentId,
          assignmentGeneration: claim.assignmentGeneration,
          leaseId: claim.attempt.leaseId,
          assignmentSecret: claim.assignmentSecret,
          idempotencyKey: 'external-acceptance-fault-admit',
          principal: externalPrincipal,
        },
        client,
      )

      await expect(
        client.$transaction(async tx =>
          acceptExternalQualityJourneySubmissionInTransaction(
            {
              journeyId: created.journey.journeyId,
              targetProjectId: 'target-analysis-1',
              role: 'REQUIREMENT_ANALYZER',
              workItemId: claim.workItem.id,
              attemptId: claim.attempt.id,
              assignmentId: claim.assignment.assignmentId,
              assignmentGeneration: claim.assignmentGeneration,
              leaseId: claim.attempt.leaseId,
              assignmentSecret: claim.assignmentSecret,
              principal: externalPrincipal,
              operation: 'ANALYSIS_SUBMIT',
              idempotencyKey: 'external-acceptance-fault-submit',
              payload: { charter: 'fault-injected' },
            },
            tx,
            async () => {
              await tx.qualityJourneyArtifact.create({
                data: {
                  id: 'artifact-external-acceptance-fault',
                  identityKey: 'external-acceptance-fault',
                  journeyId: created.journey.journeyId,
                  targetProjectId: 'target-analysis-1',
                  cycleId: created.journey.activeCycleId,
                  kind: 'ANALYSIS_CHARTER_REVISION',
                  artifactId: 'analysis-external-acceptance-fault',
                  revisionId: 'analysis-external-acceptance-fault-r1',
                  contentHash: digest('f'),
                  artifactJson: JSON.stringify({ faultInjection: true }),
                },
              })
              throw new Error('C2.1 acceptance receipt fault injection')
            },
          ),
        ),
      ).rejects.toThrow('C2.1 acceptance receipt fault injection')

      await expect(
        client.qualityJourneyArtifact.findUnique({ where: { id: 'artifact-external-acceptance-fault' } }),
      ).resolves.toBeNull()
      await expect(
        client.qualityJourneyExternalSubmissionAcceptance.count({
          where: { attemptId: claim.attempt.id, idempotencyKey: 'external-acceptance-fault-submit' },
        }),
      ).resolves.toBe(0)
    } finally {
      await client.$disconnect()
    }
  })

  it('admits an opt-in external Analyzer without Factory receipts and replays only to its principal and secret', async () => {
    let client = await fixture()
    try {
      const created = await readyExternalAnalyzer(client)
      const claim = await claimExternalQualityJourneyAnalyzer(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          principal: externalPrincipal,
          assignmentSecret: 'a'.repeat(32),
          idempotencyKey: 'external-analyzer-admission-claim',
        },
        client,
      )
      expect(Buffer.byteLength(claim.assignmentSecret, 'utf8')).toBeGreaterThanOrEqual(32)
      expect(claim.attempt.spawnRequestId).toBeNull()
      expect(claim.attempt.spawnReceiptId).toBeNull()
      const assignedRequirement = claim.assignment.inputArtifacts.find(
        (artifact: { kind: string }) => artifact.kind === 'JOURNEY_REVISION',
      )!
      const requirementLibrary = await listQualityJourneyArtifactLibrary(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const requirementEntryId = `REQUIREMENT_REVISION:${assignedRequirement.artifactId}`
      expect(requirementLibrary.entries.map(entry => entry.entryId)).toContain(requirementEntryId)
      const exactRequirement = await getQualityJourneyLibraryArtifact(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          entryId: requirementEntryId,
        },
        client,
      )
      expect(exactRequirement.entry).toMatchObject({
        kind: 'REQUIREMENT_REVISION',
        artifactId: assignedRequirement.artifactId,
        sourceContentHash: assignedRequirement.contentHash,
        data: { objective: 'Checkout' },
      })
      expect(exactRequirement.entry.revisionId).not.toBe(assignedRequirement.revisionId)
      await expect(
        claimQualityJourneyWork(
          {
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            role: 'REQUIREMENT_ANALYZER',
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      const authorization = await client.qualityJourneyWorkAuthorization.findUniqueOrThrow({
        where: { id: claim.attempt.authorizationId! },
      })
      expect(authorization).toMatchObject({
        externalAdmissionProtocol: 'EXTERNAL_V1',
        externalPrincipalId: externalPrincipal.principalId,
        externalPrincipalAssurance: 'PROJECT_CREDENTIAL_ONLY',
      })
      const admission = {
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        workItemId: claim.workItem.id,
        attemptId: claim.attempt.id,
        assignmentId: claim.assignment.assignmentId,
        assignmentGeneration: claim.assignmentGeneration,
        leaseId: claim.attempt.leaseId,
        assignmentSecret: claim.assignmentSecret,
        idempotencyKey: 'external-admission-1',
        principal: externalPrincipal,
      }
      const admitted = await admitExternalQualityJourneyAnalyzer(admission, client)
      expect(admitted).toMatchObject({ replayed: false, receipt: { hostIsolation: 'NOT_ATTESTED' } })
      await expect(admitExternalQualityJourneyAnalyzer(admission, client)).resolves.toMatchObject({ replayed: true })
      await expect(
        admitExternalQualityJourneyAnalyzer({ ...admission, idempotencyKey: 'external-admission-changed' }, client),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      const submission = {
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        workItemId: claim.workItem.id,
        attemptId: claim.attempt.id,
        assignmentId: claim.assignment.assignmentId,
        assignmentGeneration: claim.assignmentGeneration,
        leaseId: claim.attempt.leaseId,
        assignmentSecret: claim.assignmentSecret,
        idempotencyKey: 'external-analysis-1',
        charter: charter(
          created.journey.journeyId,
          created.journey.activeCycleId,
          created.journey.activeRevisionIds.journey,
          'external-1',
        ),
      }
      const submitted = await submitExternalQualityJourneyAnalysisSuccessor(submission, externalPrincipal, client)
      expect(submitted.replayed).toBe(false)
      expect(await client.qualityJourneyExternalSubmissionAcceptance.count()).toBe(1)
      await expect(
        readExternalQualityJourneySubmissionOutcome(
          { ...submission, role: 'REQUIREMENT_ANALYZER', operation: 'ANALYSIS_SUBMIT', principal: externalPrincipal },
          client,
        ),
      ).resolves.toMatchObject({ replayed: true, outcome: { analysisRevision: { id: submitted.analysisRevision.id } } })
      await client.qualityJourneyWorkAuthorization.update({
        where: { id: claim.attempt.authorizationId! },
        data: {
          revokedAt: new Date(),
          revokedBy: 'USER',
          revocationReason: 'Verify replay does not grant a new effect.',
        },
      })
      await expect(
        submitExternalQualityJourneyAnalysisSuccessor(submission, externalPrincipal, client),
      ).resolves.toMatchObject({ replayed: true, analysisRevision: { id: submitted.analysisRevision.id } })
      await expect(
        submitExternalQualityJourneyAnalysisSuccessor(
          { ...submission, charter: { ...submission.charter, assumptions: ['Changed payload.'] } },
          externalPrincipal,
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await expect(
        submitExternalQualityJourneyAnalysisSuccessor(
          submission,
          { ...externalPrincipal, principalId: 'coordinator:other' },
          client,
        ),
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
      expect(await client.qualityJourneyAnalysisRevision.count()).toBe(1)

      const recorded = await getQualityJourneyAnalysis(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      expect(recorded.revisions[0]?.questions[0]?.required).toBe(true)
      const recordedJourney = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      expect(recordedJourney.journey.unresolvedQuestionIds).toEqual(['question-payment'])
      const firstRef = {
        kind: 'ANALYSIS_CHARTER_REVISION' as const,
        artifactId: submission.charter.charterId,
        revisionId: submission.charter.analysisRevisionId,
        contentHash: submitted.analysisRevision.contentHash,
      }
      await expect(
        publishQualityJourneyAnalysis(
          {
            schemaVersion: 'appraise.quality-journey/v1',
            commandId: 'external-analysis-publish-blocked',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            actor: 'RUNNER',
            command: 'PUBLISH_ANALYSIS',
            expectedStateHash: recordedJourney.journey.stateHash,
            idempotencyKey: 'external-analysis-publish-blocked',
            inputArtifactRefs: [firstRef],
            payload: {
              artifactRevisionId: submitted.analysisRevision.id,
              artifactHash: submitted.analysisRevision.contentHash,
            },
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })

      const answer = await answerQualityJourneyAnalysisQuestion(
        {
          idempotencyKey: 'external-analysis-human-answer',
          answer: {
            schemaVersion: 'appraise.quality-journey/v1',
            answerId: 'external-analysis-human-answer',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            analysisRevisionId: submitted.analysisRevision.id,
            questionId: 'question-payment',
            answer: 'Card payment.',
            actor: 'USER',
          },
        },
        client,
      )
      const answeredJourney = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      expect(answeredJourney.journey.unresolvedQuestionIds).toEqual([])
      await publishQualityJourneyAnalysis(
        {
          schemaVersion: 'appraise.quality-journey/v1',
          commandId: 'external-analysis-publish',
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          actor: 'RUNNER',
          command: 'PUBLISH_ANALYSIS',
          expectedStateHash: answeredJourney.journey.stateHash,
          idempotencyKey: 'external-analysis-publish',
          inputArtifactRefs: [firstRef],
          payload: {
            artifactRevisionId: submitted.analysisRevision.id,
            artifactHash: submitted.analysisRevision.contentHash,
          },
        },
        client,
      )
      const publishedJourney = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await requestQualityJourneyAnalysisRevision(
        {
          expectedReviewHash: publishedJourney.journey.analysisReviewHash,
          command: {
            schemaVersion: 'appraise.quality-journey/v1',
            commandId: 'external-analysis-revision-request',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            actor: 'USER',
            command: 'REQUEST_ANALYSIS_REVISION',
            expectedStateHash: publishedJourney.journey.stateHash,
            idempotencyKey: 'external-analysis-revision-request',
            inputArtifactRefs: [firstRef],
            payload: {
              reviewedRevisionId: submitted.analysisRevision.id,
              reviewedHash: submitted.analysisRevision.contentHash,
              feedback: 'Carry the recorded payment decision into a revised charter.',
            },
          },
        },
        client,
      )

      // The first external task may now be gone. Reconnect through a fresh
      // database client to model a later task/session reading only durable state;
      // no liveness of the old task is assumed.
      await client.$disconnect()
      client = reconnect(client)
      const rereadJourney = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const rereadAnalysis = await getQualityJourneyAnalysis(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      expect(rereadAnalysis.revisions[0]?.questions[0]?.answers[0]?.answerId).toBe(answer.answer.answerId)
      expect(rereadJourney.journey.stage).toBe('ANALYSIS')
      const successor = await claimExternalQualityJourneyAnalyzer(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          principal: externalPrincipal,
          assignmentSecret: 'c'.repeat(32),
          idempotencyKey: 'external-analyzer-successor-claim',
        },
        client,
      )
      expect(successor.assignment.assignmentId).not.toBe(claim.assignment.assignmentId)
      expect(successor.assignment.inputArtifacts.map((artifact: { kind: string }) => artifact.kind)).toEqual(
        expect.arrayContaining([
          'ANALYSIS_CHARTER_REVISION',
          'ANALYSIS_QUESTION',
          'ANALYSIS_ANSWER',
          'ANALYSIS_REVISION_FEEDBACK',
        ]),
      )
      await admitExternalQualityJourneyAnalyzer(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: successor.workItem.id,
          attemptId: successor.attempt.id,
          assignmentId: successor.assignment.assignmentId,
          assignmentGeneration: successor.assignmentGeneration,
          leaseId: successor.attempt.leaseId,
          assignmentSecret: successor.assignmentSecret,
          idempotencyKey: 'external-analyzer-successor-admission',
          principal: externalPrincipal,
        },
        client,
      )
      const successorCharter = {
        ...charter(
          created.journey.journeyId,
          created.journey.activeCycleId,
          created.journey.activeRevisionIds.journey,
          'external-2',
        ),
        questions: [],
        resolvedQuestionAnswerIds: [answer.answer.answerId],
      }
      await expect(
        submitExternalQualityJourneyAnalysisSuccessor(
          {
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            workItemId: successor.workItem.id,
            attemptId: successor.attempt.id,
            assignmentId: successor.assignment.assignmentId,
            assignmentGeneration: successor.assignmentGeneration,
            leaseId: successor.attempt.leaseId,
            assignmentSecret: successor.assignmentSecret,
            idempotencyKey: 'external-analysis-successor-submit',
            predecessorAnalysisRevisionId: submitted.analysisRevision.id,
            charter: successorCharter,
          },
          externalPrincipal,
          client,
        ),
      ).resolves.toMatchObject({ replayed: false })
      expect(await client.qualityJourneyAnalysisRevision.count()).toBe(2)
    } finally {
      await client.$disconnect()
    }
  })

  it('refuses stale external generations and new effects after lease expiry without creating Analysis data', async () => {
    const client = await fixture()
    try {
      const created = await readyExternalAnalyzer(client)
      const claim = await claimExternalQualityJourneyAnalyzer(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          principal: externalPrincipal,
          assignmentSecret: 'b'.repeat(32),
          idempotencyKey: 'external-analyzer-stale-claim',
        },
        client,
      )
      const admission = {
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        workItemId: claim.workItem.id,
        attemptId: claim.attempt.id,
        assignmentId: claim.assignment.assignmentId,
        assignmentGeneration: claim.assignmentGeneration,
        leaseId: claim.attempt.leaseId,
        assignmentSecret: claim.assignmentSecret,
        idempotencyKey: 'external-admission-stale',
        principal: externalPrincipal,
      }
      await admitExternalQualityJourneyAnalyzer(admission, client)
      const submission = {
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        workItemId: claim.workItem.id,
        attemptId: claim.attempt.id,
        assignmentId: claim.assignment.assignmentId,
        assignmentGeneration: claim.assignmentGeneration,
        leaseId: claim.attempt.leaseId,
        assignmentSecret: claim.assignmentSecret,
        idempotencyKey: 'external-analysis-stale',
        charter: charter(
          created.journey.journeyId,
          created.journey.activeCycleId,
          created.journey.activeRevisionIds.journey,
          'external-stale',
        ),
      }
      await expect(
        submitExternalQualityJourneyAnalysisSuccessor(
          { ...submission, assignmentGeneration: submission.assignmentGeneration + 1 },
          externalPrincipal,
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await expect(
        submitExternalQualityJourneyAnalysisSuccessor(
          {
            ...submission,
            charter: {
              ...submission.charter,
              obligations: [{ ...submission.charter.obligations[0], requirementId: 'REQ-MISSING' }],
            },
          },
          externalPrincipal,
          client,
        ),
      ).rejects.toThrow('Every obligation must reference a stable requirement ID.')
      expect(await client.qualityJourneyAnalysisRevision.count()).toBe(0)
      await client.qualityJourneyWorkItem.update({
        where: { id: claim.workItem.id },
        data: { inputHash: `sha256:${'f'.repeat(64)}` },
      })
      await expect(
        submitExternalQualityJourneyAnalysisSuccessor(submission, externalPrincipal, client),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await client.qualityJourneyWorkItem.update({
        where: { id: claim.workItem.id },
        data: { inputHash: claim.workItem.inputHash },
      })
      await client.qualityJourneyWorkAttempt.update({
        where: { id: claim.attempt.id },
        data: { leaseExpiresAt: new Date(Date.now() - 1_000) },
      })
      await expect(
        submitExternalQualityJourneyAnalysisSuccessor(submission, externalPrincipal, client),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(await client.qualityJourneyAnalysisRevision.count()).toBe(0)
      await resumeQualityJourney({ journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' }, client)
      const replacement = await claimExternalQualityJourneyAnalyzer(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          principal: externalPrincipal,
          assignmentSecret: 'c'.repeat(32),
          idempotencyKey: 'external-analyzer-replacement-claim',
        },
        client,
      )
      expect(replacement.attempt.attempt).toBe(2)
      await expect(
        submitExternalQualityJourneyAnalysisSuccessor(submission, externalPrincipal, client),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(await client.qualityJourneyAnalysisRevision.count()).toBe(0)
    } finally {
      await client.$disconnect()
    }
  })

  it('rejects external wrong-secret, scope, cancellation, and revocation effects without receipts or Analysis writes', async () => {
    const client = await fixture()
    try {
      const cancelledJourney = await readyExternalAnalyzer(client, '-cancelled')
      const cancelled = await claimExternalQualityJourneyAnalyzer(
        {
          journeyId: cancelledJourney.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          principal: externalPrincipal,
          assignmentSecret: 'd'.repeat(32),
          idempotencyKey: 'external-analyzer-cancelled-claim',
        },
        client,
      )
      const cancelledAdmission = {
        journeyId: cancelledJourney.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        workItemId: cancelled.workItem.id,
        attemptId: cancelled.attempt.id,
        assignmentId: cancelled.assignment.assignmentId,
        assignmentGeneration: cancelled.assignmentGeneration,
        leaseId: cancelled.attempt.leaseId,
        assignmentSecret: cancelled.assignmentSecret,
        idempotencyKey: 'cancelled-admission',
        principal: externalPrincipal,
      }
      await expect(
        admitExternalQualityJourneyAnalyzer(
          { ...cancelledAdmission, assignmentSecret: 'z'.repeat(cancelled.assignmentSecret.length) },
          client,
        ),
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
      await expect(
        admitExternalQualityJourneyAnalyzer({ ...cancelledAdmission, targetProjectId: 'wrong-target' }, client),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' })
      await expect(
        admitExternalQualityJourneyAnalyzer({ ...cancelledAdmission, journeyId: 'wrong-journey' }, client),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' })
      expect(
        await client.qualityJourneyWorkAttempt.findUniqueOrThrow({ where: { id: cancelled.attempt.id } }),
      ).toMatchObject({ status: 'WORKER_REQUESTED', externalAdmissionHash: null })
      await cancelQualityJourneyWork(
        {
          journeyId: cancelledJourney.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: cancelled.workItem.id,
          actor: 'USER',
          reason: 'Negative external cancellation probe.',
        },
        client,
      )
      await expect(admitExternalQualityJourneyAnalyzer(cancelledAdmission, client)).rejects.toMatchObject({
        code: 'CONFLICT',
      })

      const revokedJourney = await readyExternalAnalyzer(client, '-revoked')
      const revoked = await claimExternalQualityJourneyAnalyzer(
        {
          journeyId: revokedJourney.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          principal: externalPrincipal,
          assignmentSecret: 'e'.repeat(32),
          idempotencyKey: 'external-analyzer-revoked-claim',
        },
        client,
      )
      const revokedAdmission = {
        journeyId: revokedJourney.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        workItemId: revoked.workItem.id,
        attemptId: revoked.attempt.id,
        assignmentId: revoked.assignment.assignmentId,
        assignmentGeneration: revoked.assignmentGeneration,
        leaseId: revoked.attempt.leaseId,
        assignmentSecret: revoked.assignmentSecret,
        idempotencyKey: 'revoked-admission',
        principal: externalPrincipal,
      }
      await revokeQualityJourneyWorkAuthorization(
        {
          journeyId: revokedJourney.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: revoked.workItem.id,
          actor: 'COORDINATOR',
          reason: 'Negative external revocation probe.',
        },
        client,
      )
      await expect(admitExternalQualityJourneyAnalyzer(revokedAdmission, client)).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
      })
      expect(await client.qualityJourneyAnalysisRevision.count()).toBe(0)
    } finally {
      await client.$disconnect()
    }
  })

  it('keeps charter/question/answer lineage immutable and blocks approval until required Q&A resolves', async () => {
    const client = await fixture()
    try {
      const { created, claim } = await readyAnalyzer(client)
      const validCharter = charter(
        created.journey.journeyId,
        created.journey.activeCycleId,
        created.journey.activeRevisionIds.journey,
      )
      const submission = {
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        workItemId: claim.workItem.id,
        attemptId: claim.attempt.id,
        leaseId: claim.attempt.leaseId,
        ownerToken: claim.ownerToken,
        idempotencyKey: 'analysis-submit-1',
        charter: validCharter,
      }
      await expect(
        submitQualityJourneyAnalysisSuccessor(
          {
            ...submission,
            idempotencyKey: 'analysis-submit-invalid',
            charter: {
              ...validCharter,
              obligations: [{ ...validCharter.obligations[0], requirementId: 'REQ-MISSING' }],
            },
          },
          client,
        ),
      ).rejects.toThrow('Every obligation must reference a stable requirement ID.')
      expect(await client.qualityJourneyAnalysisRevision.count()).toBe(0)

      const submitted = await submitQualityJourneyAnalysisSuccessor(submission, client)
      expect(submitted.replayed).toBe(false)
      await expect(submitQualityJourneyAnalysisSuccessor(submission, client)).resolves.toMatchObject({
        replayed: true,
        analysisRevision: { id: submitted.analysisRevision.id },
      })
      await expect(
        submitQualityJourneyAnalysisSuccessor(
          {
            ...submission,
            charter: { ...validCharter, assumptions: ['Changed after the original acknowledgement.'] },
          },
          client,
        ),
      ).rejects.toMatchObject({
        code: 'CONFLICT',
        message: 'Analysis submission idempotency key was reused with different input.',
      })
      expect(await client.qualityJourneyAnalysisRevision.count()).toBe(1)
      const afterSubmit = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      expect(afterSubmit.journey.unresolvedQuestionIds).toEqual(['question-payment'])
      expect(afterSubmit.journey.activeRevisionIds).not.toHaveProperty('analysisReview')
      expect(afterSubmit.journey.analysisReviewHash).toMatch(/^sha256:[a-f0-9]{64}$/)
      const contentHash = submitted.analysisRevision.contentHash
      const charterRef = {
        kind: 'ANALYSIS_CHARTER_REVISION',
        artifactId: 'analysis-charter-1',
        revisionId: 'analysis-revision-1',
        contentHash,
      }
      const publish = {
        schemaVersion: 'appraise.quality-journey/v1',
        commandId: 'publish-analysis-1',
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        actor: 'RUNNER',
        command: 'PUBLISH_ANALYSIS',
        expectedStateHash: afterSubmit.journey.stateHash,
        idempotencyKey: 'publish-analysis-1',
        inputArtifactRefs: [charterRef],
        payload: { artifactRevisionId: 'analysis-revision-1', artifactHash: contentHash },
      }
      await expect(publishQualityJourneyAnalysis(publish, client)).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(await client.qualityJourneyAnalysisPublication.count()).toBe(0)
      await answerQualityJourneyAnalysisQuestion(
        {
          idempotencyKey: 'answer-payment-1',
          answer: {
            schemaVersion: 'appraise.quality-journey/v1',
            answerId: 'answer-payment-1',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            analysisRevisionId: 'analysis-revision-1',
            questionId: 'question-payment',
            answer: 'Card payment.',
            actor: 'USER',
          },
        },
        client,
      )
      const answeredAnalysis = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      expect(answeredAnalysis.journey.unresolvedQuestionIds).toEqual([])
      await publishQualityJourneyAnalysis({ ...publish, expectedStateHash: answeredAnalysis.journey.stateHash }, client)
      await expect(
        publishQualityJourneyAnalysis({ ...publish, expectedStateHash: answeredAnalysis.journey.stateHash }, client),
      ).resolves.toMatchObject({ outcome: 'COMMITTED', replayed: true })
      await expect(
        publishQualityJourneyAnalysis(
          {
            ...publish,
            commandId: 'publish-analysis-1-changed',
            expectedStateHash: answeredAnalysis.journey.stateHash,
          },
          client,
        ),
      ).resolves.toMatchObject({ outcome: 'CONFLICT', code: 'IDEMPOTENCY_KEY_REUSED' })
      expect(await client.qualityJourneyAnalysisPublication.count()).toBe(1)
      const review = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const decide = {
        schemaVersion: 'appraise.quality-journey/v1',
        commandId: 'decide-analysis-1',
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        actor: 'USER',
        command: 'DECIDE_ANALYSIS',
        expectedStateHash: review.journey.stateHash,
        idempotencyKey: 'decide-analysis-1',
        inputArtifactRefs: [charterRef],
        payload: { revisionId: 'analysis-revision-1', contentHash, decision: 'APPROVED' },
      }
      // Discovery freezes source-owned built-ins even when no project ownership
      // rows have been materialized. The later Automator assignment may select
      // only definitions that pass the exact source identity, hash, and provenance check.
      const { discoveryDefinition } = await seedDiscoveryBuiltIns(client)
      expect(await client.projectResourceOwnership.count({ where: { entityType: 'step-definition' } })).toBe(0)
      const [correctedDefinition, mixedCorrectionDefinition] = await seedRemediationAssertionDefinitions(
        client,
        discoveryDefinition,
      )
      await expect(decideQualityJourneyAnalysis(decide, client)).resolves.toMatchObject({
        outcome: 'COMMITTED',
        successorStage: 'DISCOVERY',
      })
      await expect(decideQualityJourneyAnalysis(decide, client)).resolves.toMatchObject({
        outcome: 'COMMITTED',
        replayed: true,
      })
      await expect(
        decideQualityJourneyAnalysis({ ...decide, commandId: 'decide-analysis-1-changed' }, client),
      ).resolves.toMatchObject({ outcome: 'CONFLICT', code: 'IDEMPOTENCY_KEY_REUSED' })
      expect(await client.qualityJourneyAnalysisDecision.count()).toBe(1)
      const discovery = await getQualityJourneyDiscovery(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      expect(discovery.revisions).toHaveLength(1)
      const discoveryRevision = discovery.revisions[0]
      expect(discoveryRevision.status).toBe('COLLECTING')
      const frozenSteps = (
        JSON.parse(discoveryRevision.resourceScopeJson) as {
          resources: Array<{ id: string; kind: string; contentHash: string; sourceTargetProjectId: string | null }>
        }
      ).resources.filter(resource => resource.kind === 'STEP_DEFINITION')
      expect(frozenSteps).toEqual(
        [discoveryDefinition, correctedDefinition, mixedCorrectionDefinition]
          .map(definition => ({
            id: `step:${definition.identity.id}:${definition.identity.version}`,
            kind: 'STEP_DEFINITION',
            contentHash: computeStepDefinitionHashes(definition).definitionHash,
            sourceTargetProjectId: definition === discoveryDefinition ? null : 'target-analysis-1',
          }))
          .sort((left, right) => left.id.localeCompare(right.id)),
      )
      expect([discoveryRevision.scoutWorkItem.role, discoveryRevision.resourceWorkItem.role]).toEqual([
        'SCOUT',
        'RESOURCE_EXPLORER',
      ])
      const scoutClaim = await claimQualityJourneyWork(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1', role: 'SCOUT' },
        client,
      )
      const resourceClaim = await claimQualityJourneyWork(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          role: 'RESOURCE_EXPLORER',
        },
        client,
      )
      expect(scoutClaim.assignment.allowedResourceIds).toContain('environment-analysis-1')
      expect(scoutClaim.assignment.allowedTargetRoutes).toContain('/checkout')
      expect(scoutClaim.assignment.targetEnvironmentBindings).toEqual([
        expect.objectContaining({ environmentId: 'environment-analysis-1', origin: 'https://example.test' }),
      ])
      expect(scoutClaim.assignment.scope.networkOrigins).toEqual(['https://example.test'])
      const collectingState = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await expect(
        submitDurableQualityJourneyCommand(
          {
            schemaVersion: 'appraise.quality-journey/v1',
            commandId: 'premature-scenario-design',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            actor: 'RUNNER',
            command: 'START_SCENARIO_DESIGN',
            expectedStateHash: collectingState.journey.stateHash,
            idempotencyKey: 'premature-scenario-design',
            inputArtifactRefs: [],
            payload: {},
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
      registerStartedAnalyzerAdapter(scoutClaim.attempt.id, 'discovery-scout-adapter', 'FAST')
      registerStartedAnalyzerAdapter(resourceClaim.attempt.id, 'discovery-resource-adapter', 'FAST')
      await dispatchQualityJourneyWork(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: scoutClaim.workItem.id,
          leaseId: scoutClaim.attempt.leaseId,
          ownerToken: scoutClaim.ownerToken,
        },
        client,
      )
      expect(
        await client.qualityJourneyWorkAttempt.findUniqueOrThrow({ where: { id: scoutClaim.attempt.id } }),
      ).toMatchObject({
        status: 'IN_PROGRESS',
        authorizationId: scoutClaim.attempt.authorizationId,
        leaseId: scoutClaim.attempt.leaseId,
      })
      await dispatchQualityJourneyWork(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: resourceClaim.workItem.id,
          leaseId: resourceClaim.attempt.leaseId,
          ownerToken: resourceClaim.ownerToken,
        },
        client,
      )
      const inputArtifacts = JSON.parse(discoveryRevision.scoutWorkItem.inputArtifactRefsJson)
      const observationReceipt = await seedDiscoveryBrowserReceipt(client, {
        artifactId: 'evidence-1',
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        cycleId: created.journey.activeCycleId,
        discoveryRevisionId: discoveryRevision.id,
        workItemId: scoutClaim.workItem.id,
        snapshotId: 'snapshot-1',
      })
      const bundleBase = {
        schemaVersion: 'appraise.quality-journey/v1' as const,
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        cycleId: created.journey.activeCycleId,
        analysisRevision: {
          artifactId: discoveryRevision.analysisRevisionArtifactId,
          revisionId: 'analysis-revision-1',
          contentHash: discoveryRevision.analysisRevisionContentHash,
        },
        analysisApproval: {
          artifactId: discoveryRevision.analysisApprovalArtifactId,
          contentHash: discoveryRevision.analysisApprovalContentHash,
        },
        approvedRequirementSetHash: discoveryRevision.approvedRequirementSetHash,
        inputArtifacts,
        evidenceReceipts: [observationReceipt],
      }
      const scoutScope = JSON.parse(discoveryRevision.scoutWorkItem.authorizationScopeJson)
      const scoutBundle = {
        ...bundleBase,
        bundleId: 'observation-bundle-1',
        workItemId: scoutClaim.workItem.id,
        attemptId: scoutClaim.attempt.id,
        authorizationId: scoutClaim.attempt.authorizationId!,
        inputHash: discoveryRevision.scoutInputHash,
        assignmentScopeHash: hash(scoutScope),
        observedAt: '2026-09-04T00:00:00.000Z',
        targetSnapshot: {
          snapshotId: 'snapshot-1',
          capturedAt: '2026-09-04T00:00:00.000Z',
          contentHash: digest('c'),
        },
        observations: [
          {
            observationId: 'observation-1',
            snapshotId: 'snapshot-1',
            routeId: '/checkout',
            environmentId: 'environment-analysis-1',
            fact: 'Checkout is visible.',
            evidenceReceiptIds: ['evidence-1'],
            confidence: 'HIGH' as const,
            confidenceRationale: 'The snapshot directly shows the checkout.',
            stability: 'STABLE' as const,
            stabilityRationale: 'The route is part of the registered target.',
            revalidationPolicy: { triggers: ['environment_registry_changed'] },
          },
        ],
      }
      await expect(
        submitQualityJourneyTargetObservation(
          {
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            discoveryRevisionId: discoveryRevision.id,
            workItemId: scoutClaim.workItem.id,
            attemptId: scoutClaim.attempt.id,
            leaseId: scoutClaim.attempt.leaseId,
            ownerToken: scoutClaim.ownerToken,
            idempotencyKey: 'submit-observation-1',
            expectedInputHash: discoveryRevision.scoutInputHash,
            expectedScopeHash: hash(scoutScope),
            bundle: scoutBundle,
          },
          client,
        ),
      ).resolves.toMatchObject({ replayed: false, discoveryRevision: { status: 'COLLECTING' } })
      await expect(
        submitQualityJourneyTargetObservation(
          {
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            discoveryRevisionId: discoveryRevision.id,
            workItemId: scoutClaim.workItem.id,
            attemptId: scoutClaim.attempt.id,
            leaseId: scoutClaim.attempt.leaseId,
            ownerToken: scoutClaim.ownerToken,
            idempotencyKey: 'submit-observation-1',
            expectedInputHash: discoveryRevision.scoutInputHash,
            expectedScopeHash: hash(scoutScope),
            bundle: scoutBundle,
          },
          client,
        ),
      ).resolves.toMatchObject({ replayed: true })
      await expect(
        submitQualityJourneyTargetObservation(
          {
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            discoveryRevisionId: discoveryRevision.id,
            workItemId: scoutClaim.workItem.id,
            attemptId: scoutClaim.attempt.id,
            leaseId: scoutClaim.attempt.leaseId,
            ownerToken: 'not-the-lease-owner',
            idempotencyKey: 'submit-observation-1',
            expectedInputHash: discoveryRevision.scoutInputHash,
            expectedScopeHash: hash(scoutScope),
            bundle: scoutBundle,
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
      const resourceScope = JSON.parse(discoveryRevision.resourceWorkItem.authorizationScopeJson)
      const frozenResources = (
        JSON.parse(discoveryRevision.resourceScopeJson) as {
          resources: Array<{ id: string; kind: string; contentHash: string }>
        }
      ).resources
      const frozenResource = frozenResources.find(resource => resource.kind !== 'MODULE')!
      const frozenModule = frozenResources.find(resource => resource.kind === 'MODULE')!
      const compatibleOperation = defaultOperationDefinitions.find(
        candidate => candidate.id === 'browser.navigation.assertion.assert.url.route.equals',
      )!
      const compatibleOperationId = `operation:${compatibleOperation.id}:${compatibleOperation.version}`
      const resourceBundle = {
        ...bundleBase,
        bundleId: 'resource-bundle-1',
        workItemId: resourceClaim.workItem.id,
        attemptId: resourceClaim.attempt.id,
        authorizationId: resourceClaim.attempt.authorizationId!,
        inputHash: discoveryRevision.resourceInputHash,
        assignmentScopeHash: hash(resourceScope),
        resolvedAt: '2026-09-04T00:00:00.000Z',
        destinationModuleId: frozenModule.id.slice('module:'.length),
        approvedRequirementIds: ['REQ-CHECKOUT-1'],
        reusable: frozenResources
          .filter(resource => resource.kind !== 'OPERATION' || resource.id === compatibleOperationId)
          .map((resource, index) => ({
            resourceId: resource.id,
            resourceKind: resource.kind,
            requirementId: 'REQ-CHECKOUT-1',
            rank: index + 1,
            explanation: 'The frozen resource is compatible.',
            evidenceReceiptIds: ['evidence-1'],
            reasonCode: 'COMPATIBLE' as const,
          })),
        incompatible: frozenResources
          .filter(resource => resource.kind === 'OPERATION' && resource.id !== compatibleOperationId)
          .map((resource, index) => ({
            resourceId: resource.id,
            resourceKind: resource.kind,
            requirementId: 'REQ-CHECKOUT-1',
            rank:
              frozenResources.filter(item => item.kind !== 'OPERATION' || item.id === compatibleOperationId).length +
              index +
              1,
            explanation: 'This operation is not approved for the selected scenario authority.',
            evidenceReceiptIds: ['evidence-1'],
            reasonCode: 'INCOMPATIBLE' as const,
          })),
        stale: [],
        crossTarget: [],
        missing: [],
      }
      await expect(
        submitQualityJourneyResourceResolution(
          {
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            discoveryRevisionId: discoveryRevision.id,
            workItemId: resourceClaim.workItem.id,
            attemptId: resourceClaim.attempt.id,
            leaseId: resourceClaim.attempt.leaseId,
            ownerToken: resourceClaim.ownerToken,
            idempotencyKey: 'submit-resource-wrong-kind',
            expectedInputHash: discoveryRevision.resourceInputHash,
            expectedScopeHash: hash(resourceScope),
            bundle: {
              ...resourceBundle,
              reusable: resourceBundle.reusable.map((resource, index) =>
                index === 0 ? { ...resource, resourceKind: 'TEMPLATE' } : resource,
              ),
            },
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await expect(
        submitQualityJourneyResourceResolution(
          {
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            discoveryRevisionId: discoveryRevision.id,
            workItemId: resourceClaim.workItem.id,
            attemptId: resourceClaim.attempt.id,
            leaseId: resourceClaim.attempt.leaseId,
            ownerToken: resourceClaim.ownerToken,
            idempotencyKey: 'submit-resource-1',
            expectedInputHash: discoveryRevision.resourceInputHash,
            expectedScopeHash: hash(resourceScope),
            bundle: resourceBundle,
          },
          client,
        ),
      ).resolves.toMatchObject({ replayed: false, discoveryRevision: { status: 'COMPLETED' } })
      expect(
        await client.qualityJourneyEvent.count({
          where: { journeyId: created.journey.journeyId, eventType: 'DISCOVERY_COMPLETED' },
        }),
      ).toBe(1)
      const scenarioStartState = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await expect(
        startQualityJourneyScenarioDesign(
          {
            schemaVersion: 'appraise.quality-journey/v1',
            commandId: 'start-scenarios-1',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            actor: 'RUNNER',
            expectedStateHash: scenarioStartState.journey.stateHash,
            idempotencyKey: 'start-scenarios-1',
            inputArtifactRefs: [],
            command: 'START_SCENARIO_DESIGN',
            payload: {},
          },
          client,
        ),
      ).resolves.toMatchObject({ outcome: 'COMMITTED', successorStage: 'SCENARIO_DESIGN' })
      const designerClaim = await claimQualityJourneyWork(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1', role: 'TEST_SCENARIO_DESIGNER' },
        client,
      )
      registerStartedAnalyzerAdapter(designerClaim.attempt.id, 'scenario-designer-adapter')
      await dispatchQualityJourneyWork(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: designerClaim.workItem.id,
          leaseId: designerClaim.attempt.leaseId,
          ownerToken: designerClaim.ownerToken,
        },
        client,
      )
      const scenarioPortfolio = {
        schemaVersion: 'appraise.quality-journey/v1' as const,
        portfolioId: 'portfolio-1',
        portfolioRevisionId: 'portfolio-r1',
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        cycleId: created.journey.activeCycleId,
        discoveryRevisionId: discoveryRevision.id,
        discoveryCompletionHash: (
          await client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({ where: { id: discoveryRevision.id } })
        ).completionHash!,
        coverageRationale: 'The set covers checkout confirmation while retaining an explicitly deferred branch.',
        graph: {
          edges: [
            {
              sourceScenarioRevisionId: 'scenario-1-r1',
              targetScenarioRevisionId: 'scenario-2-r1',
              relation: 'BRANCHES_TO' as const,
              rationale: 'A shopper can continue through the alternate checkout branch.',
            },
          ],
          sharedSetup: [
            {
              setupId: 'checkout-session',
              label: 'Authenticated checkout session',
              scenarioRevisionIds: ['scenario-1-r1', 'scenario-2-r1'],
            },
          ],
        },
        scenarios: ['scenario-1', 'scenario-2', 'scenario-3'].map((stableScenarioId, index) => ({
          stableScenarioId,
          scenarioRevisionId: `${stableScenarioId}-r1`,
          behavioralIntent: {
            // The two approved revisions deliberately have equivalent target
            // intent so the second materialization must reuse the first
            // durable semantic binding, not rediscover an arbitrary case.
            title: index < 2 ? 'Checkout' : 'Checkout 3',
            narrative: 'A shopper completes checkout.',
            requirementIds: ['REQ-CHECKOUT-1'],
            coverageChecks: [
              {
                criterionIndex: 0,
                actionStepIndex: 0,
                assertionStepIndex: 0,
                wouldFailIf: 'Checkout opened the wrong route.',
              },
            ],
            expectedSignals: ['Checkout route'],
            steps: [{ stepId: `${stableScenarioId}-step`, action: 'Assert URL route equals', expected: '/checkout' }],
          },
          enrichment: {
            observationIds: ['observation-1'],
            resourceAssumptionIds: [frozenResource.id],
            feasibilityNotes: [],
          },
          layout: { x: index * 100, y: 0, sequence: index },
        })),
      }
      const portfolioHash = hashScenarioPortfolio(scenarioPortfolio)
      const scenarioOutputs = [
        {
          kind: 'SCENARIO_PORTFOLIO_REVISION' as const,
          artifactId: 'portfolio-1',
          revisionId: 'portfolio-r1',
          contentHash: portfolioHash,
        },
        ...scenarioPortfolio.scenarios.map(scenario => ({
          kind: 'SCENARIO_REVISION' as const,
          artifactId: scenario.stableScenarioId,
          revisionId: scenario.scenarioRevisionId,
          contentHash: hash(scenario),
        })),
      ]
      const result = {
        schemaVersion: 'appraise.quality-journey/v1' as const,
        assignmentId: designerClaim.assignment.assignmentId,
        workItemId: designerClaim.workItem.id,
        attemptId: designerClaim.attempt.id,
        roleContractDigest: designerClaim.assignment.roleDefinition.digest,
        inputHash: designerClaim.assignment.inputHash,
        role: 'TEST_SCENARIO_DESIGNER' as const,
        status: 'COMPLETED' as const,
        outputs: scenarioOutputs,
        evidenceReceipts: [],
        assumptions: [],
        blockers: [],
        unresolvedQuestions: [],
        submittedAt: '2026-09-04T00:00:00.000Z',
      }
      const scenarioSubmission = {
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        workItemId: designerClaim.workItem.id,
        attemptId: designerClaim.attempt.id,
        leaseId: designerClaim.attempt.leaseId,
        ownerToken: designerClaim.ownerToken,
        idempotencyKey: 'scenario-submit-1',
        expectedInputHash: designerClaim.assignment.inputHash,
        expectedScopeHash: hash(JSON.parse(designerClaim.workItem.authorizationScopeJson)),
        portfolio: scenarioPortfolio,
        result,
      }
      await expect(submitQualityJourneyScenarioPortfolio(scenarioSubmission, client)).resolves.toMatchObject({
        replayed: false,
      })
      await expect(submitQualityJourneyScenarioPortfolio(scenarioSubmission, client)).resolves.toMatchObject({
        replayed: true,
      })
      await expect(
        submitQualityJourneyScenarioPortfolio(
          { ...scenarioSubmission, ownerToken: 'wrong-designer-owner-token' },
          client,
        ),
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
      await expect(
        submitQualityJourneyScenarioPortfolio({ ...scenarioSubmission, expectedInputHash: digest('a') }, client),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      const submittedScenarioState = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const portfolioRef = {
        kind: 'SCENARIO_PORTFOLIO_REVISION' as const,
        artifactId: 'portfolio-1',
        revisionId: 'portfolio-r1',
        contentHash: portfolioHash,
      }
      await publishQualityJourneyScenarioPortfolio(
        {
          schemaVersion: 'appraise.quality-journey/v1',
          commandId: 'publish-scenarios-1',
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          actor: 'RUNNER',
          command: 'PUBLISH_SCENARIO_PORTFOLIO',
          expectedStateHash: submittedScenarioState.journey.stateHash,
          idempotencyKey: 'publish-scenarios-1',
          inputArtifactRefs: [portfolioRef],
          payload: { artifactRevisionId: 'portfolio-r1', artifactHash: portfolioHash },
        },
        client,
      )
      await expect(submitQualityJourneyScenarioPortfolio(scenarioSubmission, client)).resolves.toMatchObject({
        replayed: true,
      })
      await client.qualityJourneyWorkAuthorization.update({
        where: { id: designerClaim.attempt.authorizationId! },
        data: { revokedAt: new Date(), revokedBy: 'RUNNER', revocationReason: 'Replay authorization withdrawn.' },
      })
      await expect(submitQualityJourneyScenarioPortfolio(scenarioSubmission, client)).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
      })
      await client.qualityJourneyWorkAuthorization.update({
        where: { id: designerClaim.attempt.authorizationId! },
        data: { revokedAt: null, revokedBy: null, revocationReason: null },
      })
      await client.qualityJourneyWorkAttempt.update({
        where: { id: designerClaim.attempt.id },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancelledBy: 'RUNNER',
          cancellationReason: 'Replay cancelled.',
        },
      })
      await expect(submitQualityJourneyScenarioPortfolio(scenarioSubmission, client)).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
      })
      const reviewed = await getQualityJourneyScenarioPortfolio(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const commentInput = {
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        portfolioRevisionId: 'portfolio-r1',
        scenarioRevisionId: 'scenario-2-r1',
        comment: 'Resolve this before approval.',
        blocking: true,
        actor: 'USER',
        idempotencyKey: 'scenario-comment-1',
        expectedReviewHash: reviewed.portfolio.reviewHash,
      }
      const comment = await commentQualityJourneyScenarioPortfolio(commentInput, client)
      if (!comment.comment) throw new Error('Scenario comment creation did not return its durable record.')
      const commentId = comment.comment.id
      await expect(commentQualityJourneyScenarioPortfolio(commentInput, client)).resolves.toMatchObject({
        replayed: true,
      })
      await expect(
        commentQualityJourneyScenarioPortfolio({ ...commentInput, comment: 'Conflicting reuse.' }, client),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await expect(
        client.$executeRawUnsafe(
          `UPDATE "QualityJourneyScenarioReviewComment" SET "disposedAt" = '2000-01-01T00:00:00.000Z' WHERE "id" = '${commentId}'`,
        ),
      ).rejects.toThrow('Scenario comment disposition is one-time and immutable')
      const dispositionInput = {
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        portfolioRevisionId: 'portfolio-r1',
        commentId,
        actor: 'USER',
        idempotencyKey: 'dispose-scenario-comment-1',
        expectedReviewHash: comment.reviewHash,
      }
      const disposedComment = await disposeQualityJourneyScenarioComment(dispositionInput, client)
      await expect(disposeQualityJourneyScenarioComment(dispositionInput, client)).resolves.toMatchObject({
        replayed: true,
      })
      await expect(
        disposeQualityJourneyScenarioComment({ ...dispositionInput, actor: 'OTHER' }, client),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await commentQualityJourneyScenarioPortfolio(
        {
          ...commentInput,
          comment: 'A later review mutation must not rewrite the original receipt.',
          blocking: false,
          idempotencyKey: 'scenario-comment-2',
          expectedReviewHash: (
            await getQualityJourneyScenarioPortfolio(
              {
                journeyId: created.journey.journeyId,
                targetProjectId: 'target-analysis-1',
              },
              client,
            )
          ).portfolio.reviewHash,
        },
        client,
      )
      await expect(commentQualityJourneyScenarioPortfolio(commentInput, client)).resolves.toMatchObject({
        replayed: true,
        comment: { disposition: 'OPEN' },
        reviewHash: comment.reviewHash,
      })
      await expect(disposeQualityJourneyScenarioComment(dispositionInput, client)).resolves.toMatchObject({
        replayed: true,
        reviewHash: disposedComment.reviewHash,
      })
      const postComment = await getQualityJourneyScenarioPortfolio(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await expect(
        client.$executeRawUnsafe(
          `INSERT INTO "QualityJourneyScenarioReviewComment" ("id", "portfolioRevisionId", "scenarioRevisionId", "comment", "actor", "idempotencyKey", "requestHash") VALUES ('cross-portfolio-comment', '${postComment.portfolio.id}', 'foreign-scenario-revision', 'Invalid cross-portfolio comment.', 'USER', 'cross-portfolio-comment', '${digest('c')}')`,
        ),
      ).rejects.toThrow('Scenario comment must reference a scenario in its portfolio')
      await expect(
        client.$executeRawUnsafe(
          `UPDATE "QualityJourneyScenarioRevision" SET "stableScenarioId" = 'tampered-scenario' WHERE "scenarioRevisionId" = 'scenario-1-r1'`,
        ),
      ).rejects.toThrow('Scenario revisions are immutable')
      await expect(
        client.$executeRawUnsafe(
          `UPDATE "QualityJourneyScenarioPortfolioRevision" SET "graphJson" = '{"edges":[]}' WHERE "id" = '${postComment.portfolio.id}'`,
        ),
      ).rejects.toThrow('Scenario portfolio authority and graph are immutable')
      await expect(
        client.$executeRawUnsafe(
          `UPDATE "QualityJourneyScenarioPortfolioRevision" SET "createdAt" = '2000-01-01T00:00:00.000Z' WHERE "id" = '${postComment.portfolio.id}'`,
        ),
      ).rejects.toThrow('Scenario portfolio authority and graph are immutable')
      await expect(
        client.$executeRawUnsafe(
          `UPDATE "QualityJourneyScenarioPortfolioRevision" SET "reviewedAt" = '2000-01-01T00:00:00.000Z' WHERE "id" = '${postComment.portfolio.id}'`,
        ),
      ).rejects.toThrow('Scenario portfolio review transition is invalid or immutable')
      await expect(
        client.$executeRawUnsafe(
          `UPDATE "QualityJourneyScenarioPortfolioRevision" SET "supersededAt" = '2000-01-01T00:00:00.000Z' WHERE "id" = '${postComment.portfolio.id}'`,
        ),
      ).rejects.toThrow('Scenario portfolio review transition is invalid or immutable')
      await expect(
        client.$executeRawUnsafe(
          `UPDATE "QualityJourneyScenarioReviewComment" SET "comment" = 'tampered' WHERE "id" = '${commentId}'`,
        ),
      ).rejects.toThrow('Scenario comment evidence is immutable')
      await expect(
        client.$executeRawUnsafe(
          `UPDATE "QualityJourneyScenarioReviewComment" SET "disposedBy" = 'OTHER' WHERE "id" = '${commentId}'`,
        ),
      ).rejects.toThrow('Scenario comment disposition is one-time and immutable')
      await expect(
        client.$executeRawUnsafe(
          `UPDATE "QualityJourneyScenarioPortfolioRevision" SET "status" = 'PUBLISHED' WHERE "id" = '${postComment.portfolio.id}'`,
        ),
      ).rejects.toThrow('Scenario portfolio review transition is invalid or immutable')
      const decisionBase = {
        schemaVersion: 'appraise.quality-journey/v1' as const,
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        actor: 'USER' as const,
        command: 'DECIDE_SCENARIOS' as const,
        expectedStateHash: (
          await getQualityJourney(
            { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
            client,
          )
        ).journey.stateHash,
        inputArtifactRefs: [portfolioRef],
        payload: {
          portfolioRevisionId: 'portfolio-r1',
          portfolioHash,
          approvedScenarioRevisionIds: ['scenario-1-r1', 'scenario-2-r1'],
          rejectedScenarioRevisionIds: [],
        },
      }
      await expect(
        decideQualityJourneyScenarios(
          {
            expectedReviewHash: postComment.portfolio.reviewHash,
            approvedScenarioRevisionIds: ['scenario-1-r1', 'scenario-2-r1'],
            rejectedScenarioRevisionIds: [],
            command: { ...decisionBase, commandId: 'decide-scenario-1', idempotencyKey: 'decide-scenario-1' },
          },
          client,
        ),
      ).resolves.toMatchObject({ outcome: 'PARTIAL' })
      const finalRejectedOnlyDecision = {
        expectedReviewHash: postComment.portfolio.reviewHash,
        approvedScenarioRevisionIds: [],
        rejectedScenarioRevisionIds: ['scenario-3-r1'],
        feedback: 'Scenario three is intentionally deferred for revision.',
        command: {
          ...decisionBase,
          commandId: 'decide-scenario-2',
          idempotencyKey: 'decide-scenario-2',
          payload: {
            ...decisionBase.payload,
            approvedScenarioRevisionIds: [],
            rejectedScenarioRevisionIds: ['scenario-3-r1'],
            feedback: 'Scenario three is intentionally deferred for revision.',
          },
        },
      }
      await expect(decideQualityJourneyScenarios(finalRejectedOnlyDecision, client)).resolves.toMatchObject({
        outcome: 'COMMITTED',
        successorStage: 'AUTOMATION',
      })
      await expect(decideQualityJourneyScenarios(finalRejectedOnlyDecision, client)).resolves.toMatchObject({
        outcome: 'COMMITTED',
        successorStage: 'AUTOMATION',
        replayed: true,
      })
      await expect(
        client.$executeRawUnsafe(
          `UPDATE "QualityJourneyScenarioDecisionReceipt" SET "resultJson" = '{}' WHERE "journeyId" = '${created.journey.journeyId}' AND "idempotencyKey" = 'decide-scenario-2'`,
        ),
      ).rejects.toThrow('Scenario decision receipts are immutable')
      const operation = compatibleOperation
      const readyDefinition = discoveryDefinition
      const automatorClaim = await claimQualityJourneyWork(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1', role: 'AUTOMATOR' },
        client,
      )
      registerStartedAnalyzerAdapter(automatorClaim.attempt.id, 'phase-6-automator-adapter', 'FAST')
      const phaseSixDispatch = await dispatchQualityJourneyWork(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: automatorClaim.workItem.id,
          leaseId: automatorClaim.attempt.leaseId,
          ownerToken: automatorClaim.ownerToken,
        },
        client,
      )
      expect(phaseSixDispatch.status).toBe('IN_PROGRESS')
      expect(
        (await client.qualityJourneyWorkAttempt.findUniqueOrThrow({ where: { id: automatorClaim.attempt.id } }))
          .spawnReceiptHash,
      ).toBeTruthy()
      const automationContext = await getQualityJourneyAutomationContext(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      // Scenario-3 was deliberately rejected; only exact approved decisions materialize.
      expect(automationContext.scenarioRevisionIds).toEqual(['scenario-1-r1', 'scenario-2-r1'])
      const approvedScenarios = await client.qualityJourneyScenarioRevision.findMany({
        where: { scenarioRevisionId: { in: automationContext.scenarioRevisionIds } },
        orderBy: { scenarioRevisionId: 'asc' },
      })
      const proposals = approvedScenarios.map(scenario => ({
        scenarioRevisionId: scenario.scenarioRevisionId,
        steps: [
          {
            sourceScenarioStepId: `${scenario.stableScenarioId}-step`,
            stepDefinition: {
              id: readyDefinition.identity.id,
              version: readyDefinition.identity.version,
              definitionHash: computeStepReferenceHash(readyDefinition),
            },
            operation: { id: operation.id, version: operation.version, handler: operation.handler },
            parameters: [{ name: 'route', type: 'string', value: '/checkout' }],
            testData: [],
            locatorRequirements: [],
          },
        ],
      }))
      // A matching authored target must be reused only inside the request's
      // target. The otherwise-identical foreign target guards against an
      // unscoped semantic lookup.
      const reusableScenario = approvedScenarios[0]!
      const reusableProposal = proposals.find(
        proposal => proposal.scenarioRevisionId === reusableScenario.scenarioRevisionId,
      )!
      const reusableIntent = JSON.parse(reusableScenario.behavioralIntentJson) as {
        title: string
        narrative: string
        steps: Array<{ action: string; expected: string }>
      }
      const reusableSuiteId = 'existing-semantic-suite'
      const reusableCaseId = 'existing-semantic-case'
      const reusableInvocation = canonicalStepDefinitionJson({
        step: reusableProposal.steps[0]!.stepDefinition,
        inputs: { route: '/checkout' },
        presentation: { keyword: 'Then', description: reusableIntent.steps[0]!.expected },
      })
      const seedReusableTarget = async (targetProjectId: string, moduleId: string, suffix: string) => {
        const suiteId = `${reusableSuiteId}-${suffix}`
        const testCaseId = `${reusableCaseId}-${suffix}`
        await client.testSuite.create({
          data: {
            id: suiteId,
            name: reusableIntent.title,
            description: reusableIntent.narrative,
            moduleId,
            targetProjectId,
          },
        })
        await client.testCase.create({
          data: {
            id: testCaseId,
            title: reusableIntent.title,
            description: reusableIntent.narrative,
            targetProjectId,
            TestSuite: { connect: { id: suiteId } },
            steps: {
              create: {
                id: `existing-semantic-step-${suffix}`,
                order: 0,
                gherkinStep: `Then ${reusableIntent.steps[0]!.action}`,
                label: reusableIntent.steps[0]!.expected,
                icon: 'VALIDATION',
                invocationJson: reusableInvocation,
              },
            },
          },
        })
        return { suiteId, testCaseId }
      }
      const reusableTarget = await seedReusableTarget('target-analysis-1', 'module-analysis-1', 'local')
      await createTargetProjectFixture(client, {
        id: 'target-semantic-foreign',
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: 'path:/semantic-foreign',
        canonicalPath: '/semantic-foreign',
        displayName: 'Foreign semantic fixture',
        fingerprint: digest('f'),
      })
      await client.module.create({
        data: { id: 'module-semantic-foreign', name: 'Checkout', targetProjectId: 'target-semantic-foreign' },
      })
      await seedReusableTarget('target-semantic-foreign', 'module-semantic-foreign', 'foreign')
      const expectedOutputs = approvedScenarios.flatMap(scenario => {
        const materializationId = phaseSixId(
          'materialization',
          created.journey.journeyId,
          scenario.scenarioRevisionId,
          automationContext.inputHash,
        )
        const sharedTargetMaterializationId = phaseSixId(
          'materialization',
          created.journey.journeyId,
          approvedScenarios[0]!.scenarioRevisionId,
          automationContext.inputHash,
        )
        const suiteId = phaseSixId('suite', sharedTargetMaterializationId)
        const caseId = phaseSixId('case', sharedTargetMaterializationId)
        const proposal = proposals.find(candidate => candidate.scenarioRevisionId === scenario.scenarioRevisionId)!
        const source = JSON.parse(scenario.behavioralIntentJson).steps[0]
        const manifest = {
          schemaVersion: 'appraise.quality-journey/v1',
          kind: 'PREPARED_RUNTIME_CAPSULE',
          materializationId,
          sourceScenarioRevisionId: scenario.scenarioRevisionId,
          sourceScenarioContentHash: scenario.contentHash,
          suiteId,
          testCaseId: caseId,
          steps: [
            {
              stepId: source.stepId,
              definition: proposal.steps[0]!.stepDefinition,
              operation: proposal.steps[0]!.operation,
              parameters: proposal.steps[0]!.parameters,
              testData: [],
              locatorRequirements: [],
            },
          ],
          dataRequirements: [],
          locatorRequirements: [],
        }
        const capsuleId = phaseSixId('prepared', materializationId)
        const capsuleHash = hash({
          schemaVersion: 'appraise.quality-journey/v1',
          capsuleId,
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          cycleId: created.journey.activeCycleId,
          materializationId,
          inputHash: automationContext.inputHash,
          manifestHash: hash(manifest),
          status: 'PREPARED',
        })
        return [
          { kind: 'TEST_SUITE' as const, artifactId: suiteId, contentHash: hash({ id: suiteId }) },
          { kind: 'TEST_CASE' as const, artifactId: caseId, contentHash: hash({ id: caseId }) },
          { kind: 'RUNTIME_CAPSULE' as const, artifactId: capsuleId, contentHash: capsuleHash },
        ]
      })
      const materializeInput = {
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        workItemId: automatorClaim.workItem.id,
        attemptId: automatorClaim.attempt.id,
        leaseId: automatorClaim.attempt.leaseId,
        ownerToken: automatorClaim.ownerToken,
        idempotencyKey: 'phase-6-materialize',
        expectedInputHash: automationContext.inputHash,
        expectedScopeHash: automationContext.scopeHash,
        scenarios: proposals,
        result: {
          schemaVersion: 'appraise.quality-journey/v1' as const,
          assignmentId: automatorClaim.assignment.assignmentId,
          workItemId: automatorClaim.workItem.id,
          attemptId: automatorClaim.attempt.id,
          roleContractDigest: automatorClaim.assignment.roleDefinition.digest,
          inputHash: automatorClaim.assignment.inputHash,
          role: 'AUTOMATOR' as const,
          status: 'COMPLETED' as const,
          outputs: expectedOutputs,
          evidenceReceipts: [],
          assumptions: [],
          blockers: [],
          unresolvedQuestions: [],
          submittedAt: '2026-09-05T00:00:00.000Z',
        },
      }
      await expect(
        materializeQualityJourneyApprovedScenarios(
          { ...materializeInput, targetProjectId: 'target-semantic-foreign', idempotencyKey: 'foreign-target-attempt' },
          client,
        ),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' })
      expect(
        await client.qualityJourneyAutomationMaterialization.count({
          where: { targetProjectId: 'target-semantic-foreign' },
        }),
      ).toBe(0)
      const automationDiscovery = await client.qualityJourneyDiscoveryRevision.findUniqueOrThrow({
        where: {
          id: (await client.qualityJourney.findUniqueOrThrow({ where: { id: created.journey.journeyId } }))
            .activeDiscoveryRevisionId!,
        },
        select: { resourceResolutionJson: true },
      })
      const allowedOperationReferences = new Set(
        (
          JSON.parse(automationDiscovery.resourceResolutionJson!) as {
            reusable: Array<{ resourceId: string; resourceKind: string }>
          }
        ).reusable
          .filter(resource => resource.resourceKind === 'OPERATION')
          .map(resource => resource.resourceId),
      )
      const incompatibleOperation = defaultOperationDefinitions.find(
        candidate => !allowedOperationReferences.has(`operation:${candidate.id}:${candidate.version}`),
      )!
      await expect(
        materializeQualityJourneyApprovedScenarios(
          {
            ...materializeInput,
            idempotencyKey: 'phase-6-operation-outside-resource-authority',
            scenarios: materializeInput.scenarios.map(proposal => ({
              ...proposal,
              steps: proposal.steps.map(step => ({
                ...step,
                operation: {
                  id: incompatibleOperation.id,
                  version: incompatibleOperation.version,
                  handler: incompatibleOperation.handler,
                },
              })),
            })),
          },
          client,
        ),
      ).rejects.toMatchObject({
        code: 'CONFLICT',
        message: 'Automator proposal operation is outside the compatible Resource Explorer authority.',
      })
      const originalOperationInputs = [...operation.inputs]
      ;(operation.inputs as Array<unknown>).push({
        name: 'drifted-input',
        type: 'string',
        required: false,
        description: 'Drifted after frozen Resource Explorer authority.',
      })
      await expect(materializeQualityJourneyApprovedScenarios(materializeInput, client)).rejects.toMatchObject({
        code: 'CONFLICT',
        message: 'Automator materialization input authority is stale or forged.',
      })
      operation.inputs.splice(0, operation.inputs.length, ...originalOperationInputs)
      const frozenDefinition = await client.stepDefinition.findUniqueOrThrow({
        where: { id_version: { id: readyDefinition.identity.id, version: readyDefinition.identity.version } },
        select: {
          definitionHash: true,
          definitionJson: true,
          executionBinding: { select: { bindingJson: true, bindingHash: true } },
        },
      })
      await client.stepDefinition.update({
        where: { id_version: { id: readyDefinition.identity.id, version: readyDefinition.identity.version } },
        data: { definitionHash: 'mutated-after-resource-explorer-freeze' },
      })
      const mutatedResourceInput = { ...materializeInput, idempotencyKey: 'phase-6-mutated-resource' }
      await expect(materializeQualityJourneyApprovedScenarios(mutatedResourceInput, client)).rejects.toMatchObject({
        code: 'CONFLICT',
      })
      const mutatedResourceReceipt = await client.qualityJourneyAutomationRequestReceipt.findUniqueOrThrow({
        where: {
          journeyId_idempotencyKey: {
            journeyId: created.journey.journeyId,
            idempotencyKey: mutatedResourceInput.idempotencyKey,
          },
        },
      })
      expect(JSON.parse(mutatedResourceReceipt.resultJson).scenarios).toEqual([
        { scenarioRevisionId: 'scenario-1-r1', disposition: 'VALID_ROLLED_BACK' },
        { scenarioRevisionId: 'scenario-2-r1', disposition: 'VALID_ROLLED_BACK' },
      ])
      const receiptBytes = mutatedResourceReceipt.resultJson
      await expect(
        client.$executeRawUnsafe(
          `UPDATE "QualityJourneyAutomationRequestReceipt" SET "resultJson" = '{}' WHERE "id" = '${mutatedResourceReceipt.id}'`,
        ),
      ).rejects.toThrow('Automator request receipts are immutable')
      await expect(
        client.$executeRawUnsafe(
          `DELETE FROM "QualityJourneyAutomationRequestReceipt" WHERE "id" = '${mutatedResourceReceipt.id}'`,
        ),
      ).rejects.toThrow('Automator request receipts are append-only')
      expect(
        (
          await client.qualityJourneyAutomationRequestReceipt.findUniqueOrThrow({
            where: { id: mutatedResourceReceipt.id },
          })
        ).resultJson,
      ).toBe(receiptBytes)
      await client.stepDefinition.update({
        where: { id_version: { id: readyDefinition.identity.id, version: readyDefinition.identity.version } },
        data: { definitionHash: frozenDefinition.definitionHash },
      })
      const mutatedDefinitionJson = JSON.parse(frozenDefinition.definitionJson) as { intent: { description: string } }
      mutatedDefinitionJson.intent.description = 'Tampered without changing the stored definition hash.'
      await client.stepDefinition.update({
        where: { id_version: { id: readyDefinition.identity.id, version: readyDefinition.identity.version } },
        data: { definitionJson: canonicalContractJson(mutatedDefinitionJson) },
      })
      await expect(
        materializeQualityJourneyApprovedScenarios(
          { ...materializeInput, idempotencyKey: 'phase-6-mutated-definition-json' },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await client.stepDefinition.update({
        where: { id_version: { id: readyDefinition.identity.id, version: readyDefinition.identity.version } },
        data: { definitionJson: frozenDefinition.definitionJson },
      })
      if (!frozenDefinition.executionBinding) throw new Error('Phase 6 fixture requires an execution binding.')
      const mutatedBindingJson = JSON.parse(frozenDefinition.executionBinding.bindingJson) as { runtime?: string }
      mutatedBindingJson.runtime = 'api'
      await client.stepExecutionBinding.update({
        where: {
          stepId_stepVersion: { stepId: readyDefinition.identity.id, stepVersion: readyDefinition.identity.version },
        },
        data: { bindingJson: canonicalContractJson(mutatedBindingJson) },
      })
      await expect(
        materializeQualityJourneyApprovedScenarios(
          { ...materializeInput, idempotencyKey: 'phase-6-mutated-binding-json' },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await client.stepExecutionBinding.update({
        where: {
          stepId_stepVersion: { stepId: readyDefinition.identity.id, stepVersion: readyDefinition.identity.version },
        },
        data: {
          bindingJson: frozenDefinition.executionBinding.bindingJson,
          bindingHash: frozenDefinition.executionBinding.bindingHash,
        },
      })
      await client.stepExecutionBinding.update({
        where: {
          stepId_stepVersion: { stepId: readyDefinition.identity.id, stepVersion: readyDefinition.identity.version },
        },
        data: { bindingHash: 'sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff' },
      })
      await expect(
        materializeQualityJourneyApprovedScenarios(
          { ...materializeInput, idempotencyKey: 'phase-6-mutated-binding-hash' },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await client.stepExecutionBinding.update({
        where: {
          stepId_stepVersion: { stepId: readyDefinition.identity.id, stepVersion: readyDefinition.identity.version },
        },
        data: { bindingHash: frozenDefinition.executionBinding.bindingHash },
      })
      const invalidMapping = {
        ...materializeInput,
        idempotencyKey: 'phase-6-invalid-mapping',
        // A mixed packet is atomic: the first proposal is valid but must be
        // rolled back when the second proposal fails validation.
        scenarios: materializeInput.scenarios.map((proposal, index) => ({
          ...proposal,
          steps: proposal.steps.map(step => ({
            ...step,
            operation: index === 1 ? { ...step.operation, version: '999' } : step.operation,
          })),
        })),
      }
      await expect(materializeQualityJourneyApprovedScenarios(invalidMapping, client)).rejects.toMatchObject({
        code: 'CONFLICT',
        details: { failureKind: 'DESIGN_DEFECT' },
      })
      expect(
        await client.qualityJourneyAutomationMaterialization.count({
          where: { journeyId: created.journey.journeyId, status: 'FAILED', failureKind: 'DESIGN_DEFECT' },
        }),
      ).toBe(3)
      // A failed packet is a durable receipt: exact replay reports the same
      // typed diagnosis, while a changed packet may not hijack its key.
      await expect(materializeQualityJourneyApprovedScenarios(invalidMapping, client)).rejects.toMatchObject({
        code: 'CONFLICT',
        details: {
          failureKind: 'DESIGN_DEFECT',
          replayed: true,
          scenarios: [
            { scenarioRevisionId: 'scenario-1-r1', disposition: 'VALID_ROLLED_BACK' },
            { scenarioRevisionId: 'scenario-2-r1', disposition: 'FAILED' },
          ],
        },
      })
      await expect(
        materializeQualityJourneyApprovedScenarios(
          {
            ...invalidMapping,
            scenarios: invalidMapping.scenarios.map(proposal => ({
              ...proposal,
              steps: proposal.steps.map(step => ({ ...step, operation: { ...step.operation, version: '998' } })),
            })),
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(
        await client.qualityJourneyAutomationMaterialization.count({
          where: { journeyId: created.journey.journeyId, status: 'FAILED', failureKind: 'DESIGN_DEFECT' },
        }),
      ).toBe(3)
      await expect(
        materializeQualityJourneyApprovedScenarios(
          { ...invalidMapping, idempotencyKey: 'phase-6-invalid-mapping-distinct' },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT', details: { failureKind: 'DESIGN_DEFECT' } })
      expect(
        await client.qualityJourneyAutomationMaterialization.count({
          where: { journeyId: created.journey.journeyId, status: 'FAILED', failureKind: 'DESIGN_DEFECT' },
        }),
      ).toBe(4)
      await expect(materializeQualityJourneyApprovedScenarios(materializeInput, client)).resolves.toMatchObject({
        stage: 'AUTOMATION',
        materializations: [{ status: 'MATERIALIZED' }, { status: 'MATERIALIZED' }],
        completion: { status: 'COMPLETED' },
      })
      await expect(materializeQualityJourneyApprovedScenarios(materializeInput, client)).resolves.toMatchObject({
        replayed: true,
      })
      const expectedResourceHashes = frozenResources
        .filter(resource => resourceBundle.reusable.some(reusable => reusable.resourceId === resource.id))
        .map(resource => ({ id: resource.id, contentHash: resource.contentHash }))
        .sort((left, right) => left.id.localeCompare(right.id))
      const targetBindings = await client.qualityJourneyAutomationTargetBinding.findMany({
        where: { journeyId: created.journey.journeyId },
      })
      expect(targetBindings).not.toHaveLength(0)
      targetBindings.forEach(binding => {
        expect(JSON.parse(binding.resourceHashJson)).toEqual(expectedResourceHashes)
      })
      const authoredSteps = await client.testCaseStep.findMany({
        where: {
          testCaseId: {
            in: expectedOutputs.filter(output => output.kind === 'TEST_CASE').map(output => output.artifactId),
          },
        },
      })
      expect(authoredSteps).toHaveLength(1)
      expect(authoredSteps[0]!.gherkinStep).toBe(`Then ${reusableIntent.steps[0]!.action}`)
      authoredSteps.forEach(step =>
        expect(stepInvocationSchema.parse(JSON.parse(step.invocationJson))).toMatchObject({
          step: { id: readyDefinition.identity.id },
        }),
      )
      expect(
        await client.qualityJourneyAutomationTargetBinding.count({ where: { testCaseId: reusableTarget.testCaseId } }),
      ).toBe(0)
      expect(
        (
          await client.qualityJourneyAutomationMaterializationBinding.groupBy({
            by: ['bindingId'],
            _count: { bindingId: true },
          })
        ).some(binding => binding._count.bindingId === 2),
      ).toBe(true)
      expect(await client.testRun.count({ where: { targetProjectId: 'target-analysis-1' } })).toBe(0)
      expect(await client.runtimeCapsule.count({ where: { targetProjectId: 'target-analysis-1' } })).toBe(0)
      expect(
        await client.qualityJourneyArtifactLink.count({
          where: { journeyId: created.journey.journeyId, relation: 'MATERIALIZES' },
        }),
      ).toBe(6)
      const materialization = await client.qualityJourneyAutomationMaterialization.findFirstOrThrow({
        where: { journeyId: created.journey.journeyId, status: 'MATERIALIZED' },
      })
      const materializationBytes = materialization.artifactJson
      await expect(
        client.$executeRawUnsafe(`DELETE FROM "QualityJourneyWorkAttempt" WHERE "id" = '${materialization.attemptId}'`),
      ).rejects.toThrow()
      await expect(
        client.$executeRawUnsafe(
          `DELETE FROM "QualityJourneyScenarioDecision" WHERE "id" = '${materialization.decisionId}'`,
        ),
      ).rejects.toThrow()
      await expect(
        client.$executeRawUnsafe(
          `DELETE FROM "QualityJourneyScenarioPortfolioRevision" WHERE "id" = '${materialization.portfolioRecordId}'`,
        ),
      ).rejects.toThrow()
      await expect(
        client.$executeRawUnsafe(`DELETE FROM "QualityJourneyWorkItem" WHERE "id" = '${materialization.workItemId}'`),
      ).rejects.toThrow()
      expect(
        (await client.qualityJourneyAutomationMaterialization.findUniqueOrThrow({ where: { id: materialization.id } }))
          .artifactJson,
      ).toBe(materializationBytes)
      await expect(
        client.$executeRawUnsafe(
          `UPDATE "QualityJourneyAutomationMaterialization" SET "artifactJson" = '{}' WHERE "id" = '${materialization.id}'`,
        ),
      ).rejects.toThrow('Automator materializations are immutable')
      await expect(
        client.$executeRawUnsafe(
          `DELETE FROM "QualityJourneyPreparedRuntimeCapsule" WHERE "materializationId" = '${materialization.id}'`,
        ),
      ).rejects.toThrow('Prepared runtime capsules are append-only')
      await expect(
        client.$executeRawUnsafe(
          `UPDATE "QualityJourneyAutomationTargetBinding" SET "bindingJson" = '{}' WHERE "id" = (SELECT "bindingId" FROM "QualityJourneyAutomationMaterializationBinding" WHERE "materializationId" = '${materialization.id}')`,
        ),
      ).rejects.toThrow('Automator target bindings are immutable')
      const bindingAssociation = await client.qualityJourneyAutomationMaterializationBinding.findUniqueOrThrow({
        where: { materializationId: materialization.id },
        include: { targetBinding: true },
      })
      const bindingBytes = bindingAssociation.targetBinding.bindingJson
      // The receipt-to-binding association is one-to-one at the receipt end,
      // while a canonical semantic binding can serve future receipts. Direct
      // SQL cannot create a second association or mutate/remove the evidence.
      await expect(
        client.$executeRawUnsafe(
          `INSERT INTO "QualityJourneyAutomationMaterializationBinding" ("materializationId", "bindingId") VALUES ('${materialization.id}', '${bindingAssociation.bindingId}')`,
        ),
      ).rejects.toThrow()
      await expect(
        client.$executeRawUnsafe(
          `UPDATE "QualityJourneyAutomationMaterializationBinding" SET "bindingId" = '${bindingAssociation.bindingId}' WHERE "materializationId" = '${materialization.id}'`,
        ),
      ).rejects.toThrow('Automator materialization bindings are immutable')
      await expect(
        client.$executeRawUnsafe(
          `DELETE FROM "QualityJourneyAutomationMaterializationBinding" WHERE "materializationId" = '${materialization.id}'`,
        ),
      ).rejects.toThrow('Automator materialization bindings are append-only')
      expect(
        (
          await client.qualityJourneyAutomationMaterializationBinding.findUniqueOrThrow({
            where: { materializationId: materialization.id },
            include: { targetBinding: true },
          })
        ).targetBinding.bindingJson,
      ).toBe(bindingBytes)
      await client.qualityJourneyWorkAttempt.update({
        where: { id: automatorClaim.attempt.id },
        data: { leaseExpiresAt: new Date('2000-01-01T00:00:00.000Z') },
      })
      await expect(materializeQualityJourneyApprovedScenarios(materializeInput, client)).resolves.toMatchObject({
        replayed: true,
      })
      // A matching terminal failure is replayed before checking a live lease;
      // a changed request still cannot take over that idempotency key.
      await expect(materializeQualityJourneyApprovedScenarios(invalidMapping, client)).rejects.toMatchObject({
        code: 'CONFLICT',
        details: {
          failureKind: 'DESIGN_DEFECT',
          replayed: true,
          scenarios: [
            { scenarioRevisionId: 'scenario-1-r1', disposition: 'VALID_ROLLED_BACK' },
            { scenarioRevisionId: 'scenario-2-r1', disposition: 'FAILED' },
          ],
        },
      })
      await expect(
        materializeQualityJourneyApprovedScenarios(
          {
            ...invalidMapping,
            scenarios: invalidMapping.scenarios.map(proposal => ({
              ...proposal,
              steps: proposal.steps.map(step => ({ ...step, operation: { ...step.operation, version: '998' } })),
            })),
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      const sourceCapsules = await client.qualityJourneyPreparedRuntimeCapsule.findMany({
        where: { journeyId: created.journey.journeyId, cycleId: created.journey.activeCycleId },
        include: { materialization: true },
        orderBy: { materialization: { scenarioRevisionId: 'asc' } },
      })
      const frozenSourceCapsules = sourceCapsules
        .filter(capsule => capsule.materialization.scenarioRevisionId === 'scenario-1-r1')
        .map(capsule => ({
          preparedCapsuleId: capsule.id,
          materializationId: capsule.materializationId,
          scenarioRevisionId: capsule.materialization.scenarioRevisionId,
        }))
      const sourceExecutionCycleId = 'execution-remediation-source'
      await client.qualityJourneyExecutionCycle.create({
        data: {
          id: sourceExecutionCycleId,
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          cycleId: created.journey.activeCycleId,
          preparedCapsulesJson: canonicalContractJson(frozenSourceCapsules),
          preparedCapsulesHash: hash(frozenSourceCapsules),
          environmentId: 'environment-analysis-1',
          environmentSnapshotJson: '{}',
          environmentSnapshotHash: digest('a'),
          environmentSnapshotVersion: 1,
          targetFingerprint: digest('a'),
          stateHash: (
            await getQualityJourney(
              { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
              client,
            )
          ).journey.stateHash,
          idempotencyKey: 'execution-remediation-source',
          requestHash: digest('a'),
          status: 'COMPLETED',
          completedAt: new Date('2026-09-05T00:00:00.000Z'),
        },
      })
      const reportWorkItemId = 'triage-remediation-source'
      await client.qualityJourneyWorkItem.create({
        data: {
          id: reportWorkItemId,
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          cycleId: created.journey.activeCycleId,
          role: 'TRIAGER',
          status: 'COMPLETED',
          inputHash: digest('a'),
          roleContractDigest: digest('a'),
          completionCriteriaJson: '[]',
        },
      })
      await client.qualityJourneyTriageAssignment.create({
        data: {
          id: 'triage-assignment-remediation-source',
          journeyId: created.journey.journeyId,
          executionCycleId: sourceExecutionCycleId,
          workItemId: reportWorkItemId,
          inputHash: digest('a'),
          inputJson: '{}',
        },
      })
      const remediationReport = {
        schemaVersion: 'appraise.quality-journey/v1' as const,
        reportRevisionId: 'report-remediation-source',
        executionCycleId: sourceExecutionCycleId,
        cycleId: created.journey.activeCycleId,
        inputHash: digest('a'),
        summary: 'The selected scenario requires a corrected route assertion.',
        findings: [],
        coverage: [
          {
            requirementId: 'REQ-CHECKOUT-1',
            scenarioRevisionIds: ['scenario-1-r1'],
            testRunIds: [],
            outcome: 'NOT_EVALUATED' as const,
            rationale: 'The correction is limited to the selected scenario.',
          },
        ],
        residualRisks: ['Execution still requires a new sealed cycle.'],
        recommendations: ['Correct only the approved automation realization.'],
        remediation: {
          kind: 'AUTOMATION_CORRECTION' as const,
          findingIds: ['finding-remediation-source'],
          scenarioRevisionIds: ['scenario-1-r1'],
          scope: 'Correct the route assertion without broadening scenario authority.',
        },
      }
      const remediationReportHash = hash(remediationReport)
      await client.qualityJourneyTriageReport.create({
        data: {
          id: remediationReport.reportRevisionId,
          journeyId: created.journey.journeyId,
          assignmentId: 'triage-assignment-remediation-source',
          contentHash: remediationReportHash,
          reportJson: canonicalContractJson(remediationReport),
          idempotencyKey: 'report-remediation-source',
          requestHash: digest('a'),
        },
      })
      const reportReviewSeed = await client.qualityJourney.findUniqueOrThrow({
        where: { id: created.journey.journeyId },
      })
      const reportReviewState = reportReviewKernelState(reportReviewSeed)
      await client.qualityJourney.update({
        where: { id: created.journey.journeyId },
        data: {
          stage: 'REPORT_REVIEW',
          activeTriageReportId: remediationReport.reportRevisionId,
          stateHash: reportReviewState.stateHash,
        },
      })
      const correctionApproval = await approveQualityJourneyRemediation(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          reportRevisionId: remediationReport.reportRevisionId,
          expectedReportHash: remediationReportHash,
          expectedStateHash: reportReviewState.stateHash,
          idempotencyKey: 'approve-remediation-source',
          feedback: 'Approve the narrowly scoped correction.',
        },
        client,
      )
      if (!('successorCycleId' in correctionApproval) || !correctionApproval.successorCycleId)
        throw new Error('Correction approval did not create a successor cycle.')
      const correctionCycleId = correctionApproval.successorCycleId
      const correctionContext = await getQualityJourneyAutomationContext(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const expectedRemediation = {
        reportRevisionId: remediationReport.reportRevisionId,
        reportHash: remediationReportHash,
        sourceExecutionCycleId,
        ...remediationReport.remediation,
      }
      expect(correctionContext.scenarioRevisionIds).toEqual(['scenario-1-r1'])
      expect(correctionContext.remediation).toEqual(expectedRemediation)
      const correctionCycle = await client.qualityJourneyCycle.findUniqueOrThrow({ where: { id: correctionCycleId } })
      expect(JSON.parse(correctionCycle.scopeJson)).toEqual({
        remediation: expectedRemediation,
        scopeHash: hash(expectedRemediation),
      })
      const remediationArtifact = await client.qualityJourneyArtifact.findFirstOrThrow({
        where: {
          journeyId: created.journey.journeyId,
          cycleId: correctionCycleId,
          kind: 'REMEDIATION_APPROVAL',
          artifactId: `remediation:${remediationReport.reportRevisionId}`,
        },
      })
      expect(remediationArtifact).toMatchObject({
        contentHash: hash(expectedRemediation),
        artifactJson: canonicalContractJson(expectedRemediation),
      })
      await expect(
        client.$executeRawUnsafe(
          `UPDATE "QualityJourneyCycle" SET "scopeJson" = '{}' WHERE "id" = '${correctionCycleId}'`,
        ),
      ).rejects.toThrow(/QualityJourneyCycle is immutable|Quality Journey remediation cycle is immutable/)
      const correctionClaim = await claimQualityJourneyWork(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1', role: 'AUTOMATOR' },
        client,
      )
      expect(
        qualityJourneyRoleDefinitions.find(definition => definition.role === 'AUTOMATOR')!.readableArtifacts,
      ).toContain('REMEDIATION_APPROVAL')
      expect(correctionClaim.assignment.inputArtifacts).toContainEqual({
        kind: 'REMEDIATION_APPROVAL',
        artifactId: `remediation:${remediationReport.reportRevisionId}`,
        contentHash: hash(expectedRemediation),
      })
      registerStartedAnalyzerAdapter(correctionClaim.attempt.id, 'remediation-automator-adapter', 'FAST')
      await dispatchQualityJourneyWork(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: correctionClaim.workItem.id,
          leaseId: correctionClaim.attempt.leaseId,
          ownerToken: correctionClaim.ownerToken,
        },
        client,
      )
      const correctedScenario = proposals.find(proposal => proposal.scenarioRevisionId === 'scenario-1-r1')!
      // Remediation can bind another definition for the same operation and preserve the approved literal.
      const bindCorrection = (definition: typeof readyDefinition) => ({
        ...correctedScenario,
        steps: correctedScenario.steps.map(step => ({
          ...step,
          stepDefinition: {
            id: definition.identity.id,
            version: definition.identity.version,
            definitionHash: computeStepReferenceHash(definition),
          },
        })),
      })
      const correctedProposal = bindCorrection(correctedDefinition)
      const correctionMaterializationId = phaseSixId(
        'materialization',
        created.journey.journeyId,
        correctedProposal.scenarioRevisionId,
        correctionContext.inputHash,
      )
      const correctionSuiteId = phaseSixId('suite', correctionMaterializationId)
      const correctionCaseId = phaseSixId('case', correctionMaterializationId)
      const correctedSource = JSON.parse(
        approvedScenarios.find(scenario => scenario.scenarioRevisionId === correctedProposal.scenarioRevisionId)!
          .behavioralIntentJson,
      ).steps[0]
      const correctionManifest = {
        schemaVersion: 'appraise.quality-journey/v1',
        kind: 'PREPARED_RUNTIME_CAPSULE',
        materializationId: correctionMaterializationId,
        sourceScenarioRevisionId: correctedProposal.scenarioRevisionId,
        sourceScenarioContentHash: approvedScenarios.find(
          scenario => scenario.scenarioRevisionId === correctedProposal.scenarioRevisionId,
        )!.contentHash,
        suiteId: correctionSuiteId,
        testCaseId: correctionCaseId,
        steps: [
          {
            stepId: correctedSource.stepId,
            definition: correctedProposal.steps[0]!.stepDefinition,
            operation: correctedProposal.steps[0]!.operation,
            parameters: correctedProposal.steps[0]!.parameters,
            testData: [],
            locatorRequirements: [],
          },
        ],
        dataRequirements: [],
        locatorRequirements: [],
      }
      const correctionCapsuleId = phaseSixId('prepared', correctionMaterializationId)
      const correctionCapsuleHash = hash({
        schemaVersion: 'appraise.quality-journey/v1',
        capsuleId: correctionCapsuleId,
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        cycleId: correctionCycleId,
        materializationId: correctionMaterializationId,
        inputHash: correctionContext.inputHash,
        manifestHash: hash(correctionManifest),
        status: 'PREPARED',
      })
      const correctionInput = {
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        workItemId: correctionClaim.workItem.id,
        attemptId: correctionClaim.attempt.id,
        leaseId: correctionClaim.attempt.leaseId,
        ownerToken: correctionClaim.ownerToken,
        idempotencyKey: 'materialize-remediation-correction',
        expectedInputHash: correctionContext.inputHash,
        expectedScopeHash: correctionContext.scopeHash,
        scenarios: [correctedProposal],
        result: {
          schemaVersion: 'appraise.quality-journey/v1' as const,
          assignmentId: correctionClaim.assignment.assignmentId,
          workItemId: correctionClaim.workItem.id,
          attemptId: correctionClaim.attempt.id,
          roleContractDigest: correctionClaim.assignment.roleDefinition.digest,
          inputHash: correctionClaim.assignment.inputHash,
          role: 'AUTOMATOR' as const,
          status: 'COMPLETED' as const,
          outputs: [
            {
              kind: 'TEST_SUITE' as const,
              artifactId: correctionSuiteId,
              contentHash: hash({ id: correctionSuiteId }),
            },
            { kind: 'TEST_CASE' as const, artifactId: correctionCaseId, contentHash: hash({ id: correctionCaseId }) },
            { kind: 'RUNTIME_CAPSULE' as const, artifactId: correctionCapsuleId, contentHash: correctionCapsuleHash },
          ],
          evidenceReceipts: [],
          assumptions: [],
          blockers: [],
          unresolvedQuestions: [],
          submittedAt: '2026-09-05T00:00:00.000Z',
        },
      }
      await expect(
        materializeQualityJourneyApprovedScenarios(
          {
            ...correctionInput,
            idempotencyKey: 'materialize-remediation-nonselected',
            scenarios: [proposals.find(proposal => proposal.scenarioRevisionId === 'scenario-2-r1')!],
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await expect(materializeQualityJourneyApprovedScenarios(correctionInput, client)).resolves.toMatchObject({
        materializations: [{ cycleId: correctionCycleId, scenarioRevisionId: 'scenario-1-r1', status: 'MATERIALIZED' }],
      })
      const priorOutputs = await client.qualityJourneyAutomationMaterialization.findMany({
        where: {
          journeyId: created.journey.journeyId,
          cycleId: reportReviewSeed.activeCycleId,
          status: 'MATERIALIZED',
        },
        select: { id: true, artifactJson: true },
      })
      expect(priorOutputs).toHaveLength(2)
      expect(priorOutputs.map(output => output.artifactJson)).toEqual(
        expect.arrayContaining(sourceCapsules.map(capsule => capsule.materialization.artifactJson)),
      )
      const supersession = await client.qualityJourneyArtifactLink.findFirstOrThrow({
        where: {
          journeyId: created.journey.journeyId,
          cycleId: correctionCycleId,
          relation: 'SUPERSEDES',
        },
      })
      expect(JSON.parse(supersession.targetJson)).toMatchObject({
        artifactId: frozenSourceCapsules[0]!.materializationId,
      })
      const correctionOutput = await client.qualityJourneyAutomationMaterialization.findFirstOrThrow({
        where: { journeyId: created.journey.journeyId, cycleId: correctionCycleId, status: 'MATERIALIZED' },
        include: { preparedCapsule: true },
      })
      if (!correctionOutput.preparedCapsule) throw new Error('Correction materialization did not prepare a capsule.')
      const unchangedSourceCycleId = 'execution-remediation-unchanged-source'
      const unchangedFrozenCapsules = [
        {
          preparedCapsuleId: correctionOutput.preparedCapsule.id,
          materializationId: correctionOutput.id,
          scenarioRevisionId: correctionOutput.scenarioRevisionId,
        },
      ]
      await client.qualityJourneyExecutionCycle.create({
        data: {
          id: unchangedSourceCycleId,
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          cycleId: correctionCycleId,
          preparedCapsulesJson: canonicalContractJson(unchangedFrozenCapsules),
          preparedCapsulesHash: hash(unchangedFrozenCapsules),
          environmentId: 'environment-analysis-1',
          environmentSnapshotJson: '{}',
          environmentSnapshotHash: digest('b'),
          environmentSnapshotVersion: 1,
          targetFingerprint: digest('b'),
          stateHash: (
            await getQualityJourney(
              { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
              client,
            )
          ).journey.stateHash,
          idempotencyKey: 'execution-remediation-unchanged-source',
          requestHash: digest('b'),
          status: 'COMPLETED',
          completedAt: new Date('2026-09-05T00:01:00.000Z'),
        },
      })
      const unchangedReportWorkItemId = 'triage-remediation-unchanged-source'
      await client.qualityJourneyWorkItem.create({
        data: {
          id: unchangedReportWorkItemId,
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          cycleId: correctionCycleId,
          role: 'TRIAGER',
          status: 'COMPLETED',
          inputHash: digest('b'),
          roleContractDigest: digest('b'),
          completionCriteriaJson: '[]',
        },
      })
      await client.qualityJourneyTriageAssignment.create({
        data: {
          id: 'triage-assignment-remediation-unchanged-source',
          journeyId: created.journey.journeyId,
          executionCycleId: unchangedSourceCycleId,
          workItemId: unchangedReportWorkItemId,
          inputHash: digest('b'),
          inputJson: '{}',
        },
      })
      const unchangedReport = {
        ...remediationReport,
        reportRevisionId: 'report-remediation-unchanged-source',
        executionCycleId: unchangedSourceCycleId,
        cycleId: correctionCycleId,
        inputHash: digest('b'),
      }
      const unchangedReportHash = hash(unchangedReport)
      await client.qualityJourneyTriageReport.create({
        data: {
          id: unchangedReport.reportRevisionId,
          journeyId: created.journey.journeyId,
          assignmentId: 'triage-assignment-remediation-unchanged-source',
          contentHash: unchangedReportHash,
          reportJson: canonicalContractJson(unchangedReport),
          idempotencyKey: 'report-remediation-unchanged-source',
          requestHash: digest('b'),
        },
      })
      const unchangedReviewSeed = await client.qualityJourney.findUniqueOrThrow({
        where: { id: created.journey.journeyId },
      })
      const unchangedReviewState = createQualityJourneyKernelState({
        journeyId: unchangedReviewSeed.id,
        targetProjectId: unchangedReviewSeed.targetProjectId,
        activeCycleId: unchangedReviewSeed.activeCycleId,
        stage: 'REPORT_REVIEW',
        activeRevisionIds: JSON.parse(unchangedReviewSeed.activeRevisionIdsJson),
        ...(unchangedReviewSeed.analysisReviewHash
          ? { analysisReviewHash: unchangedReviewSeed.analysisReviewHash }
          : {}),
        unresolvedQuestionIds: JSON.parse(unchangedReviewSeed.unresolvedQuestionIdsJson),
        blockerIds: JSON.parse(unchangedReviewSeed.blockerIdsJson),
        activeWorkItemIds: JSON.parse(unchangedReviewSeed.activeWorkItemIdsJson),
      })
      await client.qualityJourney.update({
        where: { id: created.journey.journeyId },
        data: {
          stage: 'REPORT_REVIEW',
          activeTriageReportId: unchangedReport.reportRevisionId,
          stateHash: unchangedReviewState.stateHash,
        },
      })
      await approveQualityJourneyRemediation(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          reportRevisionId: unchangedReport.reportRevisionId,
          expectedReportHash: unchangedReportHash,
          expectedStateHash: unchangedReviewState.stateHash,
          idempotencyKey: 'approve-remediation-unchanged-source',
          feedback: 'Confirm that a legacy correction cannot attach a new owner to the existing target.',
        },
        client,
      )
      const unchangedContext = await getQualityJourneyAutomationContext(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const unchangedClaim = await claimQualityJourneyWork(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1', role: 'AUTOMATOR' },
        client,
      )
      registerStartedAnalyzerAdapter(unchangedClaim.attempt.id, 'unchanged-remediation-automator-adapter', 'FAST')
      await dispatchQualityJourneyWork(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: unchangedClaim.workItem.id,
          leaseId: unchangedClaim.attempt.leaseId,
          ownerToken: unchangedClaim.ownerToken,
        },
        client,
      )
      const successfulMaterializationScope = { journeyId: created.journey.journeyId, status: 'MATERIALIZED' as const }
      const unchangedMaterializationCount = await client.qualityJourneyAutomationMaterialization.count({
        where: successfulMaterializationScope,
      })
      const unchangedAttempt = await client.qualityJourneyWorkAttempt.findUniqueOrThrow({
        where: { id: unchangedClaim.attempt.id },
      })
      await expect(
        materializeQualityJourneyApprovedScenarios(
          {
            ...correctionInput,
            workItemId: unchangedClaim.workItem.id,
            attemptId: unchangedClaim.attempt.id,
            leaseId: unchangedClaim.attempt.leaseId,
            ownerToken: unchangedClaim.ownerToken,
            idempotencyKey: 'materialize-remediation-unchanged',
            expectedInputHash: unchangedContext.inputHash,
            expectedScopeHash: unchangedContext.scopeHash,
            result: {
              ...correctionInput.result,
              assignmentId: unchangedClaim.assignment.assignmentId,
              workItemId: unchangedClaim.workItem.id,
              attemptId: unchangedClaim.attempt.id,
              roleContractDigest: unchangedClaim.assignment.roleDefinition.digest,
              inputHash: unchangedClaim.assignment.inputHash,
              outputs: [],
            },
          },
          client,
        ),
      ).rejects.toMatchObject({
        code: 'CONFLICT',
        details: { reason: 'UNSUPPORTED_LEGACY_MATERIALIZATION_OWNER_LINEAGE' },
      })
      expect(
        await client.qualityJourneyAutomationMaterialization.count({ where: successfulMaterializationScope }),
      ).toBe(unchangedMaterializationCount)
      expect(
        await client.qualityJourneyWorkAttempt.findUniqueOrThrow({ where: { id: unchangedClaim.attempt.id } }),
      ).toEqual({ ...unchangedAttempt, failureJson: expect.any(String) })
      const mixedSourceCycleId = 'execution-remediation-mixed-source'
      const mixedFrozenCapsules = sourceCapsules.map(capsule => ({
        preparedCapsuleId: capsule.id,
        materializationId: capsule.materializationId,
        scenarioRevisionId: capsule.materialization.scenarioRevisionId,
      }))
      const mixedReviewSeed = await client.qualityJourney.findUniqueOrThrow({
        where: { id: created.journey.journeyId },
      })
      await client.qualityJourneyExecutionCycle.create({
        data: {
          id: mixedSourceCycleId,
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          cycleId: reportReviewSeed.activeCycleId,
          preparedCapsulesJson: canonicalContractJson(mixedFrozenCapsules),
          preparedCapsulesHash: hash(mixedFrozenCapsules),
          environmentId: 'environment-analysis-1',
          environmentSnapshotJson: '{}',
          environmentSnapshotHash: digest('c'),
          environmentSnapshotVersion: 1,
          targetFingerprint: digest('c'),
          stateHash: mixedReviewSeed.stateHash,
          idempotencyKey: 'execution-remediation-mixed-source',
          requestHash: digest('c'),
          status: 'COMPLETED',
          completedAt: new Date('2026-09-05T00:02:00.000Z'),
        },
      })
      const mixedReportWorkItemId = 'triage-remediation-mixed-source'
      await client.qualityJourneyWorkItem.create({
        data: {
          id: mixedReportWorkItemId,
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          cycleId: reportReviewSeed.activeCycleId,
          role: 'TRIAGER',
          status: 'COMPLETED',
          inputHash: digest('c'),
          roleContractDigest: digest('c'),
          completionCriteriaJson: '[]',
        },
      })
      await client.qualityJourneyTriageAssignment.create({
        data: {
          id: 'triage-assignment-remediation-mixed-source',
          journeyId: created.journey.journeyId,
          executionCycleId: mixedSourceCycleId,
          workItemId: mixedReportWorkItemId,
          inputHash: digest('c'),
          inputJson: '{}',
        },
      })
      const mixedReport = {
        ...remediationReport,
        reportRevisionId: 'report-remediation-mixed-source',
        executionCycleId: mixedSourceCycleId,
        cycleId: mixedReviewSeed.activeCycleId,
        inputHash: digest('c'),
        remediation: {
          ...remediationReport.remediation,
          findingIds: ['finding-remediation-source', 'finding-remediation-mixed-source'],
          scenarioRevisionIds: ['scenario-1-r1', 'scenario-2-r1'],
        },
      }
      const mixedReportHash = hash(mixedReport)
      await client.qualityJourneyTriageReport.create({
        data: {
          id: mixedReport.reportRevisionId,
          journeyId: created.journey.journeyId,
          assignmentId: 'triage-assignment-remediation-mixed-source',
          contentHash: mixedReportHash,
          reportJson: canonicalContractJson(mixedReport),
          idempotencyKey: 'report-remediation-mixed-source',
          requestHash: digest('c'),
        },
      })
      const mixedReviewState = createQualityJourneyKernelState({
        journeyId: mixedReviewSeed.id,
        targetProjectId: mixedReviewSeed.targetProjectId,
        activeCycleId: mixedReviewSeed.activeCycleId,
        stage: 'REPORT_REVIEW',
        activeRevisionIds: JSON.parse(mixedReviewSeed.activeRevisionIdsJson),
        ...(mixedReviewSeed.analysisReviewHash ? { analysisReviewHash: mixedReviewSeed.analysisReviewHash } : {}),
        unresolvedQuestionIds: JSON.parse(mixedReviewSeed.unresolvedQuestionIdsJson),
        blockerIds: JSON.parse(mixedReviewSeed.blockerIdsJson),
        activeWorkItemIds: JSON.parse(mixedReviewSeed.activeWorkItemIdsJson),
      })
      await client.qualityJourney.update({
        where: { id: created.journey.journeyId },
        data: {
          stage: 'REPORT_REVIEW',
          activeTriageReportId: mixedReport.reportRevisionId,
          stateHash: mixedReviewState.stateHash,
        },
      })
      const mixedApproval = await approveQualityJourneyRemediation(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          reportRevisionId: mixedReport.reportRevisionId,
          expectedReportHash: mixedReportHash,
          expectedStateHash: mixedReviewState.stateHash,
          idempotencyKey: 'approve-remediation-mixed-source',
          feedback: 'Reject correction if any selected materialization is unchanged.',
        },
        client,
      )
      if (!mixedApproval.successorCycleId)
        throw new Error('Mixed correction approval did not create a successor cycle.')
      const mixedCorrectionCycleId = mixedApproval.successorCycleId
      const mixedContext = await getQualityJourneyAutomationContext(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      expect(mixedContext.scenarioRevisionIds).toEqual(['scenario-1-r1', 'scenario-2-r1'])
      const mixedClaim = await claimQualityJourneyWork(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1', role: 'AUTOMATOR' },
        client,
      )
      registerStartedAnalyzerAdapter(mixedClaim.attempt.id, 'mixed-remediation-automator-adapter', 'FAST')
      await dispatchQualityJourneyWork(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: mixedClaim.workItem.id,
          leaseId: mixedClaim.attempt.leaseId,
          ownerToken: mixedClaim.ownerToken,
        },
        client,
      )
      await expect(
        materializeQualityJourneyApprovedScenarios(
          {
            ...correctionInput,
            workItemId: mixedClaim.workItem.id,
            attemptId: mixedClaim.attempt.id,
            leaseId: mixedClaim.attempt.leaseId,
            ownerToken: mixedClaim.ownerToken,
            idempotencyKey: 'materialize-remediation-mixed',
            expectedInputHash: mixedContext.inputHash,
            expectedScopeHash: mixedContext.scopeHash,
            scenarios: [
              bindCorrection(mixedCorrectionDefinition),
              proposals.find(proposal => proposal.scenarioRevisionId === 'scenario-2-r1')!,
            ],
            result: {
              ...correctionInput.result,
              assignmentId: mixedClaim.assignment.assignmentId,
              workItemId: mixedClaim.workItem.id,
              attemptId: mixedClaim.attempt.id,
              roleContractDigest: mixedClaim.assignment.roleDefinition.digest,
              inputHash: mixedClaim.assignment.inputHash,
              outputs: [],
            },
          },
          client,
        ),
      ).rejects.toMatchObject({
        code: 'CONFLICT',
        details: {
          reason: 'UNSUPPORTED_LEGACY_MATERIALIZATION_OWNER_LINEAGE',
          failedScenarioRevisionIds: ['scenario-2-r1'],
        },
      })
      const mixedMaterializations = await client.qualityJourneyAutomationMaterialization.findMany({
        where: { journeyId: created.journey.journeyId, attemptId: mixedClaim.attempt.id },
        select: { scenarioRevisionId: true, status: true },
      })
      expect(mixedMaterializations).toEqual([{ scenarioRevisionId: 'scenario-2-r1', status: 'FAILED' }])
      expect(
        await client.qualityJourneyArtifactLink.count({
          where: { journeyId: created.journey.journeyId, cycleId: mixedCorrectionCycleId, relation: 'SUPERSEDES' },
        }),
      ).toBe(0)
      const phaseFiveTerminal = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      expect(phaseFiveTerminal.journey.stage).toBe('AUTOMATION')
      await client.qualityJourney.update({ where: { id: created.journey.journeyId }, data: { stage: 'TRIAGE' } })
      const triageAutomationContext = await getQualityJourneyAutomationContext(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      expect(triageAutomationContext.scopeHash).toBeNull()
      expect(triageAutomationContext.inputHashes).toContain(automationContext.inputHash)
      expect(triageAutomationContext.materializations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ scenarioRevisionId: 'scenario-1-r1', status: 'MATERIALIZED' }),
          expect.objectContaining({ scenarioRevisionId: 'scenario-2-r1', status: 'MATERIALIZED' }),
        ]),
      )
      await expect(materializeQualityJourneyApprovedScenarios(materializeInput, client)).rejects.toMatchObject({
        code: 'CONFLICT',
        message: 'Automator materialization is not active for this journey.',
      })
      await client.qualityJourney.update({ where: { id: created.journey.journeyId }, data: { stage: 'CLOSED' } })
      const closedAutomationContext = await getQualityJourneyAutomationContext(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      expect(closedAutomationContext.materializations).toEqual(
        expect.arrayContaining([expect.objectContaining({ scenarioRevisionId: 'scenario-1-r1' })]),
      )
    } finally {
      await client.$disconnect()
    }
  }, 60_000)

  it('keeps completed discovery history immutable while a valid Discovery retry owns the stage', async () => {
    const client = await fixture()
    try {
      const { created, submitted, discovery } = await completedDiscovery(client, 'discovery-retry')
      await client.environment.update({
        where: { id: 'environment-analysis-1' },
        data: { scopeVersion: { increment: 1 } },
      })
      await expect(
        revalidateQualityJourneyDiscovery(
          {
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            expectedActiveDiscoveryRevisionId: discovery.id,
          },
          client,
        ),
      ).resolves.toMatchObject({ valid: false, discoveryRevision: { status: 'INVALIDATED' } })
      const invalidated = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await expect(
        submitDurableQualityJourneyCommand(
          {
            schemaVersion: 'appraise.quality-journey/v1',
            commandId: 'scenario-design-invalidated-discovery',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            actor: 'RUNNER',
            command: 'START_SCENARIO_DESIGN',
            expectedStateHash: invalidated.journey.stateHash,
            idempotencyKey: 'scenario-design-invalidated-discovery',
            inputArtifactRefs: [],
            payload: {},
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
      const retry = {
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        expectedActiveDiscoveryRevisionId: discovery.id,
        idempotencyKey: 'retry-discovery-1',
        reason: 'The environment registry changed.',
      }
      const retried = await retryQualityJourneyDiscovery(retry, client)
      expect(retried).toMatchObject({
        replayed: false,
        discoveryRevision: {
          status: 'COLLECTING',
          predecessorRevisionId: discovery.id,
          targetObservationHash: null,
          resourceResolutionHash: null,
        },
      })
      const retriedState = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await expect(
        submitDurableQualityJourneyCommand(
          {
            schemaVersion: 'appraise.quality-journey/v1',
            commandId: 'premature-scenario-design-after-retry',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            actor: 'RUNNER',
            command: 'START_SCENARIO_DESIGN',
            expectedStateHash: retriedState.journey.stateHash,
            idempotencyKey: 'premature-scenario-design-after-retry',
            inputArtifactRefs: [],
            payload: {},
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
      await expect(retryQualityJourneyDiscovery(retry, client)).resolves.toMatchObject({
        replayed: true,
        discoveryRevision: { id: retried.discoveryRevision.id },
      })
      const analysis = await getQualityJourneyAnalysis(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      expect(analysis.revisions[0].questions[0].answers).toHaveLength(1)
      await expect(
        client.qualityJourneyArtifact.update({
          where: { id: analysis.revisions[0].artifactRecordId },
          data: { artifactJson: '{}' },
        }),
      ).rejects.toThrow()
      await expect(
        client.qualityJourneyWorkAttempt.delete({ where: { id: submitted.analysisRevision.submittedAttemptId } }),
      ).rejects.toThrow()
      await expect(
        answerQualityJourneyAnalysisQuestion(
          {
            idempotencyKey: 'answer-payment-correction',
            answer: {
              schemaVersion: 'appraise.quality-journey/v1',
              answerId: 'answer-payment-2',
              journeyId: created.journey.journeyId,
              targetProjectId: 'target-analysis-1',
              analysisRevisionId: submitted.analysisRevision.id,
              questionId: 'question-payment',
              answer: 'Wallet payment.',
              actor: 'USER',
              correctionOfAnswerId: `${'discovery-retry'}-answer`,
            },
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
    } finally {
      await client.$disconnect()
    }
  }, 60_000)

  it('reissues Scenario Designer and carries approval only for unchanged scenario content and inputs', async () => {
    const client = await fixture()
    try {
      const { created, discovery, frozenResource } = await completedDiscovery(client, 'scenario-revision')
      const startState = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await startQualityJourneyScenarioDesign(
        {
          schemaVersion: 'appraise.quality-journey/v1',
          commandId: 'scenario-revision-start',
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          actor: 'RUNNER',
          command: 'START_SCENARIO_DESIGN',
          expectedStateHash: startState.journey.stateHash,
          idempotencyKey: 'scenario-revision-start',
          inputArtifactRefs: [],
          payload: {},
        },
        client,
      )
      const initialDesigner = await claimQualityJourneyWork(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1', role: 'TEST_SCENARIO_DESIGNER' },
        client,
      )
      registerStartedAnalyzerAdapter(initialDesigner.attempt.id, 'scenario-revision-initial-designer')
      await dispatchQualityJourneyWork(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: initialDesigner.workItem.id,
          leaseId: initialDesigner.attempt.leaseId,
          ownerToken: initialDesigner.ownerToken,
        },
        client,
      )
      const makePortfolio = (
        portfolioRevisionId: string,
        scenarioSuffix: string,
        predecessorPortfolioRevisionId?: string,
      ) => ({
        schemaVersion: 'appraise.quality-journey/v1' as const,
        portfolioId: 'scenario-revision-portfolio',
        portfolioRevisionId,
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        cycleId: created.journey.activeCycleId,
        discoveryRevisionId: discovery.id,
        discoveryCompletionHash: discovery.completionHash!,
        ...(predecessorPortfolioRevisionId ? { predecessorPortfolioRevisionId } : {}),
        coverageRationale: 'One scenario preserves approved checkout behavior while the other responds to review.',
        graph: { edges: [], sharedSetup: [] },
        scenarios: [
          {
            stableScenarioId: 'scenario-a-unchanged',
            scenarioRevisionId: `scenario-a-unchanged-${scenarioSuffix}`,
            behavioralIntent: {
              title: 'Checkout confirmation',
              narrative: 'A shopper completes checkout.',
              requirementIds: ['REQ-CHECKOUT-1'],
              coverageChecks: [
                {
                  criterionIndex: 0,
                  actionStepIndex: 0,
                  assertionStepIndex: 0,
                  wouldFailIf: 'Checkout opened the wrong route.',
                },
              ],
              expectedSignals: ['Confirmation'],
              steps: [
                { stepId: 'checkout-route', action: 'Assert URL route equals', expected: '/checkout' },
                { stepId: 'confirmation', action: 'Submit checkout', expected: 'Confirmation' },
              ],
            },
            enrichment: {
              observationIds: ['scenario-revision-observation'],
              resourceAssumptionIds: [frozenResource.id],
              feasibilityNotes: ['Stable confirmation feasibility'],
            },
            layout: { x: 0, y: 0, sequence: 0 },
          },
          {
            stableScenarioId: 'scenario-b-revised',
            scenarioRevisionId: `scenario-b-revised-${scenarioSuffix}`,
            behavioralIntent: {
              title: scenarioSuffix === 'r1' ? 'Checkout receipt' : 'Checkout receipt and payment audit',
              narrative:
                scenarioSuffix === 'r1'
                  ? 'A shopper receives a receipt.'
                  : 'A shopper receives a receipt with payment audit details.',
              requirementIds: ['REQ-CHECKOUT-1'],
              coverageChecks: [
                {
                  criterionIndex: 0,
                  actionStepIndex: 0,
                  assertionStepIndex: 0,
                  wouldFailIf: 'Checkout opened the wrong route.',
                },
              ],
              expectedSignals: scenarioSuffix === 'r1' ? ['Receipt'] : ['Receipt', 'Payment audit'],
              steps: [
                {
                  stepId: 'checkout-route',
                  action: 'Assert URL route equals',
                  expected: '/checkout',
                },
                {
                  stepId: 'receipt',
                  action: 'Complete checkout',
                  expected: scenarioSuffix === 'r1' ? 'Receipt' : 'Receipt and payment audit',
                },
              ],
            },
            enrichment: {
              observationIds: ['scenario-revision-observation'],
              resourceAssumptionIds: [frozenResource.id],
              feasibilityNotes: [`${scenarioSuffix} feasibility`],
            },
            layout: { x: 100, y: 0, sequence: 1 },
          },
          {
            stableScenarioId: 'scenario-c-enrichment',
            scenarioRevisionId: `scenario-c-enrichment-${scenarioSuffix}`,
            behavioralIntent: {
              title: 'Checkout availability',
              narrative: 'A shopper can reach checkout.',
              requirementIds: ['REQ-CHECKOUT-1'],
              coverageChecks: [
                {
                  criterionIndex: 0,
                  actionStepIndex: 0,
                  assertionStepIndex: 0,
                  wouldFailIf: 'Checkout opened the wrong route.',
                },
              ],
              expectedSignals: ['Checkout page'],
              steps: [{ stepId: 'availability', action: 'Assert URL route equals', expected: '/checkout' }],
            },
            enrichment: {
              observationIds: ['scenario-revision-observation'],
              resourceAssumptionIds: [frozenResource.id],
              feasibilityNotes: [`${scenarioSuffix} availability evidence`],
            },
            layout: { x: 200, y: 0, sequence: 2 },
          },
        ],
      })
      const submitPortfolio = async (
        portfolio: ReturnType<typeof makePortfolio>,
        designer: Awaited<ReturnType<typeof claimQualityJourneyWork>>,
        idempotencyKey: string,
      ) => {
        const portfolioHash = hashScenarioPortfolio(portfolio)
        return submitQualityJourneyScenarioPortfolio(
          {
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            workItemId: designer.workItem.id,
            attemptId: designer.attempt.id,
            leaseId: designer.attempt.leaseId,
            ownerToken: designer.ownerToken,
            idempotencyKey,
            expectedInputHash: designer.assignment.inputHash,
            expectedScopeHash: hash(JSON.parse(designer.workItem.authorizationScopeJson)),
            portfolio,
            result: {
              schemaVersion: 'appraise.quality-journey/v1',
              assignmentId: designer.assignment.assignmentId,
              workItemId: designer.workItem.id,
              attemptId: designer.attempt.id,
              roleContractDigest: designer.assignment.roleDefinition.digest,
              inputHash: designer.assignment.inputHash,
              role: 'TEST_SCENARIO_DESIGNER',
              status: 'COMPLETED',
              outputs: [
                {
                  kind: 'SCENARIO_PORTFOLIO_REVISION',
                  artifactId: portfolio.portfolioId,
                  revisionId: portfolio.portfolioRevisionId,
                  contentHash: portfolioHash,
                },
                ...portfolio.scenarios.map(scenario => ({
                  kind: 'SCENARIO_REVISION' as const,
                  artifactId: scenario.stableScenarioId,
                  revisionId: scenario.scenarioRevisionId,
                  contentHash: hash(scenario),
                })),
              ],
              evidenceReceipts: [],
              assumptions: [],
              blockers: [],
              unresolvedQuestions: [],
              submittedAt: '2026-09-04T00:00:00.000Z',
            },
          },
          client,
        )
      }
      const initialPortfolio = makePortfolio('scenario-revision-r1', 'r1')
      const initialSubmission = await submitPortfolio(initialPortfolio, initialDesigner, 'scenario-revision-submit-r1')
      const initialHash = hashScenarioPortfolio(initialPortfolio)
      const portfolioRef = {
        kind: 'SCENARIO_PORTFOLIO_REVISION' as const,
        artifactId: initialPortfolio.portfolioId,
        revisionId: initialPortfolio.portfolioRevisionId,
        contentHash: initialHash,
      }
      const submittedState = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await publishQualityJourneyScenarioPortfolio(
        {
          schemaVersion: 'appraise.quality-journey/v1',
          commandId: 'scenario-revision-publish-r1',
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          actor: 'RUNNER',
          command: 'PUBLISH_SCENARIO_PORTFOLIO',
          expectedStateHash: submittedState.journey.stateHash,
          idempotencyKey: 'scenario-revision-publish-r1',
          inputArtifactRefs: [portfolioRef],
          payload: { artifactRevisionId: initialPortfolio.portfolioRevisionId, artifactHash: initialHash },
        },
        client,
      )
      const reviewed = await getQualityJourneyScenarioPortfolio(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await commentQualityJourneyScenarioPortfolio(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          portfolioRevisionId: initialPortfolio.portfolioRevisionId,
          scenarioRevisionId: 'scenario-b-revised-r1',
          comment: 'Include payment audit details in the revised scenario.',
          blocking: false,
          actor: 'USER',
          idempotencyKey: 'scenario-revision-comment',
          expectedReviewHash: reviewed.portfolio.reviewHash,
        },
        client,
      )
      const afterComment = await getQualityJourneyScenarioPortfolio(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const decisionState = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await expect(
        decideQualityJourneyScenarios(
          {
            expectedReviewHash: afterComment.portfolio.reviewHash,
            approvedScenarioRevisionIds: ['scenario-a-unchanged-r1', 'scenario-c-enrichment-r1'],
            rejectedScenarioRevisionIds: [],
            command: {
              schemaVersion: 'appraise.quality-journey/v1',
              commandId: 'scenario-revision-partial-decision',
              journeyId: created.journey.journeyId,
              targetProjectId: 'target-analysis-1',
              actor: 'USER',
              command: 'DECIDE_SCENARIOS',
              expectedStateHash: decisionState.journey.stateHash,
              idempotencyKey: 'scenario-revision-partial-decision',
              inputArtifactRefs: [portfolioRef],
              payload: {
                portfolioRevisionId: initialPortfolio.portfolioRevisionId,
                portfolioHash: initialHash,
                approvedScenarioRevisionIds: ['scenario-a-unchanged-r1', 'scenario-c-enrichment-r1'],
                rejectedScenarioRevisionIds: [],
              },
            },
          },
          client,
        ),
      ).resolves.toMatchObject({ outcome: 'PARTIAL' })
      const revisionState = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await requestQualityJourneyScenarioRevision(
        {
          expectedReviewHash: afterComment.portfolio.reviewHash,
          command: {
            schemaVersion: 'appraise.quality-journey/v1',
            commandId: 'scenario-revision-request',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            actor: 'USER',
            command: 'REQUEST_SCENARIO_REVISION',
            expectedStateHash: revisionState.journey.stateHash,
            idempotencyKey: 'scenario-revision-request',
            inputArtifactRefs: [portfolioRef],
            payload: {
              reviewedRevisionId: initialPortfolio.portfolioRevisionId,
              reviewedHash: initialHash,
              feedback: 'Retain the confirmation scenario and revise receipt coverage.',
            },
          },
        },
        client,
      )
      await expect(
        requestQualityJourneyScenarioRevision(
          {
            expectedReviewHash: digest('f'),
            command: {
              schemaVersion: 'appraise.quality-journey/v1',
              commandId: 'scenario-revision-request',
              journeyId: created.journey.journeyId,
              targetProjectId: 'target-analysis-1',
              actor: 'USER',
              command: 'REQUEST_SCENARIO_REVISION',
              expectedStateHash: revisionState.journey.stateHash,
              idempotencyKey: 'scenario-revision-request',
              inputArtifactRefs: [portfolioRef],
              payload: {
                reviewedRevisionId: initialPortfolio.portfolioRevisionId,
                reviewedHash: initialHash,
                feedback: 'Retain the confirmation scenario and revise receipt coverage.',
              },
            },
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await expect(
        client.qualityJourneyScenarioPortfolioRevision.findUniqueOrThrow({
          where: { id: initialSubmission.portfolio.id },
        }),
      ).resolves.toMatchObject({ status: 'REVISION_REQUIRED' })
      const successorDesigner = await claimQualityJourneyWork(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1', role: 'TEST_SCENARIO_DESIGNER' },
        client,
      )
      const successorInputs = successorDesigner.assignment.inputArtifacts
      expect(successorInputs).toEqual(
        expect.arrayContaining([
          portfolioRef,
          {
            kind: 'SCENARIO_REVISION',
            artifactId: 'scenario-a-unchanged',
            revisionId: 'scenario-a-unchanged-r1',
            contentHash: hash(initialPortfolio.scenarios[0]),
          },
          {
            kind: 'SCENARIO_REVISION_FEEDBACK',
            artifactId: 'scenario-revision-feedback:scenario-revision-request',
            revisionId: initialPortfolio.portfolioRevisionId,
            contentHash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
          },
        ]),
      )
      const feedbackReference = successorInputs.find(input => input.kind === 'SCENARIO_REVISION_FEEDBACK')
      if (!feedbackReference) throw new Error('Successor assignment omitted revision feedback.')
      const feedback = await client.qualityJourneyArtifact.findFirstOrThrow({
        where: {
          journeyId: created.journey.journeyId,
          kind: feedbackReference.kind,
          artifactId: feedbackReference.artifactId,
          revisionId: feedbackReference.revisionId,
          contentHash: feedbackReference.contentHash,
        },
      })
      expect(JSON.parse(feedback.artifactJson)).toMatchObject({
        feedback: 'Retain the confirmation scenario and revise receipt coverage.',
        decisions: [
          { scenarioRevisionId: 'scenario-a-unchanged-r1', decision: 'APPROVED' },
          { scenarioRevisionId: 'scenario-c-enrichment-r1', decision: 'APPROVED' },
        ],
        comments: [
          {
            scenarioRevisionId: 'scenario-b-revised-r1',
            comment: 'Include payment audit details in the revised scenario.',
          },
        ],
      })
      registerStartedAnalyzerAdapter(successorDesigner.attempt.id, 'scenario-revision-successor-designer')
      await dispatchQualityJourneyWork(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: successorDesigner.workItem.id,
          leaseId: successorDesigner.attempt.leaseId,
          ownerToken: successorDesigner.ownerToken,
        },
        client,
      )
      const successorDraft = makePortfolio('scenario-revision-r2', 'r2', initialPortfolio.portfolioRevisionId)
      const successorPortfolio = {
        ...successorDraft,
        scenarios: successorDraft.scenarios.filter(scenario => scenario.stableScenarioId !== 'scenario-b-revised'),
      }
      await expect(
        submitPortfolio(
          { ...successorPortfolio, portfolioId: 'foreign-successor-portfolio' },
          successorDesigner,
          'bad-successor-id',
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      const successorSubmission = await submitPortfolio(
        successorPortfolio,
        successorDesigner,
        'scenario-revision-submit-r2',
      )
      expect(successorSubmission).toMatchObject({ replayed: false })
      const successorDecisions = await client.qualityJourneyScenarioDecision.findMany({
        where: { portfolioRevisionId: successorSubmission.portfolio.id },
        orderBy: { scenarioRevisionId: 'asc' },
      })
      expect(successorDecisions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            scenarioRevisionId: 'scenario-a-unchanged-r2',
            decision: 'APPROVED',
            actor: 'SYSTEM',
          }),
        ]),
      )
      expect(successorDecisions).toHaveLength(1)
      const successorState = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const successorHash = hashScenarioPortfolio(successorPortfolio)
      await expect(
        publishQualityJourneyScenarioPortfolio(
          {
            schemaVersion: 'appraise.quality-journey/v1',
            commandId: 'scenario-revision-publish-r2',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            actor: 'RUNNER',
            command: 'PUBLISH_SCENARIO_PORTFOLIO',
            expectedStateHash: successorState.journey.stateHash,
            idempotencyKey: 'scenario-revision-publish-r2',
            inputArtifactRefs: [
              {
                kind: 'SCENARIO_PORTFOLIO_REVISION',
                artifactId: successorPortfolio.portfolioId,
                revisionId: successorPortfolio.portfolioRevisionId,
                contentHash: successorHash,
              },
            ],
            payload: { artifactRevisionId: successorPortfolio.portfolioRevisionId, artifactHash: successorHash },
          },
          client,
        ),
      ).resolves.toMatchObject({ successorStage: 'SCENARIO_REVIEW' })
      const successorReview = await getQualityJourneyScenarioPortfolio(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const successorDecisionState = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await expect(
        decideQualityJourneyScenarios(
          {
            expectedReviewHash: afterComment.portfolio.reviewHash,
            approvedScenarioRevisionIds: ['scenario-c-enrichment-r1'],
            rejectedScenarioRevisionIds: [],
            command: {
              schemaVersion: 'appraise.quality-journey/v1',
              commandId: 'scenario-revision-stale-r1-decision',
              journeyId: created.journey.journeyId,
              targetProjectId: 'target-analysis-1',
              actor: 'USER',
              command: 'DECIDE_SCENARIOS',
              expectedStateHash: successorDecisionState.journey.stateHash,
              idempotencyKey: 'scenario-revision-stale-r1-decision',
              inputArtifactRefs: [portfolioRef],
              payload: {
                portfolioRevisionId: initialPortfolio.portfolioRevisionId,
                portfolioHash: initialHash,
                approvedScenarioRevisionIds: ['scenario-c-enrichment-r1'],
                rejectedScenarioRevisionIds: [],
              },
            },
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await expect(
        decideQualityJourneyScenarios(
          {
            expectedReviewHash: successorReview.portfolio.reviewHash,
            approvedScenarioRevisionIds: ['scenario-c-enrichment-r2'],
            rejectedScenarioRevisionIds: [],
            command: {
              schemaVersion: 'appraise.quality-journey/v1',
              commandId: 'scenario-revision-decide-r2',
              journeyId: created.journey.journeyId,
              targetProjectId: 'target-analysis-1',
              actor: 'USER',
              command: 'DECIDE_SCENARIOS',
              expectedStateHash: successorDecisionState.journey.stateHash,
              idempotencyKey: 'scenario-revision-decide-r2',
              inputArtifactRefs: [
                {
                  kind: 'SCENARIO_PORTFOLIO_REVISION',
                  artifactId: successorPortfolio.portfolioId,
                  revisionId: successorPortfolio.portfolioRevisionId,
                  contentHash: successorHash,
                },
              ],
              payload: {
                portfolioRevisionId: successorPortfolio.portfolioRevisionId,
                portfolioHash: successorHash,
                approvedScenarioRevisionIds: ['scenario-c-enrichment-r2'],
                rejectedScenarioRevisionIds: [],
              },
            },
          },
          client,
        ),
      ).resolves.toMatchObject({ successorStage: 'AUTOMATION' })
    } finally {
      await client.$disconnect()
    }
  }, 60_000)

  it('keeps each analysis-question answer lineage to one current head', async () => {
    const client = await fixture()
    try {
      const { created, claim } = await readyAnalyzer(client)
      const first = await submitQualityJourneyAnalysisSuccessor(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: claim.workItem.id,
          attemptId: claim.attempt.id,
          leaseId: claim.attempt.leaseId,
          ownerToken: claim.ownerToken,
          idempotencyKey: 'answer-head-submit-first',
          charter: charter(
            created.journey.journeyId,
            created.journey.activeCycleId,
            created.journey.activeRevisionIds.journey,
            'answer-head-first',
          ),
        },
        client,
      )
      const answer = (answerId: string, correctionOfAnswerId?: string) => ({
        idempotencyKey: `answer-head-${answerId}`,
        answer: {
          schemaVersion: 'appraise.quality-journey/v1' as const,
          answerId,
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          analysisRevisionId: first.analysisRevision.id,
          questionId: 'question-payment',
          answer: `Answer ${answerId}.`,
          actor: 'USER' as const,
          ...(correctionOfAnswerId ? { correctionOfAnswerId } : {}),
        },
      })
      await answerQualityJourneyAnalysisQuestion(answer('answer-head-1'), client)
      await expect(answerQualityJourneyAnalysisQuestion(answer('answer-head-root-2'), client)).rejects.toMatchObject({
        code: 'CONFLICT',
      })
      await answerQualityJourneyAnalysisQuestion(answer('answer-head-2', 'answer-head-1'), client)
      await expect(
        answerQualityJourneyAnalysisQuestion(answer('answer-head-branch', 'answer-head-1'), client),
      ).rejects.toMatchObject({
        code: 'CONFLICT',
      })

      const reviewed = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const charterRef = {
        kind: 'ANALYSIS_CHARTER_REVISION' as const,
        artifactId: 'analysis-charter-answer-head-first',
        revisionId: 'analysis-revision-answer-head-first',
        contentHash: first.analysisRevision.contentHash,
      }
      await publishQualityJourneyAnalysis(
        {
          schemaVersion: 'appraise.quality-journey/v1',
          commandId: 'answer-head-publish',
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          actor: 'RUNNER',
          command: 'PUBLISH_ANALYSIS',
          expectedStateHash: reviewed.journey.stateHash,
          idempotencyKey: 'answer-head-publish',
          inputArtifactRefs: [charterRef],
          payload: { artifactRevisionId: first.analysisRevision.id, artifactHash: first.analysisRevision.contentHash },
        },
        client,
      )
      const published = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await requestQualityJourneyAnalysisRevision(
        {
          expectedReviewHash: published.journey.analysisReviewHash,
          command: {
            schemaVersion: 'appraise.quality-journey/v1',
            commandId: 'answer-head-revision-request',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            actor: 'USER',
            command: 'REQUEST_ANALYSIS_REVISION',
            expectedStateHash: published.journey.stateHash,
            idempotencyKey: 'answer-head-revision-request',
            inputArtifactRefs: [charterRef],
            payload: {
              reviewedRevisionId: first.analysisRevision.id,
              reviewedHash: first.analysisRevision.contentHash,
              feedback: 'Carry the corrected answer forward.',
            },
          },
        },
        client,
      )
      await expect(
        answerQualityJourneyAnalysisQuestion(answer('answer-head-frozen', 'answer-head-2'), client),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      const successorClaim = await claimQualityJourneyWork(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1', role: 'REQUIREMENT_ANALYZER' },
        client,
      )
      registerStartedAnalyzerAdapter(successorClaim.attempt.id, 'answer-head-successor-adapter')
      await dispatchQualityJourneyWork(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: successorClaim.workItem.id,
          leaseId: successorClaim.attempt.leaseId,
          ownerToken: successorClaim.ownerToken,
        },
        client,
      )
      const successorInput = {
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        workItemId: successorClaim.workItem.id,
        attemptId: successorClaim.attempt.id,
        leaseId: successorClaim.attempt.leaseId,
        ownerToken: successorClaim.ownerToken,
        idempotencyKey: 'answer-head-successor',
        predecessorAnalysisRevisionId: first.analysisRevision.id,
      }
      await expect(
        submitQualityJourneyAnalysisSuccessor(
          {
            ...successorInput,
            charter: {
              ...charter(
                created.journey.journeyId,
                created.journey.activeCycleId,
                created.journey.activeRevisionIds.journey,
                'answer-head-historical',
              ),
              questions: [],
              resolvedQuestionAnswerIds: ['answer-head-1'],
            },
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      const successor = await submitQualityJourneyAnalysisSuccessor(
        {
          ...successorInput,
          charter: {
            ...charter(
              created.journey.journeyId,
              created.journey.activeCycleId,
              created.journey.activeRevisionIds.journey,
              'answer-head-current',
            ),
            questions: [
              {
                questionId: 'question-shipping',
                prompt: 'Which shipping method is in scope?',
                required: true,
                rationale: 'The successor charter must bound shipping coverage.',
              },
            ],
            resolvedQuestionAnswerIds: ['answer-head-2'],
          },
        },
        client,
      )
      await expect(
        answerQualityJourneyAnalysisQuestion(
          {
            idempotencyKey: 'answer-head-successor-question',
            answer: {
              schemaVersion: 'appraise.quality-journey/v1',
              answerId: 'answer-head-successor-question',
              journeyId: created.journey.journeyId,
              targetProjectId: 'target-analysis-1',
              analysisRevisionId: successor.analysisRevision.id,
              questionId: 'question-shipping',
              answer: 'Standard shipping.',
              actor: 'USER',
            },
          },
          client,
        ),
      ).resolves.toMatchObject({ replayed: false })
    } finally {
      await client.$disconnect()
    }
  }, 60_000)

  it('rolls back immutable analysis control rows when assigned-work completion cannot commit', async () => {
    const client = await fixture()
    try {
      const { created, claim } = await readyAnalyzer(client)
      await client.$executeRawUnsafe(`
        CREATE TRIGGER "QualityJourneyWorkItem_force_analysis_rollback"
        BEFORE UPDATE OF "status" ON "QualityJourneyWorkItem"
        WHEN NEW."status" = 'COMPLETED'
        BEGIN SELECT RAISE(ABORT, 'forced analysis completion rollback'); END;
      `)
      await expect(
        submitQualityJourneyAnalysisSuccessor(
          {
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            workItemId: claim.workItem.id,
            attemptId: claim.attempt.id,
            leaseId: claim.attempt.leaseId,
            ownerToken: claim.ownerToken,
            idempotencyKey: 'analysis-rollback',
            charter: charter(
              created.journey.journeyId,
              created.journey.activeCycleId,
              created.journey.activeRevisionIds.journey,
              'rollback',
            ),
          },
          client,
        ),
      ).rejects.toThrow()
      expect(await client.qualityJourneyAnalysisRevision.count()).toBe(0)
      expect(await client.qualityJourneyAnalysisQuestion.count()).toBe(0)
      expect(await client.qualityJourneyArtifact.count({ where: { kind: { startsWith: 'ANALYSIS_' } } })).toBe(0)
    } finally {
      await client.$disconnect()
    }
  }, 60_000)

  it('replays the original publication after a correction but fails closed against its stale review identity', async () => {
    const client = await fixture()
    try {
      const { created, claim } = await readyAnalyzer(client)
      const submitted = await submitQualityJourneyAnalysisSuccessor(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: claim.workItem.id,
          attemptId: claim.attempt.id,
          leaseId: claim.attempt.leaseId,
          ownerToken: claim.ownerToken,
          idempotencyKey: 'analysis-review-hash-submit',
          charter: charter(
            created.journey.journeyId,
            created.journey.activeCycleId,
            created.journey.activeRevisionIds.journey,
            'review-hash',
          ),
        },
        client,
      )
      await answerQualityJourneyAnalysisQuestion(
        {
          idempotencyKey: 'analysis-review-hash-answer',
          answer: {
            schemaVersion: 'appraise.quality-journey/v1',
            answerId: 'analysis-review-hash-answer',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            analysisRevisionId: 'analysis-revision-review-hash',
            questionId: 'question-payment',
            answer: 'Card payment.',
            actor: 'USER',
          },
        },
        client,
      )
      const answered = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const charterRef = {
        kind: 'ANALYSIS_CHARTER_REVISION',
        artifactId: 'analysis-charter-review-hash',
        revisionId: 'analysis-revision-review-hash',
        contentHash: submitted.analysisRevision.contentHash,
      }
      const publish = {
        schemaVersion: 'appraise.quality-journey/v1',
        commandId: 'analysis-review-hash-publish',
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        actor: 'RUNNER',
        command: 'PUBLISH_ANALYSIS',
        expectedStateHash: answered.journey.stateHash,
        idempotencyKey: 'analysis-review-hash-publish',
        inputArtifactRefs: [charterRef],
        payload: {
          artifactRevisionId: 'analysis-revision-review-hash',
          artifactHash: submitted.analysisRevision.contentHash,
        },
      }
      const published = await publishQualityJourneyAnalysis(publish, client)
      if (
        !('publication' in published) ||
        !published.publication ||
        typeof published.publication !== 'object' ||
        !('reviewHash' in published.publication) ||
        typeof published.publication.reviewHash !== 'string'
      )
        throw new Error('Expected a persisted analysis publication.')
      const publishedReviewHash = published.publication.reviewHash
      const review = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await answerQualityJourneyAnalysisQuestion(
        {
          idempotencyKey: 'analysis-review-hash-correction',
          answer: {
            schemaVersion: 'appraise.quality-journey/v1',
            answerId: 'analysis-review-hash-correction',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            analysisRevisionId: 'analysis-revision-review-hash',
            questionId: 'question-payment',
            answer: 'Wallet payment.',
            actor: 'USER',
            correctionOfAnswerId: 'analysis-review-hash-answer',
          },
        },
        client,
      )
      const corrected = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      expect(corrected.journey.stateHash).not.toBe(review.journey.stateHash)
      expect(corrected.journey.analysisReviewHash).not.toBe(review.journey.analysisReviewHash)
      expect(corrected.journey.activeRevisionIds).not.toHaveProperty('analysisReview')
      const replay = await publishQualityJourneyAnalysis(publish, client)
      expect(replay).toMatchObject({
        outcome: 'COMMITTED',
        replayed: true,
        publication: { reviewHash: publishedReviewHash },
      })
      await expect(
        publishQualityJourneyAnalysis({ ...publish, commandId: 'analysis-review-hash-publish-changed' }, client),
      ).resolves.toMatchObject({ outcome: 'CONFLICT', code: 'IDEMPOTENCY_KEY_REUSED' })
      await expect(
        decideQualityJourneyAnalysis(
          {
            schemaVersion: 'appraise.quality-journey/v1',
            commandId: 'analysis-review-hash-decide',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            actor: 'USER',
            command: 'DECIDE_ANALYSIS',
            expectedStateHash: corrected.journey.stateHash,
            idempotencyKey: 'analysis-review-hash-decide',
            inputArtifactRefs: [charterRef],
            payload: {
              revisionId: 'analysis-revision-review-hash',
              contentHash: submitted.analysisRevision.contentHash,
              decision: 'APPROVED',
            },
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      await expect(
        requestQualityJourneyAnalysisRevision(
          {
            expectedReviewHash: corrected.journey.analysisReviewHash,
            command: {
              schemaVersion: 'appraise.quality-journey/v1',
              commandId: 'analysis-review-hash-revision-request',
              journeyId: created.journey.journeyId,
              targetProjectId: 'target-analysis-1',
              actor: 'USER',
              command: 'REQUEST_ANALYSIS_REVISION',
              expectedStateHash: corrected.journey.stateHash,
              idempotencyKey: 'analysis-review-hash-revision-request',
              inputArtifactRefs: [charterRef],
              payload: {
                reviewedRevisionId: 'analysis-revision-review-hash',
                reviewedHash: submitted.analysisRevision.contentHash,
                feedback: 'Update payment scope after the corrected answer.',
              },
            },
          },
          client,
        ),
      ).resolves.toMatchObject({ outcome: 'COMMITTED', successorStage: 'ANALYSIS' })
    } finally {
      await client.$disconnect()
    }
  }, 60_000)

  it('rejects stale exact publication identity without adding a publication record', async () => {
    const client = await fixture()
    try {
      const { created, claim } = await readyAnalyzer(client)
      const submitted = await submitQualityJourneyAnalysisSuccessor(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: claim.workItem.id,
          attemptId: claim.attempt.id,
          leaseId: claim.attempt.leaseId,
          ownerToken: claim.ownerToken,
          idempotencyKey: 'analysis-submit-2',
          charter: charter(
            created.journey.journeyId,
            created.journey.activeCycleId,
            created.journey.activeRevisionIds.journey,
            '2',
          ),
        },
        client,
      )
      const state = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await expect(
        publishQualityJourneyAnalysis(
          {
            schemaVersion: 'appraise.quality-journey/v1',
            commandId: 'publish-analysis-stale',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            actor: 'RUNNER',
            command: 'PUBLISH_ANALYSIS',
            expectedStateHash: state.journey.stateHash,
            idempotencyKey: 'publish-analysis-stale',
            inputArtifactRefs: [
              {
                kind: 'ANALYSIS_CHARTER_REVISION',
                artifactId: 'analysis-charter-2',
                revisionId: 'analysis-revision-2',
                contentHash: digest('e'),
              },
            ],
            payload: { artifactRevisionId: 'analysis-revision-2', artifactHash: digest('e') },
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
      expect(
        await client.qualityJourneyAnalysisPublication.count({ where: { journeyId: created.journey.journeyId } }),
      ).toBe(0)
      expect(
        await client.qualityJourneyArtifact.count({ where: { journeyId: created.journey.journeyId } }),
      ).toBeGreaterThan(0)
      expect(submitted.analysisRevision.contentHash).not.toBe(digest('e'))
    } finally {
      await client.$disconnect()
    }
  }, 60_000)

  it('rejects an old published revision after an Analyzer successor becomes active', async () => {
    const client = await fixture()
    try {
      const { created, claim } = await readyAnalyzer(client)
      const first = await submitQualityJourneyAnalysisSuccessor(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: claim.workItem.id,
          attemptId: claim.attempt.id,
          leaseId: claim.attempt.leaseId,
          ownerToken: claim.ownerToken,
          idempotencyKey: 'analysis-successor-first',
          charter: charter(
            created.journey.journeyId,
            created.journey.activeCycleId,
            created.journey.activeRevisionIds.journey,
            'first',
          ),
        },
        client,
      )
      const firstAnswer = await answerQualityJourneyAnalysisQuestion(
        {
          idempotencyKey: 'analysis-successor-answer',
          answer: {
            schemaVersion: 'appraise.quality-journey/v1',
            answerId: 'analysis-successor-answer',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            analysisRevisionId: 'analysis-revision-first',
            questionId: 'question-payment',
            answer: 'Card payment.',
            actor: 'USER',
          },
        },
        client,
      )
      const afterAnswer = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const firstRef = {
        kind: 'ANALYSIS_CHARTER_REVISION',
        artifactId: 'analysis-charter-first',
        revisionId: 'analysis-revision-first',
        contentHash: first.analysisRevision.contentHash,
      }
      await publishQualityJourneyAnalysis(
        {
          schemaVersion: 'appraise.quality-journey/v1',
          commandId: 'analysis-successor-publish-first',
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          actor: 'RUNNER',
          command: 'PUBLISH_ANALYSIS',
          expectedStateHash: afterAnswer.journey.stateHash,
          idempotencyKey: 'analysis-successor-publish-first',
          inputArtifactRefs: [firstRef],
          payload: { artifactRevisionId: 'analysis-revision-first', artifactHash: first.analysisRevision.contentHash },
        },
        client,
      )
      const firstReview = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const firstRevisionRequest = {
        schemaVersion: 'appraise.quality-journey/v1',
        commandId: 'analysis-successor-request',
        journeyId: created.journey.journeyId,
        targetProjectId: 'target-analysis-1',
        actor: 'USER',
        command: 'REQUEST_ANALYSIS_REVISION',
        expectedStateHash: firstReview.journey.stateHash,
        idempotencyKey: 'analysis-successor-request',
        inputArtifactRefs: [firstRef],
        payload: {
          reviewedRevisionId: 'analysis-revision-first',
          reviewedHash: first.analysisRevision.contentHash,
          feedback: 'Clarify the outcome.',
        },
      } as const
      await requestQualityJourneyAnalysisRevision(
        { command: firstRevisionRequest, expectedReviewHash: firstReview.journey.analysisReviewHash },
        client,
      )
      await expect(
        requestQualityJourneyAnalysisRevision(
          { command: firstRevisionRequest, expectedReviewHash: firstReview.journey.analysisReviewHash },
          client,
        ),
      ).resolves.toMatchObject({
        outcome: 'COMMITTED',
        replayed: true,
      })
      await expect(
        requestQualityJourneyAnalysisRevision(
          {
            command: {
              ...firstRevisionRequest,
              commandId: 'analysis-successor-request-changed',
              payload: { ...firstRevisionRequest.payload, feedback: 'Different hidden context.' },
            },
            expectedReviewHash: firstReview.journey.analysisReviewHash,
          },
          client,
        ),
      ).resolves.toMatchObject({ outcome: 'CONFLICT', code: 'IDEMPOTENCY_KEY_REUSED' })
      const successorClaim = await claimQualityJourneyWork(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1', role: 'REQUIREMENT_ANALYZER' },
        client,
      )
      const predecessor = await getQualityJourneyAnalysis(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const predecessorRevision = predecessor.revisions[0]!
      const predecessorQuestion = predecessorRevision.questions[0]!
      const predecessorAnswer = predecessorQuestion.answers[0]!
      const feedbackArtifact = await client.qualityJourneyArtifact.findFirstOrThrow({
        where: {
          journeyId: created.journey.journeyId,
          kind: 'ANALYSIS_REVISION_FEEDBACK',
          revisionId: 'analysis-revision-first',
        },
      })
      expect(JSON.parse(feedbackArtifact.artifactJson)).toMatchObject({ feedback: 'Clarify the outcome.' })
      expect(
        await client.qualityJourneyArtifact.count({
          where: { journeyId: created.journey.journeyId, kind: 'ANALYSIS_REVISION_FEEDBACK' },
        }),
      ).toBe(1)
      expect(successorClaim.assignment.inputArtifacts).toEqual(
        expect.arrayContaining([
          {
            kind: predecessorRevision.artifact.kind,
            artifactId: predecessorRevision.artifact.artifactId,
            revisionId: predecessorRevision.artifact.revisionId,
            contentHash: predecessorRevision.artifact.contentHash,
          },
          {
            kind: predecessorQuestion.artifact.kind,
            artifactId: predecessorQuestion.artifact.artifactId,
            revisionId: predecessorQuestion.artifact.revisionId,
            contentHash: predecessorQuestion.artifact.contentHash,
          },
          {
            kind: predecessorAnswer.artifact.kind,
            artifactId: predecessorAnswer.artifact.artifactId,
            contentHash: predecessorAnswer.artifact.contentHash,
          },
          {
            kind: 'ANALYSIS_REVISION_FEEDBACK',
            artifactId: feedbackArtifact.artifactId,
            revisionId: 'analysis-revision-first',
            contentHash: feedbackArtifact.contentHash,
          },
        ]),
      )
      expect(JSON.stringify(successorClaim.assignment.inputArtifacts)).not.toContain(predecessorQuestion.id)
      expect(JSON.stringify(successorClaim.assignment.inputArtifacts)).not.toContain(predecessorAnswer.id)
      const originalAuthorization = await client.qualityJourneyWorkAuthorization.findFirstOrThrow({
        where: { workItemId: successorClaim.workItem.id, supersedesAuthorizationId: null },
      })
      const reauthorization = await client.qualityJourneyWorkAuthorization.findFirstOrThrow({
        where: { supersedesAuthorizationId: originalAuthorization.id },
      })
      expect(reauthorization.authorizationJson).not.toBe(originalAuthorization.authorizationJson)
      expect(JSON.parse(reauthorization.authorizationJson).inputArtifacts).toEqual(
        successorClaim.assignment.inputArtifacts,
      )
      expect(JSON.parse(reauthorization.authorizationJson).roleDefinition.version).toBe(
        qualityJourneyRoleRegistryVersion,
      )
      registerAgentFactoryProviderAdapter({
        adapterId: 'analysis-successor-adapter',
        supports: request => request.attemptId === successorClaim.attempt.id,
        dispatch: async request => ({
          schemaVersion: 'appraise.quality-journey/v1',
          outcome: 'STARTED',
          spawnReceiptId: `receipt-${request.attemptId}`,
          assignmentId: request.assignmentId,
          workItemId: request.workItemId,
          attemptId: request.attemptId,
          roleDefinitionDigest: request.roleDefinitionDigest,
          capabilityProfileDigest: request.capabilityProfileDigest,
          effectiveWorker: {
            modelId: 'provider-selected',
            reasoningLevel: 'HIGH',
            latencyPreference: 'DELIBERATE',
            toolIds: request.scope.permittedTools,
          },
          boundaries: request.requiredBoundaries.map(boundary => ({
            boundary: boundary.boundary,
            requested: boundary.allowedValues,
            effective: boundary.allowedValues,
            status: 'VERIFIED',
            evidence: [digest('f')],
          })),
          startedAt: '2026-09-01T00:00:00.000Z',
        }),
      })
      await dispatchQualityJourneyWork(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: successorClaim.workItem.id,
          leaseId: successorClaim.attempt.leaseId,
          ownerToken: successorClaim.ownerToken,
        },
        client,
      )
      const secondCharter = {
        ...charter(
          created.journey.journeyId,
          created.journey.activeCycleId,
          created.journey.activeRevisionIds.journey,
          'second',
        ),
        questions: [],
        resolvedQuestionAnswerIds: [firstAnswer.answer.answerId],
      }
      const second = await submitQualityJourneyAnalysisSuccessor(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: successorClaim.workItem.id,
          attemptId: successorClaim.attempt.id,
          leaseId: successorClaim.attempt.leaseId,
          ownerToken: successorClaim.ownerToken,
          idempotencyKey: 'analysis-successor-second',
          predecessorAnalysisRevisionId: first.analysisRevision.id,
          charter: secondCharter,
        },
        client,
      )
      const secondDraft = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const secondRef = {
        kind: 'ANALYSIS_CHARTER_REVISION',
        artifactId: 'analysis-charter-second',
        revisionId: 'analysis-revision-second',
        contentHash: second.analysisRevision.contentHash,
      }
      await publishQualityJourneyAnalysis(
        {
          schemaVersion: 'appraise.quality-journey/v1',
          commandId: 'analysis-successor-publish-second',
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          actor: 'RUNNER',
          command: 'PUBLISH_ANALYSIS',
          expectedStateHash: secondDraft.journey.stateHash,
          idempotencyKey: 'analysis-successor-publish-second',
          inputArtifactRefs: [secondRef],
          payload: {
            artifactRevisionId: 'analysis-revision-second',
            artifactHash: second.analysisRevision.contentHash,
          },
        },
        client,
      )
      const secondReview = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await requestQualityJourneyAnalysisRevision(
        {
          command: {
            schemaVersion: 'appraise.quality-journey/v1',
            commandId: 'analysis-successor-request-second',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            actor: 'USER',
            command: 'REQUEST_ANALYSIS_REVISION',
            expectedStateHash: secondReview.journey.stateHash,
            idempotencyKey: 'analysis-successor-request-second',
            inputArtifactRefs: [secondRef],
            payload: {
              reviewedRevisionId: 'analysis-revision-second',
              reviewedHash: second.analysisRevision.contentHash,
              feedback: 'Clarify the next outcome.',
            },
          },
          expectedReviewHash: secondReview.journey.analysisReviewHash,
        },
        client,
      )
      const thirdClaim = await claimQualityJourneyWork(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1', role: 'REQUIREMENT_ANALYZER' },
        client,
      )
      registerStartedAnalyzerAdapter(thirdClaim.attempt.id, 'analysis-third-adapter')
      await dispatchQualityJourneyWork(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: thirdClaim.workItem.id,
          leaseId: thirdClaim.attempt.leaseId,
          ownerToken: thirdClaim.ownerToken,
        },
        client,
      )
      const third = await submitQualityJourneyAnalysisSuccessor(
        {
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          workItemId: thirdClaim.workItem.id,
          attemptId: thirdClaim.attempt.id,
          leaseId: thirdClaim.attempt.leaseId,
          ownerToken: thirdClaim.ownerToken,
          idempotencyKey: 'analysis-successor-third',
          predecessorAnalysisRevisionId: second.analysisRevision.id,
          charter: {
            ...charter(
              created.journey.journeyId,
              created.journey.activeCycleId,
              created.journey.activeRevisionIds.journey,
              'third',
            ),
            questions: [],
          },
        },
        client,
      )
      const thirdDraft = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      const thirdRef = {
        kind: 'ANALYSIS_CHARTER_REVISION',
        artifactId: 'analysis-charter-third',
        revisionId: 'analysis-revision-third',
        contentHash: third.analysisRevision.contentHash,
      }
      await publishQualityJourneyAnalysis(
        {
          schemaVersion: 'appraise.quality-journey/v1',
          commandId: 'analysis-successor-publish-third',
          journeyId: created.journey.journeyId,
          targetProjectId: 'target-analysis-1',
          actor: 'RUNNER',
          command: 'PUBLISH_ANALYSIS',
          expectedStateHash: thirdDraft.journey.stateHash,
          idempotencyKey: 'analysis-successor-publish-third',
          inputArtifactRefs: [thirdRef],
          payload: { artifactRevisionId: 'analysis-revision-third', artifactHash: third.analysisRevision.contentHash },
        },
        client,
      )
      const thirdReview = await getQualityJourney(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1' },
        client,
      )
      await requestQualityJourneyAnalysisRevision(
        {
          command: {
            schemaVersion: 'appraise.quality-journey/v1',
            commandId: 'analysis-successor-request-third',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            actor: 'USER',
            command: 'REQUEST_ANALYSIS_REVISION',
            expectedStateHash: thirdReview.journey.stateHash,
            idempotencyKey: 'analysis-successor-request-third',
            inputArtifactRefs: [thirdRef],
            payload: {
              reviewedRevisionId: 'analysis-revision-third',
              reviewedHash: third.analysisRevision.contentHash,
              feedback: 'One more authorized revision.',
            },
          },
          expectedReviewHash: thirdReview.journey.analysisReviewHash,
        },
        client,
      )
      const fourthClaim = await claimQualityJourneyWork(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1', role: 'REQUIREMENT_ANALYZER' },
        client,
      )
      expect(fourthClaim.attempt.attempt).toBeGreaterThan(3)
      const fourthAuthorization = await client.qualityJourneyWorkAuthorization.findUniqueOrThrow({
        where: { id: fourthClaim.attempt.authorizationId! },
      })
      expect(await client.qualityJourneyWorkAttempt.count({ where: { authorizationId: fourthAuthorization.id } })).toBe(
        1,
      )
      const expireFourthAuthorizationAttempt = async (attemptId: string) => {
        await client.qualityJourneyWorkAttempt.update({
          where: { id: attemptId },
          data: { leaseExpiresAt: new Date('2020-01-01T00:00:00.000Z') },
        })
        await resumeQualityJourney(
          {
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            now: new Date('2026-09-02'),
          },
          client,
        )
      }
      await expireFourthAuthorizationAttempt(fourthClaim.attempt.id)
      const fifthClaim = await claimQualityJourneyWork(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1', role: 'REQUIREMENT_ANALYZER' },
        client,
      )
      await expireFourthAuthorizationAttempt(fifthClaim.attempt.id)
      const sixthClaim = await claimQualityJourneyWork(
        { journeyId: created.journey.journeyId, targetProjectId: 'target-analysis-1', role: 'REQUIREMENT_ANALYZER' },
        client,
      )
      await expireFourthAuthorizationAttempt(sixthClaim.attempt.id)
      const budgetBlocker = await client.qualityJourneyBlocker.findFirstOrThrow({
        where: { journeyId: created.journey.journeyId, reasonCode: 'ATTEMPT_BUDGET_EXHAUSTED' },
      })
      expect(JSON.parse(budgetBlocker.evidenceJson)).toMatchObject({
        authorizationId: fourthAuthorization.id,
        authorizationAttemptCount: 3,
        attemptSequence: sixthClaim.attempt.attempt,
        maxAttempts: 3,
      })
      await expect(
        decideQualityJourneyAnalysis(
          {
            schemaVersion: 'appraise.quality-journey/v1',
            commandId: 'analysis-successor-decide-old',
            journeyId: created.journey.journeyId,
            targetProjectId: 'target-analysis-1',
            actor: 'USER',
            command: 'DECIDE_ANALYSIS',
            expectedStateHash: secondReview.journey.stateHash,
            idempotencyKey: 'analysis-successor-decide-old',
            inputArtifactRefs: [firstRef],
            payload: {
              revisionId: 'analysis-revision-first',
              contentHash: first.analysisRevision.contentHash,
              decision: 'APPROVED',
            },
          },
          client,
        ),
      ).rejects.toMatchObject({ code: 'CONFLICT' })
    } finally {
      await client.$disconnect()
    }
  }, 60_000)
})

// Authored for exact-artifact offline execution review. This is canonical service
// acceptance only: no provider process/intent, synthetic TERMINAL or native claim.
