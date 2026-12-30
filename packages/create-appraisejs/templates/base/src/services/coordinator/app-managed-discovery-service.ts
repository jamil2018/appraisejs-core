import { endedRequestMarker } from './app-managed-ended-request'
import type { PrismaClient } from '@prisma/client'
import prisma from '@/config/db-config'
import { z } from 'zod'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { ServiceError } from '@/services/shared/errors'
import { parseManagedWorkerPreferences } from '@/lib/quality-journey/managed-worker-preferences'
import {
  assertManagedJourneyRequest,
  assertManagedProviderAtReservation,
  bindManagedJourneySender,
  journeyRoleSession,
  managedJourneyProvider,
  managedJourneyProviderEnabled,
} from './app-managed-provider-sender'
import { managedDiscoveryRoleSchema } from './app-managed-discovery-contract'
import {
  ResourceSelectionError,
  resourceChoiceSummary,
  projectAppManagedDiscoverySelection,
  managedDiscoveryNativeOutputSchema,
} from './app-managed-discovery-projection'
import { announceJourneyOutcome, announceJourneyWork } from './journey-agent-narration'
import { discoveryOutcome } from '@/lib/quality-journey/agent-narration'
import { logManagedJourney } from './app-managed-journey-log'
import { retryResourceSelection } from './app-managed-discovery-correction'
import { prepareAppManagedDiscoveryTask } from './app-managed-discovery-task'
import { readScopedQualityJourney } from './quality-journey-coordinator-session'
import { readInternalWorkerAuthority } from './quality-journey-internal-worker-authority'
import { withAppManagedWorker, type AppManagedWorkerReservation } from './app-managed-worker-pool'

function sanitizedDiscoveryRefusal(error: unknown): string {
  let current = error
  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    if (current.message.includes('Resource resolution exceeds the frozen inventory'))
      return 'RESOURCE_OUTSIDE_FROZEN_INVENTORY'
    if (current.message.includes('destination module must be approved as compatible'))
      return 'DESTINATION_MODULE_NOT_CLASSIFIED_COMPATIBLE'
    if (current.message.includes('destination module is outside the frozen target inventory'))
      return 'DESTINATION_OUTSIDE_FROZEN_TARGET'
    if (current instanceof ServiceError) return `CANONICAL_${current.code}`
    current = current.cause
  }
  return 'UNCLASSIFIED_REFUSAL'
}

/** One explicit local request. Consumed or uncertain native sends are never replayed. */
type DiscoveryInput = {
  journeyId: string
  targetProjectId: string
  expectedStateHash: string
  role: 'SCOUT' | 'RESOURCE_EXPLORER'
}

export async function startAppManagedDiscovery(input: DiscoveryInput, client: PrismaClient = prisma) {
  // Release the single-use worker before reconciling. Each correction has its own
  // canonical claim, bounded by the original authorization and frozen assignment.
  for (;;) {
    const result = await withAppManagedWorker(input, client, worker => runAppManagedDiscovery(input, client, worker))
    if (result.accepted) return result
    const correction = await retryResourceSelection(input, result.attemptId, true, client)
    if (!correction.replayed)
      logManagedJourney('validation.retry', {
        journeyId: input.journeyId,
        attemptId: result.attemptId,
        role: input.role,
      })
    if (correction.replayed) throw new ServiceError('Resource correction is already in progress.', 'CONFLICT')
  }
}

