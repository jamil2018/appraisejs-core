import { endedRequestMarker } from './app-managed-ended-request'
import { DesignFieldError } from './journey-design-gates'
import { announceJourneyOutcome, announceJourneyWork } from './journey-agent-narration'
import { designOutcome, preparationOutcome } from '@/lib/quality-journey/agent-narration'
import { logManagedJourney } from './app-managed-journey-log'
import { z } from 'zod'
import { hashCanonical } from '@/lib/quality-journey/analysis-contracts'
import type { PrismaClient } from '@prisma/client'
import { parseManagedWorkerPreferences } from '@/lib/quality-journey/managed-worker-preferences'
import prisma from '@/config/db-config'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { observeManagedAnalysisCleanup } from '@/lib/quality-journey/codex-app-server/managed-analysis-sender'
import { ServiceError } from '@/services/shared/errors'
import {
  assertManagedJourneyRequest,
  assertManagedProviderAtReservation,
  bindManagedJourneySender,
  journeyRoleSession,
  managedJourneyProvider,
  managedJourneyProviderEnabled,
} from './app-managed-provider-sender'
import { appManagedAnalysisCredential } from './app-managed-analysis-credential'
import {
  appManagedScenarioAutomationNativeOutputSchema,
  type AppManagedScenarioAutomationRole,
} from './app-managed-scenario-automation-contract'
import { ManagedPreparationOutputError } from './app-managed-scenario-automation-native-schema'
import { prepareAppManagedScenarioAutomationTask } from './app-managed-scenario-automation-task'
import { assertCurrentCoordinatorSession, readScopedQualityJourney } from './quality-journey-coordinator-session'
import { readInternalWorkerAuthority } from './quality-journey-internal-worker-authority'
import { withAppManagedWorker, type AppManagedWorkerReservation } from './app-managed-worker-pool'
import { ManagedScenarioCoverageError } from './managed-scenario-coverage'
import { requestQualityJourneyRejectedDesignerReplacement } from './quality-journey-designer-replacement'
import {
  publishQualityJourneyScenarioPortfolio,
  startQualityJourneyScenarioDesign,
} from './quality-journey-scenario-service'

type Input = {
  journeyId: string
  targetProjectId: string
  expectedStateHash: string
  role: AppManagedScenarioAutomationRole
}
function conflict(message: string): never {
  throw new ServiceError(message, 'CONFLICT')
}

function canonicalPreparationRejection(current: ServiceError) {
  return {
    kind: 'CANONICAL',
    code: current.code,
    ...(current.message === 'Automation changed the approved scenario steps.' && current.details?.approvedStepMismatch
      ? { approvedStepMismatch: current.details.approvedStepMismatch }
      : {}),
    message: current.message
      .replace(/[\r\n\x00-\x1f]/g, ' ')
      .replace(/https?:\/\/[^\s]+/g, '[url]')
      .slice(0, 1000),
  }
}

/** Persist only validation paths and trusted canonical service messages; never native errors or arbitrary causes. */
function preparationRejection(error: unknown): unknown {
  if (error instanceof ManagedPreparationOutputError) return { kind: 'OUTPUT_CONTRACT', reason: error.reason }
  if (error instanceof z.ZodError)
    return {
      kind: 'SCHEMA',
      issues: error.issues.slice(0, 30).map(issue => ({
        code: issue.code,
        path: issue.path.join('.'),
        message: issue.message.replace(/[\r\n\x00]/g, ' ').slice(0, 500),
      })),
    }
  let current = error
  for (let depth = 0; depth < 6 && current instanceof Error; depth++) {
    if (current instanceof ManagedPreparationOutputError) return { kind: 'OUTPUT_CONTRACT', reason: current.reason }
    if (current instanceof ServiceError) return canonicalPreparationRejection(current)
    current = current.cause
  }
  return { kind: 'UNCLASSIFIED' }
}

/** A single explicit local request; the durable marker is consumed before native effects. */
export async function startAppManagedScenarioAutomation(input: Input, client: PrismaClient = prisma) {
  return withAppManagedWorker(input, client, worker => runAppManagedScenarioAutomation(input, client, worker))
}

