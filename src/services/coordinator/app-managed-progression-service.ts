import { backgroundJourney } from '@/services/provider-connection/chatgpt-background'
import { chatGptConnection } from '@/services/provider-connection/chatgpt-connection-service'
import type { PrismaClient } from '@prisma/client'
import { logManagedJourney } from './app-managed-journey-log'
import { after } from 'next/server'
import { registerAppManagedRuntimeWake } from './app-managed-runtime-wake'
import prisma from '@/config/db-config'
import { ServiceError } from '@/services/shared/errors'
import { automaticDesignVersion, saveJourneyDesigner } from './journey-design-service'
import { pendingBrowserPage } from './analysis-browser-grant'
import { startAppManagedAnalysis } from './app-managed-analysis-service'
import { startAppManagedDiscovery } from './app-managed-discovery-service'
import { startAppManagedScenarioAutomation } from './app-managed-scenario-automation-service'
import { readExplorePreparationRecovery, recoverAppManagedExplorePreparation } from './app-managed-explore-preparation'
import { readExploreTimingRepairCandidate } from './explore-timing-repair-proof'
import { startAppManagedExploreTimingRepair } from './quality-journey-triage-service'
import { startAppManagedTriage } from './app-managed-triage-service'
import { readAppManagedDesignerSuccessor } from './app-managed-scenario-automation-task'
import {
  captureAppManagedAnonymousDiscovery,
  readAppManagedAnonymousDiscoveryCapture,
} from './app-managed-discovery-capture'
import { readInternalDiscoveryAssignment } from './quality-journey-discovery-service'
import { readManagedScenarioCoverageRepair, repairManagedScenarioCoverage } from './quality-journey-scenario-service'
import { observeQualityJourneyAnalysisFollowupInTransaction } from './quality-journey-service'
import { managedJourneyProvider, managedJourneyProviderEnabled } from './app-managed-provider-sender'
import {
  appManagedWorkerCapacity,
  AppManagedWorkerCapacityError,
  readAppManagedWorkerAvailability,
} from './app-managed-worker-pool'

type Input = { journeyId: string; targetProjectId: string; expectedStateHash: string }
type Role =
  | 'DESIGN_INSPECTION'
  | 'DISCOVERY_CAPTURE'
  | 'REQUIREMENT_ANALYZER'
  | 'SCOUT'
  | 'RESOURCE_EXPLORER'
  | 'SCENARIO_COVERAGE_REPAIR'
  | 'TEST_SCENARIO_DESIGNER'
  | 'AUTOMATOR'
  | 'EXPLORE_PREPARATION_RECOVERY'
  | 'TRIAGER'
  | 'VERIFIED_AUTOMATION_REPAIR'

// Only these roles can consume the optional Journey permission.
const chatGptSteps: Partial<Record<Role, string>> = {
  REQUIREMENT_ANALYZER: 'Analyze the brief',
  SCOUT: 'Review the target',
  RESOURCE_EXPLORER: 'Select resources',
  TEST_SCENARIO_DESIGNER: 'Design scenarios',
  AUTOMATOR: 'Prepare automation',
  TRIAGER: 'Triage results',
}

