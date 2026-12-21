import { backgroundJourney } from '@/services/provider-connection/chatgpt-background'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import { z } from 'zod'
import {
  classifyManagedAnalysisFailure,
  inspectManagedCodexPrerequisites,
  observeManagedAnalysisCleanup,
  runManagedAnalysis,
} from '@/lib/quality-journey/codex-app-server/managed-analysis-sender'
import { assertClaudeCodeJourneyRequest } from '@/services/provider-connection/claude-code-cli'
import { assertCursorJourneyRequest } from '@/services/provider-connection/cursor-acp'
import {
  bindClaudeCodeJourneySender,
  classifyClaudeCodeJourneyFailure,
} from '@/services/provider-connection/claude-code-journey-sender'
import { bindCursorJourney } from '@/services/provider-connection/cursor-connection-service'
import { ServiceError } from '@/services/shared/errors'
import type { Prisma, PrismaClient, QualityJourneyRole } from '@prisma/client'
import { createHash } from 'node:crypto'
import {
  parseManagedWorkerPreferences,
  type ManagedWorkerPreferences,
  type ManagedWorkerProvider,
} from '@/lib/quality-journey/managed-worker-preferences'
import type { ReportManagedProviderProgress } from '@/lib/quality-journey/managed-progress'

import { bindChatGptJourneySender } from './chatgpt-journey-sender'
import { assertChatGptJourneySchema } from './chatgpt-journey-schema'

export type ManagedJourneyProvider = ManagedWorkerProvider
type DispatchCustody = { attemptId: string; signal?: AbortSignal; reportProgress?: ReportManagedProviderProgress }
const claudeDispatchIdentity = z.object({
  executableSha256: z.string().regex(/^[a-f0-9]{64}$/),
  accountFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  protocol: z.literal('claude-code-print/v1'),
})
const cursorDispatchIdentity = z.object({
  bundleSha256: z.string().regex(/^[a-f0-9]{64}$/),
  accountFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  protocol: z.literal('cursor-acp/v1'),
})

export function managedJourneyProvider(journey: { managedWorkerProvider?: string | null }): ManagedJourneyProvider {
  if (journey.managedWorkerProvider === 'CHATGPT') return 'CHATGPT'
  if (journey.managedWorkerProvider === 'CLAUDE_CODE') return 'CLAUDE_CODE'
  if (journey.managedWorkerProvider === 'CURSOR') return 'CURSOR'
  if (journey.managedWorkerProvider === 'CODEX' || journey.managedWorkerProvider == null) return 'CODEX'
  throw new ServiceError('The Journey has an unsupported managed worker provider.', 'CONFLICT')
}

export function managedJourneyProviderEnabled(provider: ManagedJourneyProvider) {
  return provider !== 'CLAUDE_CODE' || process.env.APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED === 'true'
}

export function assertManagedJourneyRequest(provider: ManagedJourneyProvider, prompt: string, schema?: object) {
  if (provider === 'CHATGPT') {
    if (schema) assertChatGptJourneySchema(schema)
    if (Buffer.byteLength(prompt, 'utf8') > 1_000_000)
      throw new ServiceError('The exact Journey prompt exceeds the ChatGPT request budget.', 'CONFLICT')
  }
  if (provider === 'CLAUDE_CODE') assertClaudeCodeJourneyRequest(prompt, schema)
  if (provider === 'CURSOR') assertCursorJourneyRequest(prompt, schema)
}