async function runAppManagedScenarioAutomation(
  input: Input,
  client: PrismaClient,
  worker: AppManagedWorkerReservation,
) {
  const journey = await readScopedQualityJourney(input, client)
  const provider = managedJourneyProvider(journey)
  if (!managedJourneyProviderEnabled(provider))
    conflict('The selected local preparation provider must be enabled by the Appraise server owner.')
  if (
    journey.hostingMode !== 'APP_SERVER_LOCAL_V1' ||
    journey.status !== 'ACTIVE' ||
    journey.stateHash !== input.expectedStateHash
  )
    conflict('The Journey changed or is not active. Reload before preparation.')
  const expectedStage = input.role === 'TEST_SCENARIO_DESIGNER' ? 'SCENARIO_DESIGN' : 'AUTOMATION'
  if (journey.stage !== expectedStage && !(input.role === 'TEST_SCENARIO_DESIGNER' && journey.stage === 'DISCOVERY'))
    conflict('This role is not currently eligible for preparation.')
  const principalId = `appraise-local:${input.targetProjectId}`
  const session = journey.currentCoordinatorSessionId
    ? await client.qualityJourneyCoordinatorSession.findUnique({ where: { id: journey.currentCoordinatorSessionId } })
    : null
  if (!session || session.ownerPrincipalId !== principalId || session.generation === null)
    conflict('Preparation requires the current local coordinator. Use the ownership recovery controls.')
  const owner = {
    journeyId: input.journeyId,
    targetProjectId: input.targetProjectId,
    coordinatorPrincipalId: principalId,
    coordinatorSessionId: session.id,
    coordinatorGeneration: session.generation,
  }
  await assertCurrentCoordinatorSession(owner, client)
  const preferences = parseManagedWorkerPreferences(provider, journey)
  // Browser inspection can take minutes. Bind the live provider only after it completes.
  if (input.role === 'AUTOMATOR') {
    const { ensureDesignRecheck } = await import('./journey-design-inspection')
    await ensureDesignRecheck(input, client)
  }
  const sender = await bindManagedJourneySender(
    provider,
    preferences,
    journey.managedChatGptAccountKey,
    input.role,
    await journeyRoleSession(client, owner, journey.activeCycleId, input.role),
  )
  if (journey.stage === 'DISCOVERY') {
    const discovery = journey.activeDiscoveryRevisionId
      ? await client.qualityJourneyDiscoveryRevision.findUnique({ where: { id: journey.activeDiscoveryRevisionId } })
      : null
    if (!discovery || discovery.status !== 'COMPLETED') conflict('Scenario design requires completed Discovery.')
    const result = await startQualityJourneyScenarioDesign(
      {
        schemaVersion: 'appraise.quality-journey/v1',
        journeyId: input.journeyId,
        targetProjectId: input.targetProjectId,
        commandId: `app-scenarios-start:${discovery.id}`,
        idempotencyKey: `app-scenarios-start:${discovery.id}`,
        actor: 'RUNNER',
        command: 'START_SCENARIO_DESIGN',
        expectedStateHash: input.expectedStateHash,
        inputArtifactRefs: [],
        payload: {},
      },
      client,
      owner,
    )
    if (result.outcome !== 'COMMITTED') conflict('Scenario design needs reconciliation before dispatch.')
  }
  await sender.assertReady?.()
  const task = await prepareAppManagedScenarioAutomationTask(
    {
      ...owner,
      role: input.role,
      principal: { principalId, assurance: 'PROJECT_CREDENTIAL_ONLY' },
      assignmentSecret: await appManagedAnalysisCredential(owner, client),
      provider,
    },
    client,
    worker,
  )
  const marker = `APP_SERVER_LOCAL_V1_PREPARATION_${input.role}`
  try {
    assertManagedJourneyRequest(provider, task.prompt, task.nativeOutputSchema)
    await client.$transaction(async tx => {
      await worker.arm(tx, task.binding.attemptId)
      await readInternalWorkerAuthority(task.binding, tx)
      await assertManagedProviderAtReservation(tx, input, provider, preferences, journey.managedChatGptAccountKey)
      await sender.assertReady?.()
      const reserved = await tx.qualityJourneyWorkAttempt.updateMany({
        where: {
          id: task.binding.attemptId,
          status: 'IN_PROGRESS',
          dispatchAdapterId: null,
          dispatchReservedAt: null,
          dispatchStartedAt: null,
        },
        data: {
          dispatchAdapterId: marker,
          managedDispatchIdentityJson: sender.managedDispatchIdentityJson,
          managedWorkerPoolDispatch: true,
          dispatchReservedAt: new Date(),
          dispatchStartedAt: new Date(),
          failureJson: canonicalContractJson({ state: 'UNKNOWN', reason: `LOCAL_${provider}_PREPARATION_CONSUMED` }),
        },
      })
      if (reserved.count !== 1) conflict('Preparation was already dispatched and cannot be restarted.')
    })
  } catch (error) {
    task.delivery.fence()
    throw error
  }
  const validation = { journeyId: input.journeyId, attemptId: task.binding.attemptId, provider, role: input.role }
  const attemptScope = { ...input, attemptId: task.binding.attemptId }
  let stage = 'NATIVE_SEND'
  let candidate: unknown
  let compiledCall: unknown
  let normalizedOutput: unknown
  try {
    await announceJourneyWork(attemptScope, client)
    const raw = await worker.run(
      (signal, reportProgress) =>
        sender.run(task.prompt, task.nativeOutputSchema, { attemptId: task.binding.attemptId, signal, reportProgress }),
      () => sender.cleanupVerified(task.binding.attemptId),
    )
    stage = 'OUTPUT_VALIDATION'
    logManagedJourney('validation.started', validation)
    if (Buffer.byteLength(raw, 'utf8') > 1_000_000) throw new ManagedPreparationOutputError('OUTPUT_TOO_LARGE')
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new ManagedPreparationOutputError('OUTPUT_NOT_JSON')
    }
    normalizedOutput = task.normalizeNativeOutput(parsed)
    const call = appManagedScenarioAutomationNativeOutputSchema.parse(normalizedOutput)
    candidate = call
    stage = 'SEMANTIC_VALIDATION'
    const compiled = task.compile(call)
    compiledCall = compiled
    if (call.toolName !== task.submitToolName || call.arguments.idempotencyKey !== task.submissionIdempotencyKey)
      throw new ManagedPreparationOutputError('SUBMISSION_IDENTITY_MISMATCH')
    // Persist only strict content after sender cleanup, before canonical effects. A crash never requires another send.
    const retained = await client.qualityJourneyWorkAttempt.updateMany({
      where: { id: task.binding.attemptId, dispatchAdapterId: marker },
      data: {
        failureJson: canonicalContractJson({
          state: 'UNKNOWN',
          stage: 'CANONICAL_SUBMISSION',
          senderCleanupVerified: true,
          recoveryEligible: true,
          submissionIdempotencyKey: task.submissionIdempotencyKey,
          canonicalSubmissionStarted: true,
          candidate,
          candidateHash: hashCanonical(candidate),
          ...(task.appOwnedNavigation ? { appOwnedNavigation: true } : {}),
          compiledCall,
          compiledCallHash: hashCanonical(compiledCall),
        }),
      },
    })
    if (retained.count !== 1) conflict('The exact preparation proposal could not be retained before submission.')
    stage = 'CANONICAL_SUBMISSION'
    const accepted = await task.delivery.invoke({ ...compiled, callId: task.submissionIdempotencyKey })
    if (!accepted.receipt.accepted) throw new Error('Preparation has no canonical acceptance.')
    logManagedJourney('validation.accepted', validation)
    await announceJourneyOutcome(
      attemptScope,
      () =>
        call.toolName === 'quality_journey_scenarios_submit'
          ? designOutcome(call.arguments.portfolio.scenarios.map(scenario => scenario.behavioralIntent.title))
          : preparationOutcome(call.arguments.scenarios.length),
      client,
    )
    stage = 'REVIEW_PUBLICATION'
    if (input.role === 'TEST_SCENARIO_DESIGNER')
      await publishAppManagedScenarios(input, owner, task.binding.attemptId, client)
    // Retain the canonical-only recovery proposal until both acceptance and
    // Designer publication are durable, including an uncertain publication response.
    const cleared = await client.qualityJourneyWorkAttempt.updateMany({
      where: { id: task.binding.attemptId, dispatchAdapterId: marker },
      data: { dispatchReservedAt: null, dispatchStartedAt: null, failureJson: null },
    })
    if (cleared.count !== 1) conflict('Accepted preparation needs recovery-marker reconciliation.')
    return { role: input.role, accepted: true as const }
  } catch (error) {
    if (stage !== 'NATIVE_SEND' && stage !== 'PAGE_EVIDENCE')
      logManagedJourney(stage === 'REVIEW_PUBLICATION' ? 'worker.failed' : 'validation.failed', {
        ...validation,
        stage,
        error,
      })
    if (stage === 'SEMANTIC_VALIDATION' && input.role === 'TEST_SCENARIO_DESIGNER' && error instanceof DesignFieldError)
      return replaceIncompleteScenarioDraft(input, owner, task.binding.attemptId, error, client)
    if (error instanceof ManagedScenarioCoverageError)
      return replaceIncompleteScenarioDraft(input, owner, task.binding.attemptId, error, client)
    await client.qualityJourneyWorkAttempt.updateMany({
      where: { id: task.binding.attemptId, dispatchAdapterId: marker },
      data: {
        failureJson: canonicalContractJson({
          state: stage === 'REVIEW_PUBLICATION' ? 'HANDOFF_REQUIRED' : 'UNKNOWN',
          stage,
          reason: `${stage}_DID_NOT_COMPLETE`,
          senderCleanupVerified:
            stage !== 'NATIVE_SEND' ||
            (input.role === 'TEST_SCENARIO_DESIGNER' &&
              provider === 'CURSOR' &&
              sender.cleanupVerified(task.binding.attemptId)) ||
            (provider === 'CODEX' && observeManagedAnalysisCleanup(task.binding.attemptId).privateRootCleanupVerified),
          ...endedRequestMarker(stage, sender),
          submissionIdempotencyKey: task.submissionIdempotencyKey,
          recoveryEligible: stage !== 'NATIVE_SEND' && Boolean(candidate),
          canonicalSubmissionStarted: ['CANONICAL_SUBMISSION', 'REVIEW_PUBLICATION'].includes(stage),
          ...(candidate ? { candidate, candidateHash: hashCanonical(candidate) } : {}),
          ...(task.appOwnedNavigation ? { appOwnedNavigation: true } : {}),
          ...(normalizedOutput ? { normalizedOutput, normalizedOutputHash: hashCanonical(normalizedOutput) } : {}),
          ...(compiledCall ? { compiledCall, compiledCallHash: hashCanonical(compiledCall) } : {}),
          rejection: preparationRejection(error),
          detail:
            stage === 'NATIVE_SEND'
              ? sender.failureDetail(error)
              : stage === 'OUTPUT_VALIDATION'
                ? 'Model output did not satisfy the exact preparation submission contract.'
                : error instanceof ServiceError
                  ? `Canonical service ${error.code}.`
                  : 'Canonical handoff did not complete.',
        }),
      },
    })
    throw new ServiceError(
      'Preparation could not finish. Its dispatch is consumed and may be UNKNOWN. Reload to inspect accepted work and use recovery; do not restart it.',
      'CONFLICT',
    )
  } finally {
    task.delivery.fence()
  }
}