async function readContinuationCandidate(
  input: Input,
  client: PrismaClient,
  mode: 'poll' | 'dispatch' | 'queue' = 'queue',
) {
  const pause = (reason: string) => {
    if (mode === 'dispatch') logManagedJourney('continuation.paused', { journeyId: input.journeyId, reason })
    return null
  }
  return client.$transaction(async tx => {
    const journey = await tx.qualityJourney.findFirst({
      where: { id: input.journeyId, targetProjectId: input.targetProjectId },
      include: {
        designer: { select: { discoveryRevisionId: true, status: true } },
        workItems: true,
        activeDiscoveryRevision: true,
        currentCoordinatorSession: true,
      },
    })
    if (!journey) throw new ServiceError('Quality Journey was not found in the active project.', 'NOT_FOUND')
    const provider = managedJourneyProvider(journey)
    if (journey.hostingMode !== 'APP_SERVER_LOCAL_V1' || journey.status !== 'ACTIVE') return pause('INACTIVE')
    if (journey.stateHash !== input.expectedStateHash) return pause('STALE_STATE')
    if (JSON.parse(journey.blockerIdsJson).length) return pause('BLOCKERS')
    if (JSON.parse(journey.unresolvedQuestionIdsJson).length) return pause('QUESTIONS')
    if (!managedJourneyProviderEnabled(provider)) return pause('PROVIDER_DISABLED')
    const session = journey.currentCoordinatorSession
    if (
      session &&
      (session.status !== 'ACTIVE' || session.ownerPrincipalId !== `appraise-local:${input.targetProjectId}`)
    )
      return pause('SESSION')
    const activeIds = JSON.parse(journey.activeWorkItemIdsJson) as string[]
    const work = journey.workItems.filter(item => item.cycleId === journey.activeCycleId && activeIds.includes(item.id))
    // Neither an interrupted request nor reconnect authorizes replaying an already claimed assignment.
    const eligible = (role: Role) =>
      work.find(
        item =>
          item.role === role &&
          item.status === 'ELIGIBLE' &&
          (item.currentAttempt === 0 || role === 'RESOURCE_EXPLORER'),
      )
    let role: Role | null = null
    let reason = 'NO_ELIGIBLE_WORK'
    let reconcilingRejectedAttemptId: string | undefined
    if (journey.stage === 'ANALYSIS') {
      if (journey.designer && (await pendingBrowserPage(tx, input, journey))) return pause('PAGE_PERMISSION')
      if (eligible('REQUIREMENT_ANALYZER')) role = 'REQUIREMENT_ANALYZER'
      else {
        const followup = await observeQualityJourneyAnalysisFollowupInTransaction(input, tx)
        if (
          followup.expected &&
          work.some(item => item.id === followup.expected!.workItemId && item.status === 'ELIGIBLE')
        )
          role = 'REQUIREMENT_ANALYZER'
      }
    } else if (journey.stage === 'DISCOVERY' && session) {
      const discovery = journey.activeDiscoveryRevision
      const designer = journey.designer
      if (
        designer &&
        ['WAITING', 'QUESTIONS', 'UNKNOWN'].includes(designer.status) &&
        discovery?.status === 'COLLECTING' &&
        eligible('SCOUT')
      ) {
        const version = await automaticDesignVersion(input, tx)
        if (version !== undefined)
          return { input: { ...input, role: 'DESIGN_INSPECTION' as const, version }, availability: 'READY' as const }
      }
      if (designer && (designer.discoveryRevisionId !== discovery?.id || designer.status !== 'READY'))
        return pause('DESIGN_WAITING')
      if (discovery?.status === 'COMPLETED') role = 'TEST_SCENARIO_DESIGNER'
      else {
        const capture = designer
          ? { status: 'EVIDENCE_AVAILABLE' }
          : await readAppManagedAnonymousDiscoveryCapture(input, tx)
        if (['INSPECTING', 'RECOVERY_REQUIRED', 'MANUAL_REQUIRED'].includes(capture.status)) reason = capture.status
        if (capture.status === 'READY') role = 'DISCOVERY_CAPTURE'
        // Authenticated access and ambiguous targets still wait for human input.
        for (const candidate of ['SCOUT', 'RESOURCE_EXPLORER'] as const) {
          if (role || ['RECOVERY_REQUIRED', 'INSPECTING'].includes(capture.status)) break
          const item = eligible(candidate)
          if (!item) continue
          try {
            await readInternalDiscoveryAssignment(journey, { ...item, role: candidate }, tx)
            role = candidate
            break
          } catch (error) {
            if (!(error instanceof ServiceError && error.code === 'CONFLICT')) throw error
            // A runtime update leaves the lifecycle hash unchanged. Wake an open
            // Journey's recovery UI while background workers remain paused.
            if (designer && error.details?.staleDiscoveryRegistry) {
              if (mode === 'poll') throw error
              return pause('STALE_DISCOVERY_REGISTRY')
            }
          }
        }
      }
    } else if (
      journey.stage === 'SCENARIO_DESIGN' &&
      session &&
      work.some(item => item.role === 'TEST_SCENARIO_DESIGNER')
    ) {
      if (eligible('TEST_SCENARIO_DESIGNER')) role = 'TEST_SCENARIO_DESIGNER'
      else {
        const item = work.find(item => item.role === 'TEST_SCENARIO_DESIGNER')!
        try {
          if (await readAppManagedDesignerSuccessor(journey, item, tx)) role = 'TEST_SCENARIO_DESIGNER'
        } catch (error) {
          if (!(error instanceof ServiceError && error.code === 'CONFLICT')) throw error
        }
      }
    } else if (journey.stage === 'SCENARIO_REVIEW' && session) {
      if (await readManagedScenarioCoverageRepair(journey, tx)) role = 'SCENARIO_COVERAGE_REPAIR'
    } else if (journey.stage === 'AUTOMATION' && session) {
      if (
        journey.designer?.status === 'UNKNOWN' &&
        journey.activeDiscoveryRevision?.status === 'COMPLETED' &&
        eligible('AUTOMATOR')
      ) {
        const version = await automaticDesignVersion(input, tx)
        if (version !== undefined)
          return { input: { ...input, role: 'DESIGN_INSPECTION' as const, version }, availability: 'READY' as const }
      }
      if (journey.designer && journey.designer.status !== 'READY') return pause('DESIGN_WAITING')
      if (eligible('AUTOMATOR')) role = 'AUTOMATOR'
      else {
        const item = work.find(row => row.role === 'AUTOMATOR')
        const recovery = item && (await readExplorePreparationRecovery(journey, item, tx))
        if (recovery?.status === 'NEEDS_EVIDENCE') {
          role = 'EXPLORE_PREPARATION_RECOVERY'
          reconcilingRejectedAttemptId = recovery.attempt.id
        }
        if (recovery?.status === 'READY_TO_RETRY') role = 'AUTOMATOR'
      }
    } else if (journey.stage === 'REPORT_REVIEW' && session) {
      if (await readExploreTimingRepairCandidate(journey, tx)) role = 'VERIFIED_AUTOMATION_REPAIR'
    } else if (
      journey.stage === 'TRIAGE' &&
      session &&
      !work.some(item => item.role === 'TRIAGER' && item.currentAttempt > 0)
    )
      role = 'TRIAGER'
    if (!role) return pause(reason)
    const step = provider === 'CHATGPT' ? chatGptSteps[role] : undefined
    const permission = step && chatGptConnection.background?.journey(input, journey.managedChatGptAccountKey)
    const chatGptStep = permission ? undefined : step
    if (
      provider === 'CHATGPT' &&
      ![
        'DISCOVERY_CAPTURE',
        'SCENARIO_COVERAGE_REPAIR',
        'EXPLORE_PREPARATION_RECOVERY',
        'VERIFIED_AUTOMATION_REPAIR',
      ].includes(role)
    ) {
      if (!permission && (mode !== 'poll' || !chatGptStep)) return pause('PERMISSION')
    }
    const availability =
      role === 'DISCOVERY_CAPTURE'
        ? 'READY'
        : await readAppManagedWorkerAvailability({ ...input, reconcilingRejectedAttemptId }, tx)
    return {
      input: { ...input, expectedStateHash: journey.stateHash, role, ...(chatGptStep && { chatGptStep }) },
      availability,
      permission,
    }
  })
}

