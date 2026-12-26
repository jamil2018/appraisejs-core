import { endedRequestHash } from './app-managed-ended-request'
import { workspaceTitle } from '@/lib/conversation/workspace-title'
import { journeyConversationPrefix } from '@/lib/conversation/journey-thread'
import type { ManagedWorkerProvider } from '@/lib/quality-journey/managed-worker-preferences'
import { browserFailure, environmentRejection } from './app-managed-analysis-correction-contract'
import { ZodError, z } from 'zod'
import { readBrowserGrant } from './analysis-browser-grant'
import { hasVerifiedPreparedIntent, preparedIntentRelations } from './prepared-approved-intent'
import type { Prisma } from '@prisma/client'
import { projectJourneyPresentation, type JourneyPresentation } from '@/lib/quality-journey/journey-stages'
import type { JourneyRuntimeStatus } from '@/lib/quality-journey/runtime-status'
import prisma from '@/config/db-config'
import { ServiceError } from '@/services/shared/errors'
import { readAppManagedWorkerAvailability } from './app-managed-worker-pool'
import { readAppManagedWorkerProgress } from './app-managed-worker-progress'
import { readRecentJourneyAgentMessages } from '@/services/conversation/journey-conversation-thread-storage'
import { readPreparationFailure } from '@/lib/quality-journey/preparation-failure'
import { agentStageForRole, type JourneyAgentMessage, type JourneyAgentStage } from '@/lib/quality-journey/agent-stages'
import type { ManagedWorkerProgressKind } from '@/lib/quality-journey/managed-progress'

type JsonRecord = Record<string, string>

export type JourneyNavigationItem = {
  id: string
  kind: 'journey'
  title: string
  provider?: ManagedWorkerProvider
  updatedAt: number
  status: string
  presentation?: JourneyPresentation
}

export async function listRecentJourneyNavigation(projectIds: string[]) {
  if (!projectIds.length) return {}

  const orderBy = [{ updatedAt: 'desc' }, { id: 'asc' }] satisfies Prisma.QualityJourneyOrderByWithRelationInput[]
  const projects = await prisma.targetProject.findMany({
    where: { id: { in: projectIds } },
    select: {
      id: true,
      qualityJourneys: {
        orderBy,
        take: 20,
        select: {
          ...statusSelection({ in: projectIds }),
          managedWorkerProvider: true,
          updatedAt: true,
          revisions: {
            orderBy: { revision: 'asc' },
            take: 1,
            select: { contentJson: true },
          },
        },
      },
    },
  })

  const ids = projects.flatMap(p => p.qualityJourneys.map(j => j.id))
  const threads = ids.length
    ? await prisma.projectConversation.findMany({
        where: {
          targetProjectId: { in: projectIds },
          OR: [
            { initialIdempotencyKey: { in: ids.map(id => journeyConversationPrefix + id) } },
            { journeyDraft: { confirmedJourneyId: { in: ids } } },
          ],
        },
        select: {
          targetProjectId: true,
          title: true,
          initialIdempotencyKey: true,
          journeyDraft: { select: { confirmedJourneyId: true } },
        },
      })
    : []
  const titles = new Map(
    threads.map(t => [
      JSON.stringify([
        t.targetProjectId,
        t.journeyDraft?.confirmedJourneyId ?? t.initialIdempotencyKey?.slice(journeyConversationPrefix.length),
      ]),
      t.title,
    ]),
  )
  const now = new Date()
  return Object.fromEntries(
    projects.map(project => {
      const journeys: JourneyNavigationItem[] = project.qualityJourneys.map(journey => ({
        id: journey.id,
        kind: 'journey',
        title: workspaceTitle(
          titles.get(JSON.stringify([project.id, journey.id])) ??
            requirementSummary(journey.revisions[0]?.contentJson ?? '', 'Untitled Journey'),
          'Quality Journey',
        ),
        provider: journey.hostingMode === 'APP_SERVER_LOCAL_V1' ? journey.managedWorkerProvider : undefined,
        updatedAt: journey.updatedAt.getTime(),
        status: journey.status === 'ACTIVE' ? journey.stage : journey.status,
        presentation: summaryPresentation(journey, now),
      }))
      return [project.id, journeys]
    }),
  )
}