export async function assertManagedProviderAtReservation(
  tx: Prisma.TransactionClient,
  input: { journeyId: string; targetProjectId: string },
  provider: ManagedJourneyProvider,
  preferences: ManagedWorkerPreferences = {},
  expectedChatGptAccount?: string | null,
) {
  const journey = await tx.qualityJourney.findFirst({
    where: { id: input.journeyId, targetProjectId: input.targetProjectId },
  })
  if (
    !journey ||
    journey.hostingMode !== 'APP_SERVER_LOCAL_V1' ||
    journey.status !== 'ACTIVE' ||
    managedJourneyProvider(journey) !== provider ||
    (provider === 'CHATGPT' &&
      (!expectedChatGptAccount || journey.managedChatGptAccountKey !== expectedChatGptAccount)) ||
    (journey.managedWorkerModel ?? undefined) !== (preferences.managedWorkerModel ?? undefined) ||
    (journey.managedWorkerEffort ?? undefined) !== (preferences.managedWorkerEffort ?? undefined)
  )
    throw new ServiceError('The Journey provider or authority changed before dispatch.', 'CONFLICT')
}

type SessionOwner = {
  journeyId: string
  targetProjectId: string
  coordinatorSessionId: string
  coordinatorGeneration: number
}

// Read before claiming the new assignment. A later failed, cancelled or unconfirmed
// dispatch breaks continuity even when an older successful attempt still exists.
export async function journeyRoleSession(
  client: PrismaClient,
  owner: SessionOwner,
  cycleId: string,
  role: QualityJourneyRole,
) {
  const { journeyId, targetProjectId, coordinatorSessionId: sessionId, coordinatorGeneration } = owner
  const previous = await client.qualityJourneyWorkAttempt.findFirst({
    where: { workItem: { journeyId, targetProjectId, cycleId, role } },
    orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      status: true,
      resultHash: true,
      completedAt: true,
      cancelledAt: true,
      managedDispatchIdentityJson: true,
      sessionBinding: { select: { sessionId: true, coordinatorGeneration: true } },
    },
  })
  const confirmed =
    previous?.status === 'COMPLETED' &&
    previous.completedAt &&
    !previous.cancelledAt &&
    previous.resultHash &&
    previous.sessionBinding?.sessionId === sessionId &&
    previous.sessionBinding.coordinatorGeneration === coordinatorGeneration
  return {
    journeyId,
    targetProjectId,
    role,
    key: createHash('sha256')
      .update(JSON.stringify([targetProjectId, journeyId, cycleId, role, sessionId, coordinatorGeneration]))
      .digest('hex'),
    previous: confirmed ? { turn: previous.id, identity: previous.managedDispatchIdentityJson } : undefined,
  }
}

function chatGptPermission(
  accountKey?: string | null,
  role?: QualityJourneyRole,
  scope?: Awaited<ReturnType<typeof journeyRoleSession>>,
) {
  const permission = backgroundJourney.getStore()
  if (
    permission &&
    (!scope ||
      permission.signal.aborted ||
      permission.account !== accountKey ||
      permission.role !== role ||
      permission.journeyId !== scope.journeyId ||
      permission.targetProjectId !== scope.targetProjectId)
  )
    throw new ServiceError('ChatGPT background access changed. Review this Journey before continuing.', 'CONFLICT')
  return permission
}