/** Observe eligibility only. Canonical role services recheck all authority before reserving a native send. */
export async function readAppManagedJourneyContinuation(input: Input, client: PrismaClient = prisma) {
  const candidate = await readContinuationCandidate(input, client, 'poll')
  return candidate?.availability === 'READY' ? candidate.input : null
}

async function queueWorker(input: Input, client: PrismaClient) {
  await client.$transaction(async tx => {
    const current = await tx.qualityJourney.findFirst({
      where: { id: input.journeyId, targetProjectId: input.targetProjectId, status: 'ACTIVE' },
      select: { stateHash: true },
    })
    if (current?.stateHash !== input.expectedStateHash) return
    await tx.qualityJourneyManagedWorkerWait.upsert({
      where: { journeyId_targetProjectId: { journeyId: input.journeyId, targetProjectId: input.targetProjectId } },
      create: {
        journeyId: input.journeyId,
        targetProjectId: input.targetProjectId,
        expectedStateHash: input.expectedStateHash,
      },
      update: { expectedStateHash: input.expectedStateHash },
    })
  })
}

async function dispatchScenarioAutomation(
  next: Input & { role: 'TEST_SCENARIO_DESIGNER' | 'AUTOMATOR' },
  client: PrismaClient,
) {
  try {
    const result = await startAppManagedScenarioAutomation(next, client)
    return !result || result.accepted || Boolean(result.retrying)
  } catch (error) {
    if (!(error instanceof ServiceError) || error.code !== 'CONFLICT' || next.role !== 'AUTOMATOR') throw error
    // The provider slot has been released. Only a proven, scoped rejection can move into evidence recovery.
    if ((await readContinuationCandidate(next, client))?.input.role !== 'EXPLORE_PREPARATION_RECOVERY') throw error
    return true
  }
}