async function replaceIncompleteScenarioDraft(
  input: Input,
  owner: import('./quality-journey-coordinator-session').CoordinatorSessionBinding,
  attemptId: string,
  error: ManagedScenarioCoverageError | DesignFieldError,
  client: PrismaClient,
) {
  const failure = {
    state: 'REJECTED',
    stage: 'OUTPUT_VALIDATION',
    senderCleanupVerified: true,
    canonicalSubmissionStarted: false,
    rejection:
      error instanceof DesignFieldError
        ? { kind: 'SCHEMA', issues: [{ code: 'custom', path: error.field, message: error.message }] }
        : { kind: 'COVERAGE', missingRequirementIds: error.missingRequirementIds },
  }
  const stored = await client.qualityJourneyWorkAttempt.updateMany({
    where: {
      id: attemptId,
      status: 'IN_PROGRESS',
      dispatchAdapterId: 'APP_SERVER_LOCAL_V1_PREPARATION_TEST_SCENARIO_DESIGNER',
    },
    data: { failureJson: canonicalContractJson(failure) },
  })
  if (stored.count !== 1) conflict('The incomplete Designer draft must be reconciled before continuing.')
  const journey = await readScopedQualityJourney(input, client)
  const replacement = await requestQualityJourneyRejectedDesignerReplacement(
    { ...owner, attemptId, expectedFailureHash: hashCanonical(failure), expectedStateHash: journey.stateHash },
    client,
  )
  return { role: input.role, accepted: false as const, retrying: replacement.successorAttempt !== null }
}