/** Bind the selected executable and account before a role claim. No provider fallback is allowed. */
export async function bindManagedJourneySender(
  provider: ManagedJourneyProvider,
  requestedPreferences: ManagedWorkerPreferences = {},
  accountKey?: string | null,
  role?: QualityJourneyRole,
  scope?: Awaited<ReturnType<typeof journeyRoleSession>>,
) {
  if (scope && scope.role !== role) throw new ServiceError('Journey session role changed.', 'CONFLICT')
  const preferences = parseManagedWorkerPreferences(provider, requestedPreferences)
  const runtime = scope && {
    journeyId: scope.journeyId,
    targetProjectId: scope.targetProjectId,
    model: preferences.managedWorkerModel,
    effort: preferences.managedWorkerEffort,
  }
  const continuity = (identity: string, custody?: DispatchCustody) =>
    scope && custody
      ? {
          key: scope.key,
          turn: custody.attemptId,
          previousTurn: scope.previous?.identity === identity ? scope.previous.turn : undefined,
        }
      : undefined
  if (provider === 'CHATGPT') {
    const permission = chatGptPermission(accountKey, role, scope)
    const sender = await bindChatGptJourneySender(accountKey, preferences.managedWorkerModel, runtime, permission)
    const managedDispatchIdentityJson = canonicalContractJson({
      provider,
      protocol: 'chatgpt-plan-responses/v1',
      accountFingerprint: sender.accountKey,
      model: sender.model,
    })
    return {
      provider,
      managedDispatchIdentityJson,
      assertReady: sender.assertCurrentAccount,
      run: (prompt: string, outputSchema?: object, custody?: DispatchCustody) => {
        if (!custody?.signal) throw new ServiceError('Journey dispatch requires its controlled deadline.', 'CONFLICT')
        return sender.run(
          prompt,
          outputSchema,
          custody.signal,
          custody.reportProgress,
          continuity(managedDispatchIdentityJson, custody),
        )
      },
      failureDetail: () =>
        'ChatGPT did not provide a confirmed usable result. Reconcile the original work before retrying.',
      cleanupVerified: () => sender.cleanupVerified(),
    }
  }
  if (provider === 'CLAUDE_CODE') {
    const sender = await bindClaudeCodeJourneySender(runtime)
    const identity = claudeDispatchIdentity.parse(sender.identity)
    const managedDispatchIdentityJson = canonicalContractJson({
      provider,
      executableSha256: identity.executableSha256,
      accountFingerprint: identity.accountFingerprint,
      protocol: identity.protocol,
      ...(preferences.managedWorkerModel ? { model: preferences.managedWorkerModel } : {}),
      ...(preferences.managedWorkerEffort ? { effort: preferences.managedWorkerEffort } : {}),
    })
    return {
      provider,
      managedDispatchIdentityJson,
      run: (prompt: string, outputSchema?: object, custody?: DispatchCustody) =>
        sender.run(
          prompt,
          outputSchema,
          preferences,
          custody?.signal,
          custody?.reportProgress,
          undefined,
          continuity(managedDispatchIdentityJson, custody),
        ),
      failureDetail: classifyClaudeCodeJourneyFailure,
      cleanupVerified: () => sender.cleanupVerified(),
    }
  }
  if (provider === 'CURSOR') {
    const sender = await bindCursorJourney(undefined, role, runtime)
    const identity = cursorDispatchIdentity.parse(sender.identity)
    const managedDispatchIdentityJson = canonicalContractJson({
      provider,
      ...identity,
      ...(preferences.managedWorkerModel ? { model: preferences.managedWorkerModel } : {}),
    })
    return {
      provider,
      managedDispatchIdentityJson,
      run: (prompt: string, outputSchema?: object, custody?: DispatchCustody) =>
        sender.run(
          prompt,
          outputSchema,
          preferences,
          custody?.signal,
          custody?.reportProgress,
          undefined,
          continuity(managedDispatchIdentityJson, custody),
        ),
      failureDetail: () => 'Grok Build sender did not complete; the original outcome may be unknown.',
      cleanupVerified: () => sender.cleanupVerified(),
    }
  }
  const prerequisites = await inspectManagedCodexPrerequisites()
  if (!prerequisites.usableForDispatch)
    throw new ServiceError('Codex setup needs attention before this Journey can continue.', 'CONFLICT')
  return {
    provider,
    managedDispatchIdentityJson:
      preferences.managedWorkerModel || preferences.managedWorkerEffort
        ? canonicalContractJson({
            provider,
            model: preferences.managedWorkerModel ?? 'gpt-6.1-sol',
            effort: preferences.managedWorkerEffort ?? 'medium',
          })
        : null,
    run: (prompt: string, outputSchema?: Record<string, unknown>, custody?: DispatchCustody) =>
      runManagedAnalysis(prompt, outputSchema, custody, preferences),
    failureDetail: classifyManagedAnalysisFailure,
    cleanupVerified: (attemptId: string) => observeManagedAnalysisCleanup(attemptId).state === 'VERIFIED',
  }
}