async function dispatchNext(next: Input & { role: Role; version?: number }, client: PrismaClient) {
  switch (next.role) {
    case 'DESIGN_INSPECTION':
      if (next.version === undefined) return false
      await saveJourneyDesigner({ ...next, version: next.version, command: { type: 'automatic' } }, client)
      return true
    case 'DISCOVERY_CAPTURE':
      await captureAppManagedAnonymousDiscovery(next, client)
      return true
    case 'REQUIREMENT_ANALYZER':
      await startAppManagedAnalysis(next, client)
      return true
    case 'SCOUT':
    case 'RESOURCE_EXPLORER':
      await startAppManagedDiscovery({ ...next, role: next.role }, client)
      return true
    case 'VERIFIED_AUTOMATION_REPAIR':
      return startAppManagedExploreTimingRepair(next, client)
    case 'EXPLORE_PREPARATION_RECOVERY':
      return recoverAppManagedExplorePreparation(next, client)
    case 'SCENARIO_COVERAGE_REPAIR':
      return repairManagedScenarioCoverage(next, client)
    case 'TEST_SCENARIO_DESIGNER':
    case 'AUTOMATOR':
      return dispatchScenarioAutomation({ ...next, role: next.role }, client)
    case 'TRIAGER': {
      const triage = await startAppManagedTriage(next, client)
      return !(triage && 'awaitingOperator' in triage && triage.awaitingOperator)
    }
  }
}

/** A click runs just the displayed step, with no capacity queue, successor or implicit retry. */
export async function runChatGptJourneyStep(input: Input, step: string, client: PrismaClient = prisma) {
  const next = await readAppManagedJourneyContinuation(input, client)
  if (!next || !('chatGptStep' in next) || !next.chatGptStep || next.chatGptStep !== step)
    throw new ServiceError('This ChatGPT step is no longer available. Reload the Journey.', 'CONFLICT')
  await dispatchNext(next, client)
}

function dispatchCandidate(
  candidate: NonNullable<Awaited<ReturnType<typeof readContinuationCandidate>>>,
  client: PrismaClient,
) {
  const permission = 'permission' in candidate && candidate.permission
  const advance = () => dispatchNext(candidate.input, client)
  return permission ? backgroundJourney.run({ ...candidate.input, ...permission }, advance) : advance()
}

/** Bounded local continuation. Review, authenticated access, consent and recovery remain explicit human gates. */
export async function continueAppManagedJourney(input: Input, client: PrismaClient = prisma) {
  logManagedJourney('continuation.started', input)
  let current = input
  const completed: Role[] = []
  for (let remaining = 6; remaining > 0; remaining--) {
    const candidate = await readContinuationCandidate(current, client, 'dispatch')
    if (candidate?.availability === 'CAPACITY') {
      await queueWorker(current, client)
      logManagedJourney('queue.waiting', candidate.input)
      return { completed, waitingForWorker: true as const }
    }
    if (!candidate) break
    const next = candidate.input
    if (candidate.availability !== 'READY') {
      logManagedJourney('continuation.paused', { ...next, reason: candidate.availability })
      break
    }
    const started = Date.now()
    logManagedJourney('role.started', next)
    try {
      const advanced = await dispatchCandidate(candidate, client)
      if (!advanced) {
        logManagedJourney('role.paused', { ...next, elapsedMs: Date.now() - started })
        break
      }
      logManagedJourney('role.returned', { ...next, elapsedMs: Date.now() - started })
    } catch (error) {
      if (!(error instanceof AppManagedWorkerCapacityError)) {
        logManagedJourney('role.failed', { ...next, elapsedMs: Date.now() - started, error })
        throw error
      }
      await queueWorker(current, client)
      logManagedJourney('queue.waiting', candidate.input)
      return { completed, waitingForWorker: true as const }
    }
    completed.push(next.role)
    const journey = await client.qualityJourney.findFirstOrThrow({
      where: { id: input.journeyId, targetProjectId: input.targetProjectId },
      select: { stateHash: true },
    })
    current = { ...input, expectedStateHash: journey.stateHash }
  }
  if (completed.length === 6) logManagedJourney('continuation.limit', input)
  return { completed }
}