async function runAppManagedDiscovery(
  input: DiscoveryInput,
  client: PrismaClient,
  worker: AppManagedWorkerReservation,
) {
  managedDiscoveryRoleSchema.parse(input.role)
  const journey = await readScopedQualityJourney(input, client)
  const provider = managedJourneyProvider(journey)
  const preferences = parseManagedWorkerPreferences(provider, journey)
  if (!managedJourneyProviderEnabled(provider))
    throw new ServiceError(
      'The selected local Discovery provider has not been enabled by this Appraise server owner.',
      'CONFLICT',
    )
  const session = journey.currentCoordinatorSessionId
    ? await client.qualityJourneyCoordinatorSession.findUnique({ where: { id: journey.currentCoordinatorSessionId } })
    : null
  if (!session || session.generation === null || session.ownerPrincipalId !== `appraise-local:${input.targetProjectId}`)
    throw new ServiceError(
      'Discovery requires the current app-owned coordinator. Use recovery to inspect ownership.',
      'CONFLICT',
    )
  const owner = {
    ...input,
    coordinatorSessionId: session.id,
    coordinatorGeneration: session.generation,
    coordinatorPrincipalId: session.ownerPrincipalId,
  }
  // Reject an incompatible host before claiming or consuming a fresh Discovery assignment.
  const sender = await bindManagedJourneySender(
    provider,
    preferences,
    journey.managedChatGptAccountKey,
    input.role,
    await journeyRoleSession(client, owner, journey.activeCycleId, input.role),
  )
  if (provider === 'CHATGPT') {
    assertManagedJourneyRequest(provider, '', managedDiscoveryNativeOutputSchema(input.role))
    await sender.assertReady?.()
  }
  const task = await prepareAppManagedDiscoveryTask(owner, client, worker)
  const adapter = `APP_SERVER_LOCAL_V1_DISCOVERY_${input.role}`
  let selection: unknown
  const started = Date.now()
  const trace = { journeyId: input.journeyId, attemptId: task.binding.attemptId, provider, role: input.role }
  const attemptScope = { ...input, attemptId: task.binding.attemptId }
  let consumed = false
  let stage = 'RESERVATION'
  try {
    if (provider !== 'CODEX')
      assertManagedJourneyRequest(provider, task.prompt, managedDiscoveryNativeOutputSchema(input.role))
    await client.$transaction(async tx => {
      await worker.arm(tx, task.binding.attemptId)
      await readInternalWorkerAuthority(task.binding, tx)
      await assertManagedProviderAtReservation(tx, input, provider, preferences, journey.managedChatGptAccountKey)
      await sender.assertReady?.()
      const result = await tx.qualityJourneyWorkAttempt.updateMany({
        where: {
          id: task.binding.attemptId,
          status: 'IN_PROGRESS',
          dispatchAdapterId: null,
          dispatchReservedAt: null,
          dispatchStartedAt: null,
        },
        data: {
          dispatchAdapterId: adapter,
          managedDispatchIdentityJson: sender.managedDispatchIdentityJson,
          managedWorkerPoolDispatch: true,
          dispatchReservedAt: new Date(),
          dispatchStartedAt: new Date(),
          failureJson: canonicalContractJson({
            state: 'UNKNOWN',
            reason: `LOCAL_${provider}_DISCOVERY_DISPATCH_CONSUMED`,
          }),
        },
      })
      if (result.count !== 1)
        throw new ServiceError(
          'Discovery was already dispatched. Reconcile its original outcome; it cannot be restarted.',
          'CONFLICT',
        )
    })
    consumed = true
    await announceJourneyWork(attemptScope, client)
    stage = 'NATIVE_SEND'
    const raw = await worker.run(
      (signal, reportProgress) =>
        sender.run(task.prompt, managedDiscoveryNativeOutputSchema(input.role), {
          attemptId: task.binding.attemptId,
          signal,
          reportProgress,
        }),
      () => sender.cleanupVerified(task.binding.attemptId),
    )
    stage = 'OUTPUT_VALIDATION'
    if (Buffer.byteLength(raw, 'utf8') > 1_000_000) {
      if (input.role === 'RESOURCE_EXPLORER')
        throw new ResourceSelectionError(
          'INVALID_SHAPE',
          'Resource selection exceeds 1,000,000 UTF-8 bytes. Shorten rationales and return only the required JSON.',
        )
      throw new Error('Discovery output exceeds the allowed bound.')
    }
    logManagedJourney('validation.started', { ...trace, stage })
    try {
      selection = JSON.parse(raw)
    } catch (error) {
      if (input.role !== 'RESOURCE_EXPLORER' || !(error instanceof SyntaxError)) throw error
      const position = error.message.match(/at position (\d+)/)?.[1]
      throw new ResourceSelectionError(
        'INVALID_SHAPE',
        `Invalid JSON${position ? ' at position ' + position : ''}. Return one complete JSON object without Markdown or commentary.`,
      )
    }
    stage = 'CONTRACT_PREFLIGHT'
    const call = projectAppManagedDiscoverySelection(task, selection)
    stage = 'CANONICAL_SUBMISSION'
    const accepted = await task.delivery.invoke(call)
    if (!accepted.receipt.accepted) throw new Error('Discovery did not receive canonical acceptance.')
    await client.qualityJourneyWorkAttempt.updateMany({
      where: { id: task.binding.attemptId, dispatchAdapterId: adapter },
      data: { dispatchReservedAt: null, dispatchStartedAt: null, failureJson: null },
    })
    await announceJourneyOutcome(attemptScope, () => discoveryOutcome(call.arguments.bundle), client)
    logManagedJourney('validation.accepted', { ...trace, stage, elapsedMs: Date.now() - started })
    return { discoveryRevisionId: task.discoveryRevisionId, role: input.role, accepted: true as const }
  } catch (error) {
    if (!consumed) throw error
    const rejection =
      input.role === 'RESOURCE_EXPLORER' &&
      ['OUTPUT_VALIDATION', 'CONTRACT_PREFLIGHT'].includes(stage) &&
      error instanceof ResourceSelectionError
        ? error
        : null
    if (stage !== 'NATIVE_SEND')
      logManagedJourney(rejection ? 'validation.rejected' : 'validation.failed', {
        ...trace,
        stage,
        error: rejection ? undefined : error,
        issueCode: rejection?.issueCode,
        elapsedMs: Date.now() - started,
      })
    const grokClosed =
      stage === 'NATIVE_SEND' && provider === 'CURSOR' && sender.cleanupVerified(task.binding.attemptId)
    const choices = rejection && resourceChoiceSummary(selection)
    await client.qualityJourneyWorkAttempt.updateMany({
      where: { id: task.binding.attemptId, dispatchAdapterId: adapter },
      data: {
        failureJson: canonicalContractJson({
          state: 'UNKNOWN',
          stage,
          reason: `${stage}_DID_NOT_COMPLETE`,
          senderCleanupVerified: stage !== 'NATIVE_SEND' || grokClosed,
          ...(stage === 'NATIVE_SEND' && provider === 'CURSOR'
            ? { cleanupEvidence: grokClosed ? 'CURSOR_ACP_CHILD_CLOSED' : 'UNCONFIRMED' }
            : {}),
          ...endedRequestMarker(stage, sender),
          canonicalSubmissionStarted: stage === 'CANONICAL_SUBMISSION',
          refusalCategory: rejection?.issueCode ?? sanitizedDiscoveryRefusal(error),
          ...(rejection ? { resourceFeedback: rejection.message, ...(choices ? { choices } : {}) } : {}),
          detail: rejection
            ? rejection.message
            : stage === 'NATIVE_SEND'
              ? sender.failureDetail(error)
              : stage === 'OUTPUT_VALIDATION'
                ? 'Model output did not satisfy the exact Discovery contract.'
                : 'Canonical Discovery handoff did not complete.',
          ...(error instanceof z.ZodError
            ? { validation: error.issues.slice(0, 20).map(issue => ({ code: issue.code, path: issue.path.join('.') })) }
            : {}),
        }),
      },
    })
    if (rejection) return { accepted: false as const, attemptId: task.binding.attemptId }
    throw new ServiceError(
      'Discovery did not finish. The dispatch is consumed and may be UNKNOWN. Reload to inspect accepted work and use recovery; do not restart it.',
      'CONFLICT',
    )
  } finally {
    task.delivery.fence()
  }
}