export async function publishAppManagedScenarios(
  input: { journeyId: string; targetProjectId: string },
  owner: import('./quality-journey-coordinator-session').CoordinatorSessionBinding,
  attemptId: string,
  client: PrismaClient,
) {
  const portfolio = await client.qualityJourneyScenarioPortfolioRevision.findFirstOrThrow({
    where: {
      journeyId: input.journeyId,
      targetProjectId: input.targetProjectId,
      submittedAttemptId: attemptId,
    },
  })
  const current = await readScopedQualityJourney(input, client)
  const publication = await publishQualityJourneyScenarioPortfolio(
    {
      schemaVersion: 'appraise.quality-journey/v1',
      journeyId: input.journeyId,
      targetProjectId: input.targetProjectId,
      commandId: `app-scenarios-publish:${portfolio.id}`,
      idempotencyKey: `app-scenarios-publish:${portfolio.id}`,
      actor: 'RUNNER',
      command: 'PUBLISH_SCENARIO_PORTFOLIO',
      expectedStateHash: current.stateHash,
      inputArtifactRefs: [
        {
          kind: 'SCENARIO_PORTFOLIO_REVISION',
          artifactId: portfolio.artifactId,
          revisionId: portfolio.artifactRevisionId,
          contentHash: portfolio.contentHash,
        },
      ],
      payload: { artifactRevisionId: portfolio.artifactRevisionId, artifactHash: portfolio.contentHash },
    },
    client,
    owner,
  )
  if (publication.outcome !== 'COMMITTED') conflict('Accepted scenarios need publication reconciliation.')
}