const queueState = globalThis as typeof globalThis & {
  appraiseManagedWorkerQueueTimer?: ReturnType<typeof setInterval>
  appraiseManagedWorkerQueueBusy?: boolean
  appraiseManagedWorkerQueueInFlight?: Set<string>
}

async function removeQueuedWorker(input: Input, client: PrismaClient) {
  await client.qualityJourneyManagedWorkerWait.deleteMany({
    where: {
      journeyId: input.journeyId,
      targetProjectId: input.targetProjectId,
      expectedStateHash: input.expectedStateHash,
    },
  })
}

/** Processes pending capacity waits even when the originating Journey page has been closed. */
export async function drainAppManagedWorkerQueue(client: PrismaClient = prisma) {
  if (queueState.appraiseManagedWorkerQueueBusy) return
  queueState.appraiseManagedWorkerQueueBusy = true
  const inFlight = (queueState.appraiseManagedWorkerQueueInFlight ??= new Set())
  try {
    const pending = await client.qualityJourneyManagedWorkerWait.findMany({
      orderBy: [{ queuedAt: 'asc' }, { journeyId: 'asc' }],
      take: 24,
    })
    let started = 0
    for (const request of pending) {
      if (inFlight.has(request.journeyId)) continue
      const candidate = await readContinuationCandidate(request, client)
      if (candidate?.availability === 'CAPACITY') break
      if (!candidate || candidate.availability === 'RECONCILIATION') {
        await removeQueuedWorker(request, client)
        continue
      }
      if (candidate.availability !== 'READY') continue
      logManagedJourney('queue.resumed', { ...candidate.input, elapsedMs: Date.now() - request.queuedAt.getTime() })
      inFlight.add(request.journeyId)
      void continueAppManagedJourney(request, client)
        .then(async result => {
          if (!result.waitingForWorker || result.completed.length) await removeQueuedWorker(request, client)
        })
        .catch(async error => {
          // A sibling process may already own this request. The next scan observes that result.
          const latest = await readContinuationCandidate(request, client)
          if (latest?.availability !== 'ACTIVE' && latest?.availability !== 'CAPACITY') {
            await removeQueuedWorker(request, client)
            logManagedJourney('queue.failed', { journeyId: request.journeyId, error })
          }
        })
        .catch(() => undefined)
        .finally(() => inFlight.delete(request.journeyId))
      if (++started >= appManagedWorkerCapacity) break
    }
  } finally {
    queueState.appraiseManagedWorkerQueueBusy = false
  }
}

export function startAppManagedWorkerQueue() {
  if (queueState.appraiseManagedWorkerQueueTimer) return
  const wake = () => void drainAppManagedWorkerQueue().catch(() => undefined)
  queueState.appraiseManagedWorkerQueueTimer = setInterval(wake, 2_000).unref()
  wake()
}

/** Process-owned completion callbacks have no Next request context. Their wake still uses durable eligibility. */
function wakeAppManagedJourneyContinuation(input: Input, client: PrismaClient = prisma) {
  void continueAppManagedJourney(input, client).catch(error => {
    logManagedJourney('continuation.failed', { journeyId: input.journeyId, error })
  })
}

export function registerAppManagedJourneyRuntimeWake() {
  registerAppManagedRuntimeWake(wakeAppManagedJourneyContinuation)
}

// Managed actions load this module as well as the Node boot hook; registration remains a single callback.
registerAppManagedJourneyRuntimeWake()

/** The issued work and consumed markers are durable; this callback is an opportunistic wake, not a durable queue. */
export function scheduleAppManagedJourneyContinuation(input: Input) {
  after(async () => {
    try {
      await continueAppManagedJourney(input)
    } catch (error) {
      logManagedJourney('continuation.failed', { journeyId: input.journeyId, error })
    }
  })
}