function json(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function stringRecord(value: string): JsonRecord {
  const parsed = object(json(value))
  if (!parsed) return {}
  return Object.fromEntries(Object.entries(parsed).filter(([, item]) => typeof item === 'string')) as JsonRecord
}

function stringArray(value: string): string[] {
  const parsed = json(value)
  return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
}

function requirementSummary(value: string, fallback = 'Requirement snapshot unavailable') {
  const objective = object(json(value))?.objective
  return typeof objective === 'string' && objective.trim() ? objective : fallback
}

export type QualityJourneyStatusSnapshot = {
  journeyId: string
  targetProjectId: string
  runtimeStatus: JourneyRuntimeStatus | null
  observedAt: string
  closed: boolean
  presentation?: JourneyPresentation
  browsedPages?: number
  agentMessages?: JourneyAgentMessage[]
  agentProgress?: {
    attemptId: string
    role?: string
    stage?: JourneyAgentStage
    events: ManagedWorkerProgressKind[]
    messages?: string[]
    active: boolean
  }
  activity?: {
    id: string
    workItemId: string
    role: string
    status: string
    dispatchAdapterId: string
    startedAt: string
    completedAt: string | null
    leaseExpiresAt: string
    criteriaSubmissionInterrupted?: boolean
    criteriaSubmissionRejection?: 'MISSING_INTAKE_TRACE' | 'CANONICAL_REJECTED'
    browserIssue?: z.infer<typeof browserFailure>['browserIssue']
    preparationFailure?: NonNullable<ReturnType<typeof readPreparationFailure>>
    /** Why the provider request failed, worded by Appraise. */
    providerFailure?: string
    /** Set when that request is over, so the same step can be sent again. */
    providerRetryHash?: string
    needsRecovery: boolean
    running: boolean
    phase?: { kind: string; at: string; path?: string; retry?: 1 | 2 }
  } | null
  lifecycle: {
    stage: string
    status: string
    version: number
    stateHash: string
    activeCycleId: string
    activeRevisionIds: JsonRecord
    analysisReviewHash: string | null
  }
  attention: {
    unresolvedQuestionCount: number
    awaitingExecutionConsent?: boolean
    providerReconciliationRequired?: true
    managedWorkerCapacityReached?: true
    activeBlockers: Array<{
      id: string
      reasonCode: string
      summary: string
      responsibleActor: string
      requiredResolution: string
    }>
    activeWork: Array<{ id: string; role: string; status: string; updatedAt: string }>
  }
}

function statusSelection(targetProjectId: string | { in: string[] }) {
  return {
    id: true,
    targetProjectId: true,
    hostingMode: true,
    managedWorkerProvider: true,
    currentCoordinatorSessionId: true,
    currentCoordinatorSession: { select: { generation: true } },
    activeWorkItemIdsJson: true,
    providerRuns: {
      where: {
        targetProjectId,
        status: { in: ['UNKNOWN', 'ACKNOWLEDGED', 'CONFLICT'] },
      },
      select: {
        status: true,
        sessionId: true,
        unresolvedRetentionAt: true,
        attempt: {
          select: {
            attempt: true,
            status: true,
            leaseExpiresAt: true,
            workItem: { select: { cycleId: true, currentAttempt: true, status: true } },
          },
        },
        intents: {
          where: { sendBoundaryId: { not: null }, reconciledAt: null },
          orderBy: { turnOrdinal: 'desc' },
          take: 1,
          select: { acknowledgedAt: true, acknowledgementDueAt: true, turnDueAt: true },
        },
      },
    },
    stage: true,
    status: true,
    version: true,
    stateHash: true,
    activeCycleId: true,
    activeRevisionIdsJson: true,
    analysisReviewHash: true,
    unresolvedQuestionIdsJson: true,
    executionConsents: { where: { status: 'REQUESTED', targetProjectId }, take: 1, select: { id: true } },
    automationMaterializations: {
      where: {
        targetProjectId,
        artifact: { is: { targetProjectId } },
        status: 'MATERIALIZED',
        preparedCapsule: { status: 'PREPARED' },
      },
      include: preparedIntentRelations,
    },
    blockers: {
      where: { status: 'ACTIVE' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        reasonCode: true,
        summary: true,
        responsibleActor: true,
        requiredResolution: true,
      },
    },
    workItems: {
      where: {
        targetProjectId,
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      select: {
        id: true,
        role: true,
        status: true,
        updatedAt: true,
        cycleId: true,
        currentAttempt: true,
        inputHash: true,
        inputArtifactRefsJson: true,
        attempts: {
          orderBy: { attempt: 'desc' },
          take: 1,
          select: {
            id: true,
            attempt: true,
            status: true,
            startedAt: true,
            completedAt: true,
            leaseExpiresAt: true,
            dispatchAdapterId: true,
            dispatchReservedAt: true,
            dispatchStartedAt: true,
            failureJson: true,
            sessionBinding: { select: { sessionId: true, coordinatorGeneration: true } },
            providerRun: { select: { status: true } },
          },
        },
      },
    },
  } satisfies Prisma.QualityJourneySelect
}

type RuntimeObservation = Prisma.QualityJourneyGetPayload<{ select: ReturnType<typeof statusSelection> }>

type ProviderRunObservation = RuntimeObservation['providerRuns'][number]
type WorkObservation = RuntimeObservation['workItems'][number]

function providerRunIsCurrent(run: ProviderRunObservation, journey: RuntimeObservation, now: Date) {
  const { workItem, ...attempt } = run.attempt
  return (
    run.sessionId === journey.currentCoordinatorSessionId &&
    workItem.cycleId === journey.activeCycleId &&
    attempt.attempt === workItem.currentAttempt &&
    attempt.leaseExpiresAt > now &&
    !['CANCELLED', 'SUPERSEDED'].includes(workItem.status) &&
    attempt.status !== 'DISPATCH_UNRESOLVED' &&
    !(attempt.status === 'COMPLETED' && workItem.status === 'ELIGIBLE')
  )
}

function hasLiveAcknowledgedTurn(
  intent: ProviderRunObservation['intents'][number],
  acknowledgementDueAt: Date,
  now: Date,
) {
  return (
    intent.acknowledgedAt && intent.acknowledgedAt < acknowledgementDueAt && intent.turnDueAt && intent.turnDueAt > now
  )
}

function dispatchActivity(run: ProviderRunObservation, now: Date): JourneyRuntimeStatus | null {
  const intent = run.intents[0]
  if (run.status === 'CONFLICT' || run.unresolvedRetentionAt <= now || !intent?.acknowledgementDueAt) return 'RECOVERY'
  if (run.status === 'UNKNOWN') return intent.acknowledgementDueAt <= now ? 'RECOVERY' : 'QUEUED'
  if (!hasLiveAcknowledgedTurn(intent, intent.acknowledgementDueAt, now)) return 'RECOVERY'
  return run.attempt.workItem.status === 'COMPLETED' ? null : 'RUNNING'
}

function providerActivity(journey: RuntimeObservation, now: Date): JourneyRuntimeStatus | null {
  let activity: JourneyRuntimeStatus | null = null
  for (const run of journey.providerRuns) {
    if (!providerRunIsCurrent(run, journey, now)) return 'RECOVERY'
    const observed = dispatchActivity(run, now)
    if (observed === 'RECOVERY') return observed
    if (observed === 'RUNNING') activity = observed
    else activity ??= observed
  }
  return activity
}

function attemptNeedsRecovery(attempt: WorkObservation['attempts'][number], now: Date) {
  const local = localAttemptActivity(attempt, now)
  return (
    local === 'RECOVERY' ||
    attempt.status === 'DISPATCH_UNRESOLVED' ||
    (['CLAIMED', 'WORKER_REQUESTED', 'IN_PROGRESS'].includes(attempt.status) && attempt.leaseExpiresAt <= now)
  )
}

function localAttemptActivity(attempt: WorkObservation['attempts'][number], now: Date): JourneyRuntimeStatus | null {
  if (!attempt.dispatchAdapterId?.startsWith('APP_SERVER_LOCAL_V1_')) return null
  const failure = attempt.failureJson ? object(json(attempt.failureJson)) : null
  if (
    failure?.canonicalRecoveryOutcome === 'ACCEPTED' &&
    attempt.status === 'COMPLETED' &&
    !attempt.dispatchStartedAt &&
    !attempt.dispatchReservedAt
  )
    return null
  // The initial marker records consumption before I/O; it is not evidence that the provider failed.
  if (failure?.stage || attempt.status === 'DISPATCH_UNRESOLVED') return 'RECOVERY'
  if (['COMPLETED', 'CANCELLED', 'SUPERSEDED'].includes(attempt.status)) return null
  if (attempt.dispatchStartedAt || attempt.dispatchReservedAt)
    return attempt.leaseExpiresAt > now ? 'RUNNING' : 'RECOVERY'
  return null
}

const nativeSendFailure = z.object({ stage: z.literal('NATIVE_SEND'), detail: z.string().max(400) })

function currentManagedActivity(
  journey: RuntimeObservation,
  now: Date,
  activeOnly = true,
): QualityJourneyStatusSnapshot['activity'] {
  const activeIds = stringArray(journey.activeWorkItemIdsJson)
  const current = journey.workItems
    .flatMap(item =>
      activeOnly && (item.cycleId !== journey.activeCycleId || !activeIds.includes(item.id))
        ? []
        : item.attempts
            .filter(
              attempt =>
                attempt.attempt === item.currentAttempt &&
                attempt.dispatchAdapterId?.startsWith('APP_SERVER_LOCAL_V1_') &&
                attempt.sessionBinding?.sessionId === journey.currentCoordinatorSessionId &&
                attempt.sessionBinding?.coordinatorGeneration === journey.currentCoordinatorSession?.generation,
            )
            .map(attempt => ({ item, attempt })),
    )
    .sort(
      (a, b) =>
        (b.attempt.dispatchStartedAt ?? b.attempt.dispatchReservedAt ?? b.attempt.startedAt).getTime() -
        (a.attempt.dispatchStartedAt ?? a.attempt.dispatchReservedAt ?? a.attempt.startedAt).getTime(),
    )[0]
  if (!current) return null
  const { item, attempt } = current
  const activity = localAttemptActivity(attempt, now)
  const failure = attempt.failureJson && item.role === 'REQUIREMENT_ANALYZER' ? object(json(attempt.failureJson)) : null
  const rejection = object(failure?.rejection)
  const canonicalRejection =
    activity === 'RECOVERY' &&
    failure?.stage === 'CANONICAL_SUBMISSION' &&
    rejection?.kind === 'CANONICAL' &&
    (rejection.code === 'CONFLICT' || rejection.code === 'VALIDATION')
  const criteriaSubmissionRejection = canonicalRejection
    ? environmentRejection.safeParse(rejection).success
      ? 'MISSING_INTAKE_TRACE'
      : 'CANONICAL_REJECTED'
    : undefined
  const phase = object(failure?.activity)
  const inspection = activity === 'RECOVERY' && browserFailure.safeParse(failure)
  const confirmedPhase =
    phase &&
    typeof phase.at === 'string' &&
    Number.isFinite(Date.parse(phase.at)) &&
    (phase.kind === 'WRITING' || phase.kind === 'INSPECTING')
      ? {
          kind: phase.kind,
          ...(phase.kind === 'INSPECTING' &&
            (phase.retry === 1 || phase.retry === 2) && { retry: phase.retry as 1 | 2 }),
          at: phase.at,
          path: typeof phase.path === 'string' && /^\/[a-zA-Z0-9/_-]{0,100}$/.test(phase.path) ? phase.path : undefined,
        }
      : undefined
  const preparationFailure =
    item.role === 'AUTOMATOR' && activity === 'RECOVERY' ? readPreparationFailure(attempt.failureJson) : null
  const providerFailure =
    journey.managedWorkerProvider === 'CHATGPT' && activity === 'RECOVERY' && attempt.failureJson
      ? nativeSendFailure.safeParse(json(attempt.failureJson)).data?.detail
      : undefined
  const providerRetryHash = providerFailure ? endedRequestHash(attempt.failureJson) : undefined
  return {
    phase: confirmedPhase,
    ...(providerRetryHash ? { providerRetryHash } : {}),
    ...(providerFailure ? { providerFailure } : {}),
    ...(inspection && inspection.success && { browserIssue: inspection.data.browserIssue ?? 'INCOMPLETE' }),
    ...(preparationFailure ? { preparationFailure } : {}),
    ...(criteriaSubmissionRejection ? { criteriaSubmissionRejection } : {}),
    criteriaSubmissionInterrupted:
      item.role === 'REQUIREMENT_ANALYZER' &&
      activity === 'RECOVERY' &&
      Boolean(attempt.failureJson && object(json(attempt.failureJson))?.stage === 'CANONICAL_SUBMISSION'),
    id: attempt.id,
    workItemId: item.id,
    role: item.role,
    status: attempt.status,
    dispatchAdapterId: attempt.dispatchAdapterId!,
    startedAt: (attempt.dispatchStartedAt ?? attempt.dispatchReservedAt ?? attempt.startedAt).toISOString(),
    completedAt: attempt.completedAt?.toISOString() ?? null,
    leaseExpiresAt: attempt.leaseExpiresAt.toISOString(),
    needsRecovery: activity === 'RECOVERY',
    running: activity === 'RUNNING',
  }
}

function agentMessageProgress(
  journey: RuntimeObservation,
  activity: NonNullable<QualityJourneyStatusSnapshot['activity']>,
  active: boolean,
): QualityJourneyStatusSnapshot['agentProgress'] {
  const { events: observedEvents, messages } = readAppManagedWorkerProgress({
    journeyId: journey.id,
    targetProjectId: journey.targetProjectId,
    attemptId: activity.id,
  })
  const events: ManagedWorkerProgressKind[] = ['ASSIGNMENT_PREPARED', ...observedEvents]
  if (activity.status === 'COMPLETED' && !activity.needsRecovery && activity.completedAt) events.push('RESULT_RECORDED')
  const stage = agentStageForRole(activity.role)
  return {
    attemptId: activity.id,
    role: activity.role,
    ...(stage ? { stage } : {}),
    events,
    active,
    ...(messages.length ? { messages } : {}),
  }
}

function hasOpenHumanGate(journey: RuntimeObservation, questionCount: number, work: WorkObservation[]) {
  return (
    questionCount > 0 ||
    journey.executionConsents.length > 0 ||
    ['ANALYSIS_REVIEW', 'SCENARIO_REVIEW', 'REPORT_REVIEW'].includes(journey.stage) ||
    work.some(item => ['QUESTION_RAISED', 'WAITING_FOR_INPUT'].includes(item.status))
  )
}

function pendingRuntimeWork(
  work: WorkObservation[],
  attempts: WorkObservation['attempts'],
  hasSession: boolean,
): JourneyRuntimeStatus {
  // A reissued Analysis item retains its completed predecessor until the next claim.
  if (
    attempts.some(
      attempt =>
        attempt.status !== 'COMPLETED' &&
        ['NONSTART_RECONCILED', 'TERMINAL_RECONCILED'].includes(attempt.providerRun?.status ?? ''),
    )
  )
    return 'RECOVERY'

  const queued = work.some(item =>
    [
      'ELIGIBLE',
      'WORK_ITEM_ISSUED',
      'WORKER_REQUESTED',
      'WORKER_STARTED',
      'IN_PROGRESS',
      'REPLACEMENT_REQUESTED',
    ].includes(item.status),
  )
  if (!queued) return 'UNOBSERVED'
  return hasSession ? 'QUEUED' : 'BLOCKED'
}

function lifecycleRuntimeStatus(
  journey: RuntimeObservation,
  unresolvedQuestionCount: number,
  work: WorkObservation[],
): JourneyRuntimeStatus | null {
  if (journey.blockers.length || work.some(item => ['BLOCKED', 'ESCALATED', 'LEASE_EXPIRED'].includes(item.status)))
    return 'BLOCKED'
  return hasOpenHumanGate(journey, unresolvedQuestionCount, work) ? 'WAITING' : null
}

function projectRuntimeStatus(
  journey: RuntimeObservation,
  unresolvedQuestionCount: number,
  now: Date,
): JourneyRuntimeStatus | null {
  if (journey.hostingMode === 'EXTERNAL_LEGACY') return null
  if (journey.hostingMode !== 'APP_SERVER_LOCAL_V1' || journey.status !== 'ACTIVE') return 'RECOVERY'

  const activeIds = stringArray(journey.activeWorkItemIdsJson)
  const work = journey.workItems.filter(item => {
    if (item.cycleId !== journey.activeCycleId) return false
    // A retired assignment's failure remains evidence. Once all local effects are
    // reconciled it should no longer label its successor as stalled.
    const retired = item.status === 'SUPERSEDED' && !activeIds.includes(item.id)
    return (
      !retired ||
      item.attempts.some(
        attempt => attempt.dispatchStartedAt || attempt.dispatchReservedAt || attempt.status === 'DISPATCH_UNRESOLVED',
      )
    )
  })
  const attempts = work.flatMap(item => item.attempts.filter(attempt => attempt.attempt === item.currentAttempt))
  const activity = providerActivity(journey, now)
  if (activity === 'RECOVERY' || attempts.some(attempt => attemptNeedsRecovery(attempt, now))) return 'RECOVERY'
  return (
    lifecycleRuntimeStatus(journey, unresolvedQuestionCount, work) ??
    activity ??
    (attempts.some(attempt => localAttemptActivity(attempt, now) === 'RUNNING') ? 'RUNNING' : null) ??
    pendingRuntimeWork(work, attempts, Boolean(journey.currentCoordinatorSessionId))
  )
}

function preparationReady(journey: RuntimeObservation) {
  if (journey.stage !== 'AUTOMATION') return false
  const work = journey.workItems.find(
    item => item.cycleId === journey.activeCycleId && item.role === 'AUTOMATOR' && item.status !== 'SUPERSEDED',
  )
  if (work?.status !== 'COMPLETED') return false
  const refs = json(work.inputArtifactRefsJson)
  if (!Array.isArray(refs)) return false
  const scenarios = refs.map(object).filter(ref => ref?.kind === 'SCENARIO_REVISION')
  return (
    scenarios.length > 0 &&
    scenarios.every(ref =>
      journey.automationMaterializations?.some(
        row =>
          row.cycleId === journey.activeCycleId &&
          row.workItemId === work.id &&
          row.inputHash === work.inputHash &&
          row.scenarioRevisionId === ref?.revisionId &&
          row.scenarioContentHash === ref.contentHash &&
          hasVerifiedPreparedIntent(row),
      ),
    )
  )
}

function summaryPresentation(journey: RuntimeObservation, now: Date, runtimeStatus?: JourneyRuntimeStatus | null) {
  return projectJourneyPresentation({
    stage: journey.stage,
    status: journey.status,
    runtimeStatus:
      runtimeStatus === undefined
        ? projectRuntimeStatus(journey, stringArray(journey.unresolvedQuestionIdsJson).length, now)
        : runtimeStatus,
    preparationReady: preparationReady(journey),
  })
}

function awaitsInitialAnalysis(journey: RuntimeObservation, runtimeStatus: JourneyRuntimeStatus | null) {
  if (journey.stage !== 'ANALYSIS' || (runtimeStatus !== 'QUEUED' && runtimeStatus !== 'BLOCKED')) return false
  const activeIds = stringArray(journey.activeWorkItemIdsJson)
  return journey.workItems.some(
    item =>
      activeIds.includes(item.id) &&
      item.cycleId === journey.activeCycleId &&
      item.role === 'REQUIREMENT_ANALYZER' &&
      item.status === 'ELIGIBLE' &&
      item.currentAttempt === 0,
  )
}

/**
 * A deliberately small read model for UI observation. It does not construct
 * lifecycle commands, authorize work, or return stored artifact payloads.
 */
export async function getQualityJourneyStatusSnapshot(input: {
  journeyId: string
  targetProjectId: string
}): Promise<QualityJourneyStatusSnapshot> {
  const {
    journey,
    now,
    closed,
    runtimeStatus,
    unresolvedQuestionCount,
    workerAvailability,
    agentMessages,
    browsedPages,
  } = await prisma.$transaction(async tx => {
    const journey = await tx.qualityJourney.findFirst({
      where: { id: input.journeyId, targetProjectId: input.targetProjectId },
      select: { ...statusSelection(input.targetProjectId), designer: { select: { journeyId: true } } },
    })
    if (!journey) throw new ServiceError('Quality Journey was not found in the active project.', 'NOT_FOUND')

    const now = new Date()
    const closed = journey.stage === 'CLOSED' || journey.status === 'CLOSED'
    const unresolvedQuestionCount = stringArray(journey.unresolvedQuestionIdsJson).length
    const runtimeStatus = closed ? null : projectRuntimeStatus(journey, unresolvedQuestionCount, now)
    const workerAvailability =
      awaitsInitialAnalysis(journey, runtimeStatus) || runtimeStatus === 'QUEUED'
        ? await readAppManagedWorkerAvailability(input, tx, now)
        : null
    const agentMessages =
      journey.hostingMode === 'APP_SERVER_LOCAL_V1' ? await readRecentJourneyAgentMessages(input, tx) : undefined
    // Keep the log when design advances beyond the preview. Only publish a verified count, never page data.
    const browser = journey.designer
      ? await readBrowserGrant(tx, input).catch(error => {
          // Invalid optional evidence must not obscure a recovery action or be presented as success.
          if (error instanceof ServiceError || error instanceof SyntaxError || error instanceof ZodError)
            return undefined
          throw error
        })
      : undefined
    const browsedPages =
      browser && browser.cycleId === journey.activeCycleId
        ? browser.pages?.filter(page => page.observed).length
        : undefined
    return {
      journey,
      now,
      closed,
      runtimeStatus,
      unresolvedQuestionCount,
      workerAvailability,
      agentMessages,
      browsedPages,
    }
  })
  const managed = journey.hostingMode === 'APP_SERVER_LOCAL_V1'
  const activity = managed ? currentManagedActivity(journey, now) : null
  const recent = managed ? (activity ?? currentManagedActivity(journey, now, false)) : null
  const agentProgress = recent
    ? agentMessageProgress(journey, recent, Boolean(activity?.running && runtimeStatus === 'RUNNING'))
    : undefined
  return {
    journeyId: journey.id,
    targetProjectId: journey.targetProjectId,
    runtimeStatus,
    observedAt: now.toISOString(),
    closed,
    presentation: summaryPresentation(journey, now, runtimeStatus),
    activity,
    agentMessages,
    ...(agentProgress ? { agentProgress } : {}),
    ...(browsedPages ? { browsedPages } : {}),
    lifecycle: {
      stage: journey.stage,
      status: journey.status,
      version: journey.version,
      stateHash: journey.stateHash,
      activeCycleId: journey.activeCycleId,
      activeRevisionIds: stringRecord(journey.activeRevisionIdsJson),
      analysisReviewHash: journey.analysisReviewHash,
    },
    attention: {
      unresolvedQuestionCount,
      ...(workerAvailability === 'RECONCILIATION' ? { providerReconciliationRequired: true } : {}),
      ...(workerAvailability === 'CAPACITY' ? { managedWorkerCapacityReached: true } : {}),
      awaitingExecutionConsent: Boolean(journey.executionConsents?.length),
      activeBlockers: journey.blockers,
      activeWork: journey.workItems
        .filter(item => !['COMPLETED', 'CANCELLED', 'SUPERSEDED'].includes(item.status))
        .map(({ id, role, status, updatedAt }) => ({
          id,
          role,
          status,
          updatedAt: updatedAt.toISOString(),
        })),
    },
  }
}

/** Read-only, project-scoped summaries for the Journey overview list. The
 * presentation layer receives only stable identifiers and compact projections. */
export async function listQualityJourneys(input: { targetProjectId: string }) {
  const {
    automationMaterializations,
    blockers,
    currentCoordinatorSession,
    executionConsents,
    providerRuns,
    workItems,
  } = statusSelection(input.targetProjectId)
  const journeys = await prisma.qualityJourney.findMany({
    where: { targetProjectId: input.targetProjectId },
    orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
    include: {
      revisions: { orderBy: { revision: 'asc' }, take: 1 },
      _count: { select: { analysisRevisions: true } },
      automationMaterializations,
      blockers,
      currentCoordinatorSession,
      executionConsents,
      providerRuns,
      workItems,
    },
  })

  const now = new Date()
  return journeys.map(journey => ({
    id: journey.id,
    hostingMode: journey.hostingMode,
    presentation: summaryPresentation(journey, now),
    stage: journey.stage,
    status: journey.status,
    activeCycleId: journey.activeCycleId,
    activeRevisionIds: stringRecord(journey.activeRevisionIdsJson),
    unresolvedQuestionIds: stringArray(journey.unresolvedQuestionIdsJson),
    createdAt: journey.createdAt,
    updatedAt: journey.updatedAt,
    requirement: journey.revisions[0]
      ? {
          id: journey.revisions[0].id,
          revision: journey.revisions[0].revision,
          contentHash: journey.revisions[0].contentHash,
          summary: requirementSummary(journey.revisions[0].contentJson),
        }
      : null,
    analysisRevisionCount: journey._count.analysisRevisions,
    activeBlockerCount: journey.blockers.length,
    blockerResponsibleActor: journey.blockers[0]?.responsibleActor ?? null,
    requestedExecutionConsentCount: journey.executionConsents?.length ?? 0,
  }))
}
