import { ownedNativeJourneyPolicyScope, type NativeJourneyPolicyScope } from '@/lib/engine-native/managed-policy-scope'
import { ownedNativeTargetScope } from '@/services/engine-native/managed-https-admission'
import { groupedRunId, preparedRunGroups, preparedRunMembers } from '@/lib/quality-journey/execution-groups'
import { requireCompatibleProjectAutomation } from '@/lib/quality-journey/project-automation-framework'
import { nativePilotTarget } from '@/lib/runtime-capsule/journey-native-plan'
import { verifyCurrentPreparedSavedLocators } from '@/lib/quality-journey/saved-locator-snapshot'
import { assertQualityJourneyMutable, assertQualityJourneyRecoverable } from './quality-journey-terminal'
import { createHash, randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient, QualityJourneyExecutionRerunProposal } from '@prisma/client'
import prisma from '@/config/db-config'
import { assertExecutionStageReady } from './journey-stage-gate'
import { matchesInitialPreparedScenarios } from './quality-journey-prepared-selection'
import { canonicalContractJson } from '@/lib/catalog-contracts'
import {
  hashQualityJourneyExecutionValue,
  qualityJourneyExecutionCancelSchema,
  qualityJourneyExecutionConsentGrantSchema,
  qualityJourneyExecutionConsentRevokeSchema,
  qualityJourneyExecutionConsentScopeSchema,
  qualityJourneyExecutionReadSchema,
  qualityJourneyExecutionReconcileSchema,
  qualityJourneyExecutionStartSchema,
  qualityJourneyRerunApprovalSchema,
  qualityJourneyRerunProposalSchema,
  qualityJourneyRerunStartSchema,
  type QualityJourneyExecutionRuntimeAdapter,
} from '@/lib/quality-journey'
import { ServiceError } from '@/services/shared/errors'
import {
  assertCoordinatorMutationSession,
  assertCoordinatorRecoverySession,
  trustedHumanCoordinatorSession,
  type CoordinatorSessionCredentials,
} from './quality-journey-coordinator-session'
import { freezeJourneyExecutionEnvironment } from '@/lib/quality-journey/execution-environment'
import { classifyJourneyExecutionEffects } from '@/lib/quality-journey/execution-effects'
import { hasUnknownJourneyExecutionOwnership } from '@/services/test-run/test-run-summary'
import { stepInvocationSchema } from '../../../packages/cucumber-runtime/src/step-definitions/contracts'
import { submitDurableQualityJourneyCommandWithBusinessJoinInTransaction } from './quality-journey-service'
import {
  assertJourneyBusinessGroupSupportsNoInvalidationInTransaction,
  readJourneyBusinessEnrollmentKindInTransaction,
  withJourneyBusinessWriteJoinInTransaction,
  type BeforeJourneyBusinessWrite,
} from './quality-journey-business-write-join'
import type { E2BusinessScope } from './quality-journey-e2-retirement-service'
import {
  acquireSharedResourceUseInBusinessGroupInTransaction,
  resolveExecutionCycleUseRequestInTransaction,
  validateActiveSharedResourceUseInTransaction,
} from './quality-journey-shared-resource-use-service'

type Db = PrismaClient | Prisma.TransactionClient
type ChatExecutionOptions = {
  conversationId: string
  requestConsentOnly?: true
  approvalScopeHash?: string
  assertLinked: (tx: Prisma.TransactionClient) => Promise<void>
  assertCurrentApproval?: (tx: Prisma.TransactionClient) => Promise<void>
  recordHumanReply?: (
    tx: Prisma.TransactionClient,
    reservation: { replayed: boolean; executionCycleId: string },
  ) => Promise<void>
}
// Reserved proposal identities retain the Runs consent policy across request paths and reconnects.
const historicalRerunPrefix = 'historical-rerun:'
export const historicalRunRerunKey = (testRunId: string) => historicalRerunPrefix + testRunId

type HistoricalRerunPermission = { mode: 'REQUEST' } | { mode: 'CONFIRM'; scopeHash: string }
type ChatCancellationOptions = {
  conversationId: string
  assertLinked: (tx: Prisma.TransactionClient) => Promise<void>
  recordHumanReply: (
    tx: Prisma.TransactionClient,
    cancellation: { replayed: false; executionCycleId: string },
  ) => Promise<void>
}
export const executionConsentOrder = () => [{ createdAt: 'asc' as const }, { id: 'asc' as const }]
type FrozenPreparedCapsules = Array<
  Awaited<ReturnType<typeof freezePreparedCapsules>>[number] & {
    nativeTarget?: 'playwright' | 'selenium'
    nativePreflight?: 'typed-v1'
    retainedNativeSource?: {
      bindingId: string
      artifactHash: string
      environmentHash: string
      approvalHash: string
      policyScope?: NativeJourneyPolicyScope
      tlsTrustHash?: string
    }
  }
>
type ExecutionReservationReplay = { replayed: true; executionCycleId: string }
type ExecutionReservationReady = {
  journey: Awaited<ReturnType<typeof scopedJourney>>
  requestHash: string
  rerun: boolean
  source: Awaited<ReturnType<typeof loadRerunPredecessor>>
  frozen: FrozenPreparedCapsules
}
const json = (value: unknown) => canonicalContractJson(value)
const hash = (value: unknown) => hashQualityJourneyExecutionValue(value)
const stableId = (prefix: string, ...parts: string[]) =>
  `${prefix}_${createHash('sha256').update(parts.join(':')).digest('hex').slice(0, 24)}`

function defaultRuntimeAdapter(): QualityJourneyExecutionRuntimeAdapter {
  return {
    async start(input) {
      const { startQualityJourneyExecutionRuntime } = await import('./quality-journey-runtime-service')
      await startQualityJourneyExecutionRuntime(input)
    },
    async cancel(input) {
      const { cancelQualityJourneyExecutionRuntime } = await import('./quality-journey-runtime-service')
      await cancelQualityJourneyExecutionRuntime(input)
    },
    async reconcile(input) {
      const { reconcileQualityJourneyExecutionRuntime } = await import('./quality-journey-runtime-service')
      await reconcileQualityJourneyExecutionRuntime(input)
    },
  }
}

let runtimeAdapter: QualityJourneyExecutionRuntimeAdapter = defaultRuntimeAdapter()

export function registerQualityJourneyExecutionRuntimeAdapter(adapter: QualityJourneyExecutionRuntimeAdapter) {
  runtimeAdapter = adapter
}

export function resetQualityJourneyExecutionRuntimeAdapter() {
  runtimeAdapter = defaultRuntimeAdapter()
}

function conflict(message: string) {
  return new ServiceError(message, 'CONFLICT', 409)
}

/** Snapshot original authentication fields before the first await. */
function snapshotExecutionCredentials(
  value: CoordinatorSessionCredentials | undefined,
): CoordinatorSessionCredentials | undefined {
  if (!value || typeof value !== 'object') return value
  return Object.freeze({
    journeyId: value.journeyId,
    targetProjectId: value.targetProjectId,
    coordinatorSessionId: value.coordinatorSessionId,
    coordinatorGeneration: value.coordinatorGeneration,
    coordinatorHandoffId: value.coordinatorHandoffId,
    coordinatorPrincipalId: value.coordinatorPrincipalId,
  })
}

async function executionSharedUseScope(
  tx: Prisma.TransactionClient,
  input: { journeyId: string; targetProjectId: string },
  original: CoordinatorSessionCredentials | undefined,
): Promise<E2BusinessScope | null> {
  if ((await readJourneyBusinessEnrollmentKindInTransaction(tx, input)) === 'LEGACY') return null
  if (
    !original ||
    typeof original !== 'object' ||
    !original.coordinatorSessionId ||
    !original.coordinatorGeneration ||
    original.journeyId !== input.journeyId ||
    original.targetProjectId !== input.targetProjectId
  )
    throw new ServiceError('E2 execution requires the original current coordinator binding.', 'UNAUTHORIZED')
  return {
    journeyId: input.journeyId,
    targetProjectId: input.targetProjectId,
    coordinatorSessionId: original.coordinatorSessionId,
    generation: original.coordinatorGeneration,
    credentials: { ...original, journeyId: original.journeyId, targetProjectId: original.targetProjectId },
  }
}

async function scopedJourney(input: { journeyId: string; targetProjectId: string }, db: Db) {
  const journey = await db.qualityJourney.findFirst({
    where: { id: input.journeyId, targetProjectId: input.targetProjectId },
  })
  if (!journey) throw new ServiceError('Quality Journey target scope was not found.', 'NOT_FOUND', 404)
  return journey
}

async function scopedExecutionCycle(input: { journeyId: string; targetProjectId: string; cycleId: string }, db: Db) {
  await scopedJourney(input, db)
  const cycle = await db.qualityJourneyExecutionCycle.findFirst({
    where: { id: input.cycleId, journeyId: input.journeyId, targetProjectId: input.targetProjectId },
  })
  if (!cycle) throw new ServiceError('Quality Journey execution cycle is outside this target scope.', 'NOT_FOUND', 404)
  return cycle
}

async function freezePreparedCapsules(
  input: { journeyId: string; targetProjectId: string; cycleId: string; preparedRuntimeCapsuleIds: string[] },
  db: Db,
) {
  const rows = await db.qualityJourneyPreparedRuntimeCapsule.findMany({
    where: {
      id: { in: input.preparedRuntimeCapsuleIds },
      journeyId: input.journeyId,
      targetProjectId: input.targetProjectId,
      cycleId: input.cycleId,
      status: 'PREPARED',
    },
    include: { materialization: { include: { targetBindingAssociations: { include: { targetBinding: true } } } } },
  })
  if (rows.length !== input.preparedRuntimeCapsuleIds.length)
    throw conflict('Prepared runtime capsules are missing, foreign, stale, or incomplete.')
  const frozen = await Promise.all(
    rows.map(async row => {
      if (hash(JSON.parse(row.manifestJson)) !== row.manifestHash)
        throw conflict('Prepared runtime capsule manifest hash is invalid.')
      const association = row.materialization.targetBindingAssociations[0]
      if (!association) throw conflict('Prepared runtime capsule lacks its immutable target binding.')
      const binding = association.targetBinding
      const invocations = JSON.parse(binding.bindingJson).testCase.steps.map((step: { invocationJson: string }) =>
        stepInvocationSchema.parse(JSON.parse(step.invocationJson)),
      )
      const definitions = await db.stepDefinition.findMany({
        where: {
          OR: invocations.map((invocation: { step: { id: string; version: string } }) => ({
            id: invocation.step.id,
            version: invocation.step.version,
            status: 'ready',
          })),
        },
      })
      const effects = classifyJourneyExecutionEffects(invocations, definitions)
      const resourceHashes = JSON.parse(binding.resourceHashJson) as unknown
      await verifyCurrentPreparedSavedLocators(
        db,
        input.targetProjectId,
        row.manifestJson,
        Array.isArray(resourceHashes) ? resourceHashes : [],
      )
      return {
        preparedCapsuleId: row.id,
        capsuleHash: row.capsuleHash,
        manifestHash: row.manifestHash,
        manifestJson: row.manifestJson,
        materializationId: row.materializationId,
        scenarioRevisionId: row.materialization.scenarioRevisionId,
        scenarioContentHash: row.materialization.scenarioContentHash,
        targetBindingId: binding.id,
        targetBindingHash: hash(JSON.parse(binding.bindingJson)),
        testCaseId: binding.testCaseId,
        suiteId: binding.suiteId,
        resourceHashes,
        ...effects,
      }
    }),
  )
  return frozen.sort((a, b) => a.preparedCapsuleId.localeCompare(b.preparedCapsuleId))
}

function consentScope(input: {
  journeyId: string
  journeyCycleId: string
  journeyStateHash: string
  targetProjectId: string
  targetFingerprint: string
  environmentId: string
  environmentSnapshotHash: string
  browserEngine: 'CHROMIUM' | 'FIREFOX' | 'WEBKIT'
  automationFramework?: 'PLAYWRIGHT' | 'SELENIUM'
  frozen: FrozenPreparedCapsules
  proposalId?: string
  predecessorExecutionCycleId?: string
  chatConversationId?: string
}) {
  const actions = [...new Set(input.frozen.flatMap(capsule => capsule.actions ?? ['UNKNOWN_FROZEN_EFFECT']))].sort()
  return qualityJourneyExecutionConsentScopeSchema.parse({
    schemaVersion: 'appraise.quality-journey/v1',
    checkpoint: `START_EXECUTION:${input.environmentId}:${input.browserEngine}`,
    ...(input.automationFramework ? { automationFramework: input.automationFramework } : {}),
    ...(input.frozen[0]?.nativeTarget ? { nativeTarget: input.frozen[0].nativeTarget } : {}),
    ...(input.frozen.every(c => c.retainedNativeSource)
      ? {
          nativeSourceHashes: Object.fromEntries(
            input.frozen.map(c => [c.preparedCapsuleId, c.retainedNativeSource!.artifactHash]),
          ),
        }
      : {}),
    ...(input.frozen.every(c => c.retainedNativeSource?.policyScope)
      ? {
          nativePolicyScopes: Object.fromEntries(
            input.frozen.map(c => [c.preparedCapsuleId, c.retainedNativeSource!.policyScope!]),
          ),
        }
      : {}),
    ...(input.frozen.every(c => c.retainedNativeSource?.tlsTrustHash)
      ? {
          nativeTlsTrustHashes: Object.fromEntries(
            input.frozen.map(c => [c.preparedCapsuleId, c.retainedNativeSource!.tlsTrustHash!]),
          ),
        }
      : {}),
    ...(input.frozen[0]?.nativePreflight ? { nativePreflight: input.frozen[0].nativePreflight } : {}),
    targetProjectId: input.targetProjectId,
    targetFingerprint: input.targetFingerprint,
    environmentSnapshotHash: input.environmentSnapshotHash,
    executionInputsHash: hash({
      journeyId: input.journeyId,
      journeyCycleId: input.journeyCycleId,
      journeyStateHash: input.journeyStateHash,
      targetProjectId: input.targetProjectId,
      targetFingerprint: input.targetFingerprint,
      environmentId: input.environmentId,
      environmentSnapshotHash: input.environmentSnapshotHash,
      browserEngine: input.browserEngine,
      ...(input.automationFramework ? { automationFramework: input.automationFramework } : {}),
      frozen: input.frozen,
      proposalId: input.proposalId ?? null,
      predecessorExecutionCycleId: input.predecessorExecutionCycleId ?? null,
      ...(input.chatConversationId ? { chatConversationId: input.chatConversationId, requireConsent: true } : {}),
    }),
    ...(input.chatConversationId
      ? { journeyStateHash: input.journeyStateHash, chatConversationId: input.chatConversationId }
      : {}),
    preparedRuntimeCapsuleIds: input.frozen.map(item => item.preparedCapsuleId),
    actions: actions.length ? actions : ['READ_ONLY_EXECUTION'],
    resourceHashes: Object.fromEntries(input.frozen.map(item => [item.preparedCapsuleId, hash(item.resourceHashes)])),
  })
}

type FrozenRerun = { predecessorExecutionCycleId: string; frozen: FrozenPreparedCapsules }

async function ensureConsent(
  input: {
    journeyId: string
    targetProjectId: string
    consentId?: string
    requestConsentOnly?: true
    approvalScopeHash?: string
    scope: ReturnType<typeof consentScope>
    frozenRerun?: FrozenRerun
    executionCycleId: string
  },
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  const scopeHash = hash(input.scope)
  if (input.approvalScopeHash && (!input.consentId || input.approvalScopeHash !== scopeHash))
    throw conflict('Run permission changed before execution.')
  let consent = await findGrantedExecutionConsent(input, scopeHash, tx)
  if (input.approvalScopeHash && !consent) throw conflict('Run permission is unavailable.')
  if (input.approvalScopeHash && consent?.status === 'REQUESTED')
    consent = await grantExecutionConsentInTransaction(
      {
        journeyId: input.journeyId,
        targetProjectId: input.targetProjectId,
        executionConsentId: consent.id,
        expectedScopeHash: scopeHash,
      },
      tx,
      beforeWrite,
      json(input.scope),
      input.frozenRerun,
    )
  if (!consent) return requestExecutionConsent(input, scopeHash, tx, beforeWrite)
  if (input.requestConsentOnly) return { required: true as const, executionConsentId: consent.id, scopeHash }
  await consumeExecutionConsent(consent, input.scope, scopeHash, tx, beforeWrite, input)
  return { required: false as const, consentId: consent.id }
}

async function findGrantedExecutionConsent(
  input: {
    journeyId: string
    targetProjectId: string
    consentId?: string
  },
  scopeHash: string,
  tx: Prisma.TransactionClient,
) {
  return input.consentId
    ? await tx.qualityJourneyExecutionConsent.findFirst({
        where: { id: input.consentId, journeyId: input.journeyId, targetProjectId: input.targetProjectId },
      })
    : await tx.qualityJourneyExecutionConsent.findFirst({
        where: {
          journeyId: input.journeyId,
          targetProjectId: input.targetProjectId,
          scopeHash,
          status: 'GRANTED',
          usedAt: null,
          revokedAt: null,
          grantSource: 'UI',
          expiresAt: { gt: new Date() },
        },
      })
}

async function requestExecutionConsent(
  input: {
    journeyId: string
    targetProjectId: string
    scope: ReturnType<typeof consentScope>
    executionCycleId: string
  },
  scopeHash: string,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
) {
  const existing = await tx.qualityJourneyExecutionConsent.findFirst({
    where: { journeyId: input.journeyId, scopeHash, status: 'REQUESTED', usedAt: null, revokedAt: null },
  })
  const id = existing?.id ?? stableId('qjec', input.journeyId, scopeHash, input.executionCycleId, randomUUID())
  if (!existing) {
    await beforeWrite(tx, input)
    await tx.qualityJourneyExecutionConsent.create({
      data: {
        id,
        journeyId: input.journeyId,
        targetProjectId: input.targetProjectId,
        scopeJson: json(input.scope),
        scopeHash,
        grantSource: 'UI',
        status: 'REQUESTED',
      },
    })
  }
  return { required: true as const, executionConsentId: id, scopeHash }
}

async function consumeExecutionConsent(
  consent: {
    id: string
    scopeHash: string
    scopeJson: string
    grantSource: string
    status: string
    usedAt: Date | null
    revokedAt: Date | null
    expiresAt: Date | null
  },
  scope: ReturnType<typeof consentScope>,
  scopeHash: string,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  businessScope: { journeyId: string; targetProjectId: string },
) {
  assertConsumableExecutionConsent(consent, scope, scopeHash)
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, businessScope)
  await beforeWrite(tx, businessScope)
  const consumed = await tx.qualityJourneyExecutionConsent.updateMany({
    where: {
      id: consent.id,
      status: 'GRANTED',
      usedAt: null,
      revokedAt: null,
      scopeHash,
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    },
    data: { status: 'CONSUMED', usedAt: new Date() },
  })
  if (consumed.count !== 1) throw new ServiceError('Execution consent was consumed concurrently.', 'UNAUTHORIZED', 403)
}

function assertConsumableExecutionConsent(
  consent: {
    scopeHash: string
    scopeJson: string
    grantSource: string
    status: string
    usedAt: Date | null
    revokedAt: Date | null
    expiresAt: Date | null
  },
  scope: ReturnType<typeof consentScope>,
  scopeHash: string,
) {
  if (consent.scopeHash !== scopeHash || consent.scopeJson !== json(scope) || consent.grantSource !== 'UI')
    throw new ServiceError('Execution consent does not bind this exact checkpoint scope.', 'UNAUTHORIZED', 403)
  if (
    consent.status !== 'GRANTED' ||
    consent.usedAt ||
    consent.revokedAt ||
    (consent.expiresAt && consent.expiresAt <= new Date())
  )
    throw new ServiceError('Execution consent is unavailable.', 'UNAUTHORIZED', 403)
}

async function reserveExecution(
  input: ReturnType<typeof qualityJourneyExecutionStartSchema.parse>,
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  extra: {
    proposalId?: string
    predecessorExecutionCycleId?: string
    allowSubset?: boolean
    historicalPermission?: HistoricalRerunPermission
  } = {},
  coordinatorSession: CoordinatorSessionCredentials | undefined,
  executionScope: E2BusinessScope | null,
  chatOptions?: ChatExecutionOptions,
) {
  const prepared = await prepareExecutionReservation(input, tx, extra, executionScope, chatOptions)
  if (!('journey' in prepared)) return prepared
  if (chatOptions?.assertCurrentApproval) await chatOptions.assertCurrentApproval(tx)
  const { journey, source, requestHash, rerun } = prepared
  let { frozen } = prepared
  await assertExecutionStageReady(
    input,
    { ids: input.preparedRuntimeCapsuleIds, frozen, predecessorExecutionCycleId: source?.id },
    tx,
  )
  if (!extra.allowSubset) await assertInitialPreparedSelection(input, journey, frozen, tx)
  const [environment, target, design] = await Promise.all([
    tx.environment.findFirst({ where: { id: input.environmentId, targetProjectId: input.targetProjectId } }),
    tx.targetProject.findUnique({
      where: { id: input.targetProjectId },
      select: { kind: true, fingerprint: true, automationFramework: true },
    }),
    tx.journeyDesign.findUnique({
      where: { journeyId: input.journeyId },
      select: { targetProjectId: true, environmentId: true },
    }),
  ])
  if (!environment || !target) throw conflict('Execution environment or target is unavailable.')
  if (design && (design.targetProjectId !== input.targetProjectId || design.environmentId !== input.environmentId))
    throw conflict('Run this design only in the exact environment verified for this Journey.')
  if (
    design &&
    (input.browserEngine !== 'CHROMIUM' ||
      environment.credentialState !== 'NONE' ||
      environment.username ||
      environment.passwordEnvironmentVariable ||
      environment.discoveryAuthTransitPolicyJson ||
      (frozen.some(item => item.nativeTarget) &&
        process.env.APPRAISE_ENGINE_NATIVE_JOURNEY_RERUN_QUALIFICATION !== '1'))
  )
    throw conflict('Verified designs require anonymous Chromium in the reviewed environment.')
  const environmentSnapshot = freezeJourneyExecutionEnvironment(environment, target.kind)
  if (
    extra.historicalPermission &&
    (!source ||
      source.cycleId !== journey.activeCycleId ||
      source.environmentId !== environment.id ||
      source.environmentSnapshotHash !== environmentSnapshot.hash ||
      source.targetFingerprint !== target.fingerprint ||
      source.browserEngine !== input.browserEngine)
  )
    throw conflict('The original run target changed. Review the current target in the Journey before rerunning.')
  const retainedNativeMode = process.env.APPRAISE_ENGINE_NATIVE_REVIEW === '1'
  if (retainedNativeMode) {
    if (
      rerun &&
      (process.env.APPRAISE_ENGINE_NATIVE_JOURNEY_RERUN_QUALIFICATION !== '1' ||
        !extra.historicalPermission ||
        !source ||
        frozen.some(item => !item.retainedNativeSource))
    )
      throw conflict('Native Journey historical rerun requires fresh exact retained source permission.')
    if (process.env.APPRAISE_ENGINE_NATIVE_JOURNEY_RUN_QUALIFICATION !== '1')
      throw conflict(
        'Native Journey execution is not qualified for this review build. Review retained source; no legacy runner will be substituted.',
      )
    const engine =
      target.automationFramework === 'PLAYWRIGHT'
        ? 'playwright'
        : target.automationFramework === 'SELENIUM'
          ? 'selenium'
          : null
    const ownedTarget = await ownedNativeTargetScope(environment.baseUrl).catch(() => null)
    if (
      !engine ||
      !ownedTarget ||
      environment.archivedAt ||
      environment.credentialState !== 'NONE' ||
      environment.username ||
      environment.passwordEnvironmentVariable ||
      environment.discoveryAuthTransitPolicyJson ||
      input.browserEngine !== 'CHROMIUM'
    )
      throw conflict(
        'Native Journey qualification requires the exact anonymous owned HTTP or explicitly approved trusted HTTPS target.',
      )
    const { readRetainedJourneyNativePreparation } = await import('@/services/engine-native/journey-native-source')
    const { environmentChoice } = await import('./prepared-native-export')
    const { hasManagedNativePolicy } = await import('@/lib/engine-native/artifact')
    const envHash = environmentChoice(environment).hash
    const sources: FrozenPreparedCapsules = []
    for (const item of frozen) {
      const retained = await readRetainedJourneyNativePreparation(tx, {
        targetProjectId: input.targetProjectId,
        journeyId: input.journeyId,
        capsuleId: item.preparedCapsuleId,
        capsuleHash: item.capsuleHash,
        environmentId: environment.id,
        environmentHash: envHash,
        target: engine,
      })
      const perRequest = retained.plan.permissionMode === 'per-request-v1'
      const policyScope = ownedNativeJourneyPolicyScope(
        engine,
        perRequest,
        ownedTarget.https,
        ownedTarget.direct,
        ownedTarget.https && ownedTarget.session,
      )
      const tlsTrustHash = ownedTarget.https ? ownedTarget.trustHash : undefined
      if (
        rerun &&
        (item.nativeTarget !== engine ||
          item.retainedNativeSource?.bindingId !== retained.binding.id ||
          item.retainedNativeSource.artifactHash !== retained.artifact.artifactHash ||
          item.retainedNativeSource.environmentHash !== envHash ||
          item.retainedNativeSource.approvalHash !== retained.binding.approvalHash ||
          item.retainedNativeSource.policyScope !== policyScope ||
          item.retainedNativeSource.tlsTrustHash !== tlsTrustHash ||
          perRequest)
      )
        throw conflict(
          'The original native Journey source or reviewed target changed; review again. Native mutating reruns remain gated.',
        )
      if (retained.artifact.artifact.extensions?.length || !hasManagedNativePolicy(retained.artifact.artifact))
        throw conflict('Prepare policy-capable native source for this exact approved check.')
      if (
        ownedTarget.https &&
        !ownedTarget.direct &&
        !retained.artifact.artifact.files.some(
          f =>
            f.path === 'owned-https.cjs' ||
            (f.path === 'managed-policy.cjs' && f.source.includes('APPRAISE_NATIVE_HTTPS_TRUST_HASH')),
        )
      )
        throw conflict('Prepare explicitly HTTPS-capable native source for the exact approved check.')
      if (
        ownedTarget.direct &&
        !retained.artifact.artifact.files.some(
          f =>
            (f.path === 'direct-https.cjs' || f.path === 'managed-policy.cjs') &&
            f.source.includes('APPRAISE_NATIVE_DIRECT_HTTPS_TRUST_HASH'),
        )
      )
        throw conflict('Prepare explicitly direct-HTTPS-capable native source for this exact approved check.')
      if (
        ownedTarget.https &&
        ownedTarget.session &&
        !retained.artifact.artifact.files.some(
          f => f.path === 'direct-session.cjs' && f.source.includes('ephemeral-exact-origin-cookie-v1'),
        )
      )
        throw conflict('Prepare separately reviewed native session-custody source.')
      if (perRequest) {
        if (
          process.env.APPRAISE_ENGINE_NATIVE_JOURNEY_PERMISSION_QUALIFICATION !== '1' ||
          frozen.length !== 1 ||
          !retained.plan.changesData ||
          !item.actions.includes('MATERIAL_OR_UNREVIEWED_EFFECT:browser.mouse.click@1') ||
          item.actions.some(
            action =>
              ![
                'MATERIAL_OR_UNREVIEWED_EFFECT:browser.navigation.goto@1',
                'MATERIAL_OR_UNREVIEWED_EFFECT:browser.mouse.click@1',
              ].includes(action),
          ) ||
          !retained.artifact.artifact.files.some(
            f =>
              f.path === 'managed-policy.cjs' &&
              f.source.includes('per-request-v1') &&
              f.source.includes('APPRAISE_NATIVE_PERMISSION_SOCKET'),
          )
        )
          throw conflict('This native check requires a separately qualified exact per-request permission policy.')
      } else if (
        retained.plan.changesData ||
        (!item.harmless &&
          item.actions.some(action => action !== 'MATERIAL_OR_UNREVIEWED_EFFECT:browser.navigation.goto@1'))
      )
        throw conflict(
          'Native Journey fixture execution is limited to reviewed read-only Actions or explicitly qualified one-click permission.',
        )
      sources.push({
        ...item,
        nativeTarget: engine,
        retainedNativeSource: {
          bindingId: retained.binding.id,
          artifactHash: retained.artifact.artifactHash,
          environmentHash: envHash,
          approvalHash: retained.binding.approvalHash,
          ...(policyScope ? { policyScope } : {}),
          ...(tlsTrustHash ? { tlsTrustHash } : {}),
        },
      })
    }
    frozen = sources
  } else requireCompatibleProjectAutomation(input.targetProjectId, target.automationFramework)
  const nativeFrameworkRequested =
    !retainedNativeMode &&
    target.automationFramework === 'PLAYWRIGHT' &&
    process.env.APPRAISE_NATIVE_JOURNEY_PROJECT === input.targetProjectId
  if (!retainedNativeMode && !design && !source && !executionScope && target.kind === 'LOCAL_WORKSPACE') {
    const nativePreflight =
      process.env.APPRAISE_NATIVE_TYPED_PREFLIGHT_PROJECT === input.targetProjectId ? ('typed-v1' as const) : undefined
    const candidates = frozen.map(capsule => {
      const nativeTarget = nativePilotTarget({
        projectId: input.targetProjectId,
        baseUrl: environment.baseUrl,
        browser: input.browserEngine,
        hasCredentials: Boolean(environment.username || environment.passwordEnvironmentVariable),
        manifestJson: capsule.manifestJson,
        resourceHashes: capsule.resourceHashes,
      })
      return nativeTarget ? { ...capsule, nativeTarget, ...(nativePreflight ? { nativePreflight } : {}) } : capsule
    })
    if (candidates.every(capsule => capsule.nativeTarget)) frozen = candidates
  }
  if (nativeFrameworkRequested && frozen.some(capsule => !capsule.nativeTarget)) {
    throw conflict(
      'The selected checks and environment are incompatible with this project’s configured native Playwright runner.',
    )
  }
  for (const capsule of frozen)
    requireCompatibleProjectAutomation(input.targetProjectId, target.automationFramework, capsule.nativeTarget)
  const executionCycleId = stableId('qjex', input.journeyId, input.idempotencyKey)
  const consentRequired =
    Boolean(design || chatOptions || input.executionConsentId) ||
    (rerun && coordinatorSession === trustedHumanCoordinatorSession) ||
    frozen.some(item => item.nativeTarget || !item.harmless)
  const consent = consentRequired
    ? await ensureConsent(
        {
          journeyId: input.journeyId,
          targetProjectId: input.targetProjectId,
          consentId: input.executionConsentId,
          requestConsentOnly: extra.historicalPermission?.mode === 'REQUEST' ? true : chatOptions?.requestConsentOnly,
          approvalScopeHash:
            extra.historicalPermission?.mode === 'CONFIRM'
              ? extra.historicalPermission.scopeHash
              : chatOptions?.approvalScopeHash,
          frozenRerun: source ? { predecessorExecutionCycleId: source.id, frozen } : undefined,
          scope: consentScope({
            journeyId: input.journeyId,
            journeyCycleId: journey.activeCycleId,
            journeyStateHash: journey.stateHash,
            targetProjectId: input.targetProjectId,
            targetFingerprint: target.fingerprint,
            environmentId: input.environmentId,
            environmentSnapshotHash: environmentSnapshot.hash,
            browserEngine: input.browserEngine,
            automationFramework:
              target.automationFramework === 'PLAYWRIGHT' ||
              (retainedNativeMode && target.automationFramework === 'SELENIUM')
                ? target.automationFramework
                : undefined,
            frozen,
            proposalId: extra.proposalId,
            predecessorExecutionCycleId: extra.predecessorExecutionCycleId,
            chatConversationId: chatOptions?.conversationId,
          }),
          executionCycleId,
        },
        tx,
        beforeWrite,
      )
    : null
  if (consent?.required) return { replayed: false, consentRequired: consent }
  // A reservation can dispatch a physical runtime after commit. E2 requires its qualified admission owner.
  await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
  const lifecycle = await reserveRerunLifecycle({
    input,
    journey,
    source,
    extra,
    frozen,
    tx,
    beforeWrite,
    coordinatorSession,
  })
  return persistExecutionReservation({
    input,
    tx,
    extra,
    frozen,
    environmentSnapshot,
    targetFingerprint: target.fingerprint,
    executionCycleId,
    executionJourneyCycleId: lifecycle.cycleId,
    lifecycleStateHash: lifecycle.stateHash,
    requestHash,
    consumedConsentId: consent?.consentId,
    rerun,
    coordinatorSession,
    executionScope,
    beforeWrite,
  })
}

async function prepareExecutionReservation(
  input: ReturnType<typeof qualityJourneyExecutionStartSchema.parse>,
  tx: Prisma.TransactionClient,
  extra: { proposalId?: string; predecessorExecutionCycleId?: string },
  executionScope: E2BusinessScope | null,
  chatOptions?: ChatExecutionOptions,
): Promise<ExecutionReservationReplay | ExecutionReservationReady> {
  const initial = await validateExecutionReservationRequest(input, tx, extra, executionScope, chatOptions)
  if ('replayed' in initial) return initial
  const source = await loadRerunPredecessor(input, tx, extra.predecessorExecutionCycleId)
  const frozen = source
    ? selectFrozenPreparedCapsules(source.preparedCapsulesJson, input.preparedRuntimeCapsuleIds)
    : await freezePreparedCapsules({ ...input, cycleId: initial.journey.activeCycleId }, tx)
  return { ...initial, source, frozen }
}

function selectFrozenPreparedCapsules(snapshotJson: string, selectedIds: string[]): FrozenPreparedCapsules {
  const snapshot = JSON.parse(snapshotJson) as FrozenPreparedCapsules
  const selected = snapshot.filter(capsule => selectedIds.includes(capsule.preparedCapsuleId))
  if (selected.length !== selectedIds.length)
    throw conflict('Rerun selection is outside the predecessor immutable prepared capsule scope.')
  return selected.sort((a, b) => a.preparedCapsuleId.localeCompare(b.preparedCapsuleId))
}

async function validateExecutionReservationRequest(
  input: ReturnType<typeof qualityJourneyExecutionStartSchema.parse>,
  tx: Prisma.TransactionClient,
  extra: { proposalId?: string; predecessorExecutionCycleId?: string },
  executionScope: E2BusinessScope | null,
  chatOptions?: ChatExecutionOptions,
): Promise<ExecutionReservationReplay | Omit<ExecutionReservationReady, 'source' | 'frozen'>> {
  const journey = await scopedJourney(input, tx)
  assertQualityJourneyMutable(journey)
  const rerun = Boolean(extra.proposalId)
  const requestHash = hash({
    input,
    proposalId: extra.proposalId,
    predecessorExecutionCycleId: extra.predecessorExecutionCycleId,
    ...(chatOptions ? { chatConversationId: chatOptions.conversationId } : {}),
  })
  const replay = await tx.qualityJourneyExecutionCycle.findFirst({
    where: { journeyId: input.journeyId, idempotencyKey: input.idempotencyKey },
  })
  if (replay) {
    if (replay.requestHash !== requestHash)
      throw conflict('Execution idempotency key was reused with a different request.')
    if (executionScope) {
      const use = await resolveExecutionCycleUseRequestInTransaction(tx, {
        scope: executionScope,
        executionCycleId: replay.id,
        preparedCapsulesHash: replay.preparedCapsulesHash,
      })
      // Read-only validation, never acquisition/adoption of a missing replay Use.
      await validateActiveSharedResourceUseInTransaction(tx, use)
    }
    return { replayed: true as const, executionCycleId: replay.id }
  }
  if (journey.stateHash !== input.expectedStateHash)
    throw conflict('Quality Journey state changed before execution reservation.')
  if (rerun ? !['TRIAGE', 'REPORT_REVIEW'].includes(journey.stage) : journey.stage !== 'AUTOMATION')
    throw conflict('Quality Journey is not ready to start this execution cycle.')
  return { journey, requestHash, rerun }
}

async function loadRerunPredecessor(
  input: ReturnType<typeof qualityJourneyExecutionStartSchema.parse>,
  tx: Prisma.TransactionClient,
  predecessorExecutionCycleId?: string,
) {
  if (!predecessorExecutionCycleId) return null
  const source = await tx.qualityJourneyExecutionCycle.findFirst({
    where: {
      id: predecessorExecutionCycleId,
      journeyId: input.journeyId,
      targetProjectId: input.targetProjectId,
    },
  })
  if (!source || !['COMPLETED', 'CANCELLED'].includes(source.status))
    throw conflict('Rerun predecessor is not a terminal execution scope.')
  if (hash(JSON.parse(source.preparedCapsulesJson)) !== source.preparedCapsulesHash)
    throw conflict('Rerun predecessor frozen prepared capsule scope is invalid.')
  return source
}

async function assertInitialPreparedSelection(
  input: ReturnType<typeof qualityJourneyExecutionStartSchema.parse>,
  journey: Awaited<ReturnType<typeof scopedJourney>>,
  frozen: FrozenPreparedCapsules,
  tx: Prisma.TransactionClient,
) {
  const allPrepared = await tx.qualityJourneyPreparedRuntimeCapsule.findMany({
    where: {
      journeyId: input.journeyId,
      targetProjectId: input.targetProjectId,
      cycleId: journey.activeCycleId,
      status: 'PREPARED',
    },
    select: { id: true },
  })
  if (json(allPrepared.map(item => item.id).sort()) !== json(input.preparedRuntimeCapsuleIds))
    throw conflict('Initial execution must cover every exact approved prepared runtime capsule.')
  if (
    !(await matchesInitialPreparedScenarios(
      journey,
      frozen.map(item => item.scenarioRevisionId),
      tx,
    ))
  )
    throw conflict('Execution is blocked until every approved scenario has an exact prepared capsule.')
}

async function reserveRerunLifecycle(input: {
  input: ReturnType<typeof qualityJourneyExecutionStartSchema.parse>
  journey: Awaited<ReturnType<typeof scopedJourney>>
  source: { cycleId: string } | null
  extra: { proposalId?: string }
  frozen: FrozenPreparedCapsules
  tx: Prisma.TransactionClient
  beforeWrite: BeforeJourneyBusinessWrite
  coordinatorSession?: CoordinatorSessionCredentials
}) {
  if (!input.extra.proposalId) return { cycleId: input.journey.activeCycleId, stateHash: input.journey.stateHash }
  if (!input.source || input.source.cycleId !== input.journey.activeCycleId)
    throw conflict('Rerun predecessor is not the terminal active execution scope.')
  const cycleId = stableId('qjcycle', input.input.journeyId, input.extra.proposalId)
  const latest = await input.tx.qualityJourneyCycle.findFirst({
    where: { journeyId: input.input.journeyId },
    orderBy: { sequence: 'desc' },
  })
  await input.beforeWrite(input.tx, input.input)
  await input.tx.qualityJourneyCycle.create({
    data: {
      id: cycleId,
      journeyId: input.input.journeyId,
      sequence: (latest?.sequence ?? 0) + 1,
      predecessorCycleId: input.journey.activeCycleId,
      scopeJson: json({
        rerunProposalId: input.extra.proposalId,
        selectedPreparedCapsuleIds: input.frozen.map(item => item.preparedCapsuleId),
      }),
    },
  })
  const command = await submitDurableQualityJourneyCommandWithBusinessJoinInTransaction(
    {
      schemaVersion: 'appraise.quality-journey/v1',
      command: 'START_RERUN_CYCLE',
      commandId: stableId('qjc', cycleId, 'rerun'),
      journeyId: input.input.journeyId,
      targetProjectId: input.input.targetProjectId,
      actor: 'USER',
      expectedStateHash: input.input.expectedStateHash,
      idempotencyKey: `rerun-cycle:${input.input.idempotencyKey}`,
      inputArtifactRefs: [],
      payload: { cycleId },
    },
    input.tx,
    input.beforeWrite,
    true,
    false,
    input.coordinatorSession,
  )
  if (command.outcome !== 'COMMITTED') throw conflict('Rerun lifecycle transition could not be committed.')
  return { cycleId, stateHash: command.successorStateHash }
}

async function persistExecutionReservation(input: {
  input: ReturnType<typeof qualityJourneyExecutionStartSchema.parse>
  tx: Prisma.TransactionClient
  beforeWrite: BeforeJourneyBusinessWrite
  coordinatorSession?: CoordinatorSessionCredentials
  executionScope: E2BusinessScope | null
  extra: { proposalId?: string; predecessorExecutionCycleId?: string }
  frozen: FrozenPreparedCapsules
  environmentSnapshot: ReturnType<typeof freezeJourneyExecutionEnvironment>
  targetFingerprint: string
  executionCycleId: string
  executionJourneyCycleId: string
  lifecycleStateHash: string
  requestHash: string
  consumedConsentId?: string
  rerun: boolean
}) {
  const {
    input: request,
    tx,
    extra,
    frozen,
    environmentSnapshot,
    targetFingerprint,
    executionCycleId,
    executionJourneyCycleId,
    lifecycleStateHash,
    requestHash,
    consumedConsentId,
    rerun,
  } = input
  await input.beforeWrite(tx, request)
  const cycle = await tx.qualityJourneyExecutionCycle.create({
    data: {
      id: executionCycleId,
      journeyId: request.journeyId,
      targetProjectId: request.targetProjectId,
      cycleId: executionJourneyCycleId,
      predecessorExecutionCycleId: extra.predecessorExecutionCycleId,
      preparedCapsulesJson: json(frozen),
      preparedCapsulesHash: hash(frozen),
      environmentId: request.environmentId,
      environmentSnapshotJson: environmentSnapshot.json,
      environmentSnapshotHash: environmentSnapshot.hash,
      environmentSnapshotVersion: environmentSnapshot.version,
      targetFingerprint,
      browserEngine: request.browserEngine,
      stateHash: lifecycleStateHash,
      idempotencyKey: request.idempotencyKey,
      requestHash,
    },
  })
  if (input.executionScope) {
    const use = await resolveExecutionCycleUseRequestInTransaction(tx, {
      scope: input.executionScope,
      executionCycleId: cycle.id,
      preparedCapsulesHash: cycle.preparedCapsulesHash,
    })
    await acquireSharedResourceUseInBusinessGroupInTransaction(tx, use, input.beforeWrite)
  }
  if (consumedConsentId)
    await tx.qualityJourneyExecutionConsent.update({
      where: { id: consumedConsentId },
      data: { executionCycleId: cycle.id },
    })
  for (const { id: bindingId, members } of preparedRunGroups(frozen)) {
    const run = await tx.testRun.create({
      data: {
        id:
          members.length > 1 ? groupedRunId(executionCycleId, members) : stableId('qjtr', executionCycleId, bindingId),
        runId: randomUUID(),
        name:
          members.length > 1
            ? 'Quality Journey · ' + members.length + ' scenarios'
            : `Quality Journey ${request.journeyId} ${members[0]!.scenarioRevisionId}`,
        targetProjectId: request.targetProjectId,
        environmentId: request.environmentId,
        environmentSnapshotJson: environmentSnapshot.json,
        environmentSnapshotHash: environmentSnapshot.hash,
        environmentSnapshotVersion: environmentSnapshot.version,
        browserEngine: request.browserEngine,
        intent: 'QUALITY_JOURNEY',
        status: 'QUEUED',
        result: 'PENDING',
        testCases: {
          create: members.map(capsule => ({ testCaseId: capsule.testCaseId, testSuiteId: capsule.suiteId })),
        },
      },
    })
    await tx.qualityJourneyExecutionTestRun.create({
      data: {
        id: stableId('qjet', executionCycleId, bindingId),
        executionCycleId,
        preparedCapsuleId: bindingId,
        testRunId: run.id,
        runId: run.runId,
      },
    })
  }
  const command = rerun
    ? null
    : await submitDurableQualityJourneyCommandWithBusinessJoinInTransaction(
        {
          schemaVersion: 'appraise.quality-journey/v1',
          command: 'START_EXECUTION',
          commandId: stableId('qjc', executionCycleId, 'start'),
          journeyId: request.journeyId,
          targetProjectId: request.targetProjectId,
          actor: 'RUNNER',
          expectedStateHash: request.expectedStateHash,
          idempotencyKey: `execution:${request.idempotencyKey}`,
          inputArtifactRefs: frozen.map(item => ({
            kind: 'RUNTIME_CAPSULE',
            artifactId: item.preparedCapsuleId,
            contentHash: item.capsuleHash,
          })),
          payload: {
            runtimeCapsuleIds: frozen.map(item => item.preparedCapsuleId),
            ...(consumedConsentId ? { executionConsentId: consumedConsentId } : {}),
          },
        },
        tx,
        input.beforeWrite,
        true,
        false,
        input.coordinatorSession,
      )
  if (command && command.outcome !== 'COMMITTED')
    throw conflict('Execution lifecycle transition could not be committed.')
  if (extra.proposalId)
    await tx.qualityJourneyExecutionRerunProposal.update({
      where: { id: extra.proposalId },
      data: { successorExecutionCycleId: cycle.id, status: 'STARTED' },
    })
  return { replayed: false, executionCycleId }
}

export async function startQualityJourneyExecution(
  value: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
  chatOptions?: ChatExecutionOptions,
) {
  if (chatOptions && coordinatorSession !== trustedHumanCoordinatorSession)
    throw new ServiceError('Chat execution requires a trusted human control.', 'UNAUTHORIZED', 403)
  if (chatOptions && Boolean(chatOptions.requestConsentOnly) === Boolean(chatOptions.approvalScopeHash))
    throw conflict('Chat execution must request or approve one exact permission.')
  if (chatOptions?.recordHumanReply && !chatOptions.approvalScopeHash)
    throw conflict('A human Run permission reply requires the exact approval scope.')
  const originalCredentials = snapshotExecutionCredentials(coordinatorSession)
  const input = qualityJourneyExecutionStartSchema.parse(value)
  const result = await client.$transaction(tx =>
    withJourneyBusinessWriteJoinInTransaction(tx, input, originalCredentials, async beforeWrite => {
      await assertCoordinatorMutationSession(originalCredentials, input, tx)
      if (chatOptions) await chatOptions.assertLinked(tx)
      const executionScope = await executionSharedUseScope(tx, input, originalCredentials)
      const reservation = await reserveExecution(
        input,
        tx,
        beforeWrite,
        {},
        originalCredentials,
        executionScope,
        chatOptions,
      )
      if (chatOptions?.recordHumanReply && 'executionCycleId' in reservation)
        await chatOptions.recordHumanReply(tx, reservation)
      // A reservation replay would otherwise re-enter the runtime adapter after this transaction.
      if ('executionCycleId' in reservation)
        await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
      return reservation
    }),
  )
  if ('consentRequired' in result) return result
  if (!result.executionCycleId) throw conflict('Execution reservation did not produce a cycle identifier.')
  if (!result.replayed || !chatOptions) await runtimeAdapter.start({ executionCycleId: result.executionCycleId })
  return getQualityJourneyExecution(
    { journeyId: input.journeyId, targetProjectId: input.targetProjectId, cycleId: result.executionCycleId },
    client,
  )
}

export async function getQualityJourneyExecution(value: unknown, client: PrismaClient = prisma) {
  const input = qualityJourneyExecutionReadSchema.parse(value)
  await scopedJourney(input, client)
  const cycles = await client.qualityJourneyExecutionCycle.findMany({
    where: { journeyId: input.journeyId, ...(input.cycleId ? { id: input.cycleId } : {}) },
    include: {
      testRuns: {
        include: {
          testRun: {
            select: { status: true, result: true, runtimeCapsuleExecutionAttempt: { select: { failure: true } } },
          },
        },
      },
      evidenceReceipts: true,
    },
    orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
  })
  const discovery = cycles.some(c => c.predecessorExecutionCycleId && c.status === 'RESERVED')
    ? await client.journeyDesign.findFirst({
        where: { journeyId: input.journeyId, targetProjectId: input.targetProjectId },
        select: { status: true },
      })
    : null
  const [consents, proposals] = await Promise.all([
    client.qualityJourneyExecutionConsent.findMany({
      where: { journeyId: input.journeyId },
      orderBy: executionConsentOrder(),
    }),
    client.qualityJourneyExecutionRerunProposal.findMany({
      where: { journeyId: input.journeyId },
      orderBy: { createdAt: 'asc' },
    }),
  ])
  return {
    cycles: cycles.map(cycle => ({
      id: cycle.id,
      status: cycle.status,
      ...(discovery &&
        cycle.predecessorExecutionCycleId &&
        cycle.status === 'RESERVED' && { retryDiscovery: discovery.status }),
      environmentId: cycle.environmentId,
      browserEngine: cycle.browserEngine,
      testRuns: cycle.testRuns.map(binding => {
        const scenarioRevisionIds = preparedRunMembers(
          JSON.parse(cycle.preparedCapsulesJson) as Array<{ preparedCapsuleId: string; scenarioRevisionId: string }>,
          binding.preparedCapsuleId,
          binding.testRunId,
        ).map(m => m.scenarioRevisionId)
        return {
          testRunId: binding.testRunId,
          runId: binding.runId,
          status: binding.testRun.status,
          bindingStatus: binding.status,
          result: binding.testRun.result,
          scenarioRevisionId: scenarioRevisionIds.length === 1 ? scenarioRevisionIds[0]! : null,
          ...(scenarioRevisionIds.length > 1 && { scenarioRevisionIds }),
          ...(hasUnknownJourneyExecutionOwnership(cycle.status, binding.status, {
            ...binding.testRun,
            runId: binding.runId,
          })
            ? { diagnostic: { code: 'OWNERSHIP_LOST', duplicateLaunchPrevented: true } }
            : {}),
        }
      }),
      evidence: cycle.evidenceReceipts.map(receipt => ({ id: receipt.id, receiptHash: receipt.receiptHash })),
    })),
    consents: consents.map(consent => ({
      id: consent.id,
      scopeHash: consent.scopeHash,
      status: consent.status,
      reason: consent.reason,
      grantedAt: consent.grantedAt?.getTime() ?? null,
      expiresAt: consent.expiresAt?.getTime() ?? null,
      usedAt: consent.usedAt?.getTime() ?? null,
      revokedAt: consent.revokedAt?.getTime() ?? null,
      executionCycleId: consent.executionCycleId,
      scope: JSON.parse(consent.scopeJson),
    })),
    proposals: proposals.map(proposal => ({
      id: proposal.id,
      proposalHash: proposal.proposalHash,
      status: proposal.status,
      reason: proposal.reason,
      selectedScenarioRevisionIds: JSON.parse(proposal.selectedScenariosJson),
    })),
  }
}

async function mutableExecutionConsent(
  input: { journeyId: string; targetProjectId: string; executionConsentId: string },
  tx: Prisma.TransactionClient,
) {
  assertQualityJourneyMutable(await scopedJourney(input, tx))
  return tx.qualityJourneyExecutionConsent.findFirst({
    where: { id: input.executionConsentId, journeyId: input.journeyId, targetProjectId: input.targetProjectId },
  })
}

async function grantExecutionConsentInTransaction(
  input: { journeyId: string; targetProjectId: string; executionConsentId: string; expectedScopeHash: string },
  tx: Prisma.TransactionClient,
  beforeWrite: BeforeJourneyBusinessWrite,
  expectedScopeJson?: string,
  frozenRerun?: FrozenRerun,
) {
  const consent = await mutableExecutionConsent(input, tx)
  if (
    !consent ||
    consent.scopeHash !== input.expectedScopeHash ||
    (expectedScopeJson && consent.scopeJson !== expectedScopeJson) ||
    consent.grantSource !== 'UI' ||
    consent.revokedAt
  )
    throw conflict('Execution consent cannot be granted for this scope.')
  const scope = qualityJourneyExecutionConsentScopeSchema.parse(JSON.parse(consent.scopeJson))
  const journey = await scopedJourney(input, tx)
  if (scope.journeyStateHash && scope.journeyStateHash !== journey.stateHash)
    throw conflict('Execution consent belongs to an earlier Journey state.')
  const granted = consent.status === 'GRANTED' && consent.expiresAt && consent.expiresAt > new Date()
  if (!granted && consent.status !== 'REQUESTED') throw conflict('Execution consent cannot be granted for this scope.')
  await assertExecutionStageReady(input, { ids: scope.preparedRuntimeCapsuleIds, ...frozenRerun }, tx)
  if (granted) return consent
  await beforeWrite(tx, input)
  const changed = await tx.qualityJourneyExecutionConsent.updateMany({
    where: { id: consent.id, status: 'REQUESTED', revokedAt: null },
    data: { status: 'GRANTED', grantedAt: new Date(), expiresAt: new Date(Date.now() + 15 * 60_000) },
  })
  if (changed.count !== 1) throw conflict('Execution consent changed while granting permission.')
  return tx.qualityJourneyExecutionConsent.findUniqueOrThrow({ where: { id: consent.id } })
}

export async function grantQualityJourneyExecutionConsent(
  value: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const input = qualityJourneyExecutionConsentGrantSchema.parse(value)
  return client.$transaction(tx =>
    withJourneyBusinessWriteJoinInTransaction(tx, input, coordinatorSession, async beforeWrite => {
      await assertCoordinatorMutationSession(coordinatorSession, input, tx)
      return grantExecutionConsentInTransaction(input, tx, beforeWrite)
    }),
  )
}

export async function revokeQualityJourneyExecutionConsent(
  value: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const input = qualityJourneyExecutionConsentRevokeSchema.parse(value)
  return client.$transaction(async tx => {
    await assertCoordinatorRecoverySession(coordinatorSession, input, tx)
    const consent = await mutableExecutionConsent(input, tx)
    if (!consent || consent.scopeHash !== input.expectedScopeHash || consent.grantSource !== 'UI')
      throw conflict('Execution consent cannot be revoked for this scope.')
    if (consent.status === 'REVOKED' && consent.revokedAt) return consent
    if (!['REQUESTED', 'GRANTED'].includes(consent.status) || consent.usedAt || consent.executionCycleId)
      throw conflict('Consumed execution consent requires execution cancellation.')
    // Consent revocation needs its exact E2 invalidator owner; this is not business admission.
    await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
    const changed = await tx.qualityJourneyExecutionConsent.updateMany({
      where: { id: consent.id, status: consent.status, usedAt: null, revokedAt: null, executionCycleId: null },
      data: { status: 'REVOKED', revokedAt: new Date() },
    })
    if (changed.count !== 1) throw conflict('Execution consent changed during revocation.')
    return tx.qualityJourneyExecutionConsent.findUniqueOrThrow({ where: { id: consent.id } })
  })
}

export async function cancelQualityJourneyExecution(
  value: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
  chatOptions?: ChatCancellationOptions,
) {
  if (chatOptions && coordinatorSession !== trustedHumanCoordinatorSession)
    throw new ServiceError('Chat cancellation requires a trusted human control.', 'UNAUTHORIZED', 403)
  const input = qualityJourneyExecutionCancelSchema.parse(value)
  if (chatOptions) {
    const { conversationId, assertLinked, recordHumanReply } = chatOptions
    if (!input.cycleId || input.testRunIds)
      throw conflict('Chat cancellation requires one explicit whole execution cycle.')
    const cancellation = await client.$transaction(async tx => {
      const journey = await scopedJourney(input, tx)
      const requestHash = hash({ source: 'SAVED_CHAT_STOP', conversationId, input })
      const replay = await tx.qualityJourneyExecutionCancellationReceipt.findFirst({
        where: { journeyId: input.journeyId, idempotencyKey: input.idempotencyKey },
      })
      if (replay) {
        if (replay.requestHash !== requestHash)
          throw conflict('Cancellation idempotency key was reused with a different request.')
        return { replayed: true as const, executionCycleId: replay.executionCycleId }
      }
      await assertCoordinatorRecoverySession(coordinatorSession, input, tx)
      await assertLinked(tx)
      assertQualityJourneyRecoverable(journey)
      const activeBlocker = await tx.qualityJourneyBlocker.findFirst({
        where: { journeyId: journey.id, status: 'ACTIVE' },
        select: { id: true },
      })
      if (
        journey.status !== 'ACTIVE' ||
        journey.stage !== 'EXECUTION' ||
        journey.hostingMode === 'EXTERNAL_LEGACY' ||
        activeBlocker
      )
        throw conflict('Open Activity in the active Journey to stop this run.')
      if (journey.stateHash !== input.expectedStateHash)
        throw conflict('Quality Journey state changed before cancellation.')
      const latest = await tx.qualityJourneyExecutionCycle.findFirst({
        where: { journeyId: input.journeyId, targetProjectId: input.targetProjectId },
        include: {
          testRuns: {
            include: {
              testRun: { select: { status: true, runtimeCapsuleExecutionAttempt: { select: { failure: true } } } },
            },
          },
        },
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      })
      if (!latest || latest.id !== input.cycleId)
        throw conflict('The reviewed execution cycle is no longer the latest cycle.')
      if (latest.status !== 'RESERVED' && latest.status !== 'RUNNING')
        throw conflict('The reviewed execution cycle is no longer active.')
      if (
        latest.testRuns.some(binding =>
          hasUnknownJourneyExecutionOwnership(latest.status, binding.status, {
            ...binding.testRun,
            runId: binding.runId,
          }),
        )
      )
        throw conflict('Execution ownership is uncertain; use the existing manual recovery control.')
      // Chat Stop always covers the whole reviewed cycle; the manual partial-run path remains separate.
      await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
      const changed = await tx.qualityJourneyExecutionCycle.updateMany({
        where: {
          id: latest.id,
          journeyId: input.journeyId,
          targetProjectId: input.targetProjectId,
          status: latest.status,
        },
        data: { status: 'CANCELLING', cancellationReason: input.reason },
      })
      if (changed.count !== 1) throw conflict('Execution status changed before cancellation.')
      await tx.qualityJourneyExecutionCancellationReceipt.create({
        data: {
          id: stableId('qjecr', input.journeyId, input.idempotencyKey),
          journeyId: input.journeyId,
          executionCycleId: latest.id,
          idempotencyKey: input.idempotencyKey,
          requestHash,
        },
      })
      const result = { replayed: false as const, executionCycleId: latest.id }
      await recordHumanReply(tx, result)
      return result
    })
    if (!cancellation.replayed) {
      try {
        await runtimeAdapter.cancel({ executionCycleId: cancellation.executionCycleId, reason: input.reason })
      } catch {
        // The committed request may have reached the adapter. Preserve its observed status for manual recovery.
      }
    }
    return getQualityJourneyExecution(
      { journeyId: input.journeyId, targetProjectId: input.targetProjectId, cycleId: cancellation.executionCycleId },
      client,
    )
  }
  const cycle = await client.$transaction(async tx => {
    await assertCoordinatorRecoverySession(coordinatorSession, input, tx)
    const journey = await scopedJourney(input, tx)
    assertQualityJourneyRecoverable(journey)
    const requestHash = hash(input)
    const replay = await tx.qualityJourneyExecutionCancellationReceipt.findFirst({
      where: { journeyId: input.journeyId, idempotencyKey: input.idempotencyKey },
      include: { executionCycle: true },
    })
    if (replay) {
      if (replay.requestHash !== requestHash)
        throw conflict('Cancellation idempotency key was reused with a different request.')
      // Replay currently re-enters the physical adapter after this transaction.
      await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
      return replay.executionCycle
    }
    if (journey.stateHash !== input.expectedStateHash)
      throw conflict('Quality Journey state changed before cancellation.')
    const target = await tx.qualityJourneyExecutionCycle.findFirst({
      where: {
        journeyId: input.journeyId,
        ...(input.cycleId ? { id: input.cycleId } : {}),
        status: { in: ['RESERVED', 'RUNNING', 'CANCELLING', 'CANCELLED'] },
      },
      orderBy: { startedAt: 'desc' },
    })
    if (!target) throw conflict('No active Quality Journey execution exists.')
    const cancelsWholeCycle = await cancelsEntireExecutionCycle(target.id, input.testRunIds, tx)
    // Keep cancellation separate from ordinary business until its exact latch/control route is integrated.
    await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
    if (cancelsWholeCycle && (target.status === 'RESERVED' || target.status === 'RUNNING'))
      await tx.qualityJourneyExecutionCycle.update({
        where: { id: target.id },
        data: { status: 'CANCELLING', cancellationReason: input.reason },
      })
    await tx.qualityJourneyExecutionCancellationReceipt.create({
      data: {
        id: stableId('qjecr', input.journeyId, input.idempotencyKey),
        journeyId: input.journeyId,
        executionCycleId: target.id,
        idempotencyKey: input.idempotencyKey,
        requestHash,
      },
    })
    return target
  })
  await runtimeAdapter.cancel({ executionCycleId: cycle.id, testRunIds: input.testRunIds, reason: input.reason })
  return getQualityJourneyExecution(
    { journeyId: input.journeyId, targetProjectId: input.targetProjectId, cycleId: cycle.id },
    client,
  )
}

async function cancelsEntireExecutionCycle(
  executionCycleId: string,
  testRunIds: string[] | undefined,
  tx: Prisma.TransactionClient,
) {
  if (!testRunIds?.length) return true
  const [found, total] = await Promise.all([
    tx.qualityJourneyExecutionTestRun.count({ where: { executionCycleId, testRunId: { in: testRunIds } } }),
    tx.qualityJourneyExecutionTestRun.count({ where: { executionCycleId } }),
  ])
  if (found !== testRunIds.length) throw conflict('Cancellation test-run selection is outside this execution cycle.')
  return found === total
}

export async function reconcileQualityJourneyExecution(
  value: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const input = qualityJourneyExecutionReconcileSchema.parse(value)
  const cycle = await client.$transaction(async tx => {
    await assertCoordinatorRecoverySession(coordinatorSession, input, tx)
    assertQualityJourneyRecoverable(await scopedJourney(input, tx))
    const current = await scopedExecutionCycle(input, tx)
    // The outer adapter can publish terminal effects; it is not an inert evidence read.
    await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
    return current
  })
  await runtimeAdapter.reconcile({ executionCycleId: cycle.id })
  return getQualityJourneyExecution(
    { journeyId: input.journeyId, targetProjectId: input.targetProjectId, cycleId: input.cycleId },
    client,
  )
}

export async function proposeQualityJourneyRerun(
  value: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const input = qualityJourneyRerunProposalSchema.parse(value)
  return client.$transaction(tx =>
    withJourneyBusinessWriteJoinInTransaction(tx, input, coordinatorSession, async beforeWrite => {
      await assertCoordinatorMutationSession(coordinatorSession, input, tx)
      assertQualityJourneyMutable(await scopedJourney(input, tx))
      const source = await tx.qualityJourneyExecutionCycle.findFirst({
        where: {
          id: input.sourceCycleId,
          journeyId: input.journeyId,
          targetProjectId: input.targetProjectId,
          status: { in: ['COMPLETED', 'CANCELLED'] },
        },
        include: { evidenceReceipts: true },
      })
      if (!source) throw conflict('Rerun predecessor must be a terminal execution cycle.')
      const receiptIds = source.evidenceReceipts.map(item => item.id).sort()
      if (json(receiptIds) !== json(input.sourceEvidenceReceiptIds))
        throw conflict('Rerun scope must name exactly the predecessor evidence receipts.')
      const selectedScenarioRevisionIds = JSON.parse(source.preparedCapsulesJson).map(
        (capsule: { scenarioRevisionId: string }) => capsule.scenarioRevisionId,
      )
      if (!input.selectedScenarioRevisionIds.every(id => selectedScenarioRevisionIds.includes(id)))
        throw conflict('Rerun selection is outside the predecessor immutable execution scope.')
      const requestHash = hash(input)
      const existing = await tx.qualityJourneyExecutionRerunProposal.findFirst({
        where: { journeyId: input.journeyId, idempotencyKey: input.idempotencyKey },
      })
      if (existing) {
        if (existing.requestHash !== requestHash) throw conflict('Rerun proposal idempotency key was reused.')
        return existing
      }
      const reportBinding = await currentRerunReportBinding(input.journeyId, source.id, tx)
      const proposal = {
        ...reportBinding,
        sourceCycleId: input.sourceCycleId,
        sourceEvidenceReceiptIds: input.sourceEvidenceReceiptIds,
        selectedScenarioRevisionIds: input.selectedScenarioRevisionIds,
        reason: input.reason,
      }
      await beforeWrite(tx, input)
      return tx.qualityJourneyExecutionRerunProposal.create({
        data: {
          id: stableId('qjrp', input.journeyId, input.idempotencyKey),
          journeyId: input.journeyId,
          targetProjectId: input.targetProjectId,
          sourceExecutionCycleId: input.sourceCycleId,
          ...reportBinding,
          sourceEvidenceJson: json(input.sourceEvidenceReceiptIds),
          selectedScenariosJson: json(input.selectedScenarioRevisionIds),
          reason: input.reason,
          proposalHash: hash(proposal),
          idempotencyKey: input.idempotencyKey,
          requestHash,
        },
      })
    }),
  )
}

async function recordRerunApproval(
  proposal: QualityJourneyExecutionRerunProposal,
  feedback: string,
  tx: Prisma.TransactionClient,
) {
  if (proposal.reportRevisionId)
    await tx.qualityJourneyReportReview.create({
      data: {
        id: stableId('qjrr', proposal.id),
        journeyId: proposal.journeyId,
        reportRevisionId: proposal.reportRevisionId,
        kind: 'RERUN_APPROVED',
        feedback,
        idempotencyKey: `rerun:${proposal.id}`,
        requestHash: hash({ proposalId: proposal.id, proposalHash: proposal.proposalHash }),
      },
    })
  return tx.qualityJourneyExecutionRerunProposal.update({
    where: { id: proposal.id },
    data: { status: 'APPROVED', approvedAt: new Date() },
  })
}

export async function approveQualityJourneyRerun(
  value: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
) {
  const input = qualityJourneyRerunApprovalSchema.parse(value)
  return client.$transaction(tx =>
    withJourneyBusinessWriteJoinInTransaction(tx, input, coordinatorSession, async beforeWrite => {
      await assertCoordinatorMutationSession(coordinatorSession, input, tx)
      assertQualityJourneyMutable(await scopedJourney(input, tx))
      const proposal = await tx.qualityJourneyExecutionRerunProposal.findFirst({
        where: { id: input.proposalId, journeyId: input.journeyId, targetProjectId: input.targetProjectId },
      })
      if (!proposal || proposal.proposalHash !== input.expectedProposalHash || proposal.status !== 'PROPOSED')
        throw conflict('Rerun proposal cannot be approved.')
      if (proposal.idempotencyKey.startsWith(historicalRerunPrefix))
        throw new ServiceError('Confirm the fresh run permission on the original saved run.', 'UNAUTHORIZED', 403)
      await assertRerunReportCurrent(proposal, tx)
      await beforeWrite(tx, input)
      return recordRerunApproval(proposal, input.reason ?? proposal.reason, tx)
    }),
  )
}

export async function startQualityJourneyRerun(
  value: unknown,
  client: PrismaClient = prisma,
  coordinatorSession?: CoordinatorSessionCredentials,
  historicalPermission?: HistoricalRerunPermission,
) {
  if (historicalPermission && coordinatorSession !== trustedHumanCoordinatorSession)
    throw new ServiceError('Rerun permission requires an explicit UI decision.', 'UNAUTHORIZED', 403)
  const originalCredentials = snapshotExecutionCredentials(coordinatorSession)
  const input = qualityJourneyRerunStartSchema.parse(value)
  const result = await client.$transaction(tx =>
    withJourneyBusinessWriteJoinInTransaction(tx, input, originalCredentials, async beforeWrite => {
      await assertCoordinatorMutationSession(originalCredentials, input, tx)
      const executionScope = await executionSharedUseScope(tx, input, originalCredentials)
      const proposal = await tx.qualityJourneyExecutionRerunProposal.findFirst({
        where: { id: input.proposalId, journeyId: input.journeyId, targetProjectId: input.targetProjectId },
      })
      if (!proposal)
        throw new ServiceError('A persisted UI approval is required before rerunning.', 'UNAUTHORIZED', 403)
      const historical = proposal.idempotencyKey.startsWith(historicalRerunPrefix)
      if (
        historical !== Boolean(historicalPermission) ||
        (historical && input.idempotencyKey !== proposal.idempotencyKey)
      )
        throw new ServiceError('Confirm the fresh run permission on the original saved run.', 'UNAUTHORIZED', 403)
      if (historicalPermission?.mode === 'CONFIRM' && !input.executionConsentId)
        throw new ServiceError('The reviewed run permission is required.', 'UNAUTHORIZED', 403)
      if (!(historical && proposal.status === 'PROPOSED') && !['APPROVED', 'STARTED'].includes(proposal.status))
        throw new ServiceError('A persisted UI approval is required before rerunning.', 'UNAUTHORIZED', 403)
      if (proposal.status === 'STARTED') {
        const successor = await tx.qualityJourneyExecutionCycle.findFirst({
          where: {
            id: proposal.successorExecutionCycleId ?? '',
            journeyId: input.journeyId,
            targetProjectId: input.targetProjectId,
          },
          select: { idempotencyKey: true },
        })
        if (successor?.idempotencyKey !== input.idempotencyKey)
          throw conflict('This approved rerun already has a recorded attempt. Check its activity.')
      } else {
        await assertRerunReportCurrent(proposal, tx)
        if (historicalPermission?.mode === 'CONFIRM' && proposal.status === 'PROPOSED') {
          // Consent consumption, the report verdict and the successor reservation commit together.
          await beforeWrite(tx, input)
          await recordRerunApproval(proposal, proposal.reason, tx)
        }
      }
      const source = await tx.qualityJourneyExecutionCycle.findUniqueOrThrow({
        where: { id: proposal.sourceExecutionCycleId },
      })
      const frozen = JSON.parse(source.preparedCapsulesJson) as Array<{
        preparedCapsuleId: string
        scenarioRevisionId: string
      }>
      const selected = JSON.parse(proposal.selectedScenariosJson) as string[]
      const preparedRuntimeCapsuleIds = frozen
        .filter(item => selected.includes(item.scenarioRevisionId))
        .map(item => item.preparedCapsuleId)
        .sort()
      if (!preparedRuntimeCapsuleIds.length)
        throw conflict('Rerun approval does not select any frozen prepared capsule.')
      const reservation = await reserveExecution(
        {
          journeyId: input.journeyId,
          targetProjectId: input.targetProjectId,
          preparedRuntimeCapsuleIds,
          environmentId: input.environmentId,
          browserEngine: input.browserEngine,
          executionConsentId: input.executionConsentId,
          expectedStateHash: input.expectedStateHash,
          idempotencyKey: input.idempotencyKey,
        },
        tx,
        beforeWrite,
        { proposalId: proposal.id, predecessorExecutionCycleId: source.id, allowSubset: true, historicalPermission },
        originalCredentials,
        executionScope,
      )
      if (historicalPermission?.mode === 'CONFIRM' && 'consentRequired' in reservation)
        throw conflict('The reviewed run permission could not be consumed.')
      if ('executionCycleId' in reservation)
        await assertJourneyBusinessGroupSupportsNoInvalidationInTransaction(tx, input)
      return reservation
    }),
  )
  if ('consentRequired' in result) return result
  if (!result.executionCycleId) throw conflict('Rerun reservation did not produce a cycle identifier.')
  if (!result.replayed && !(await client.journeyDesign.findUnique({ where: { journeyId: input.journeyId } })))
    await runtimeAdapter.start({ executionCycleId: result.executionCycleId })
  return getQualityJourneyExecution(
    { journeyId: input.journeyId, targetProjectId: input.targetProjectId, cycleId: result.executionCycleId },
    client,
  )
}

export async function rediscoverApprovedRerun(
  value: unknown,
  client: PrismaClient = prisma,
  session?: CoordinatorSessionCredentials,
) {
  await (
    await authorizeApprovedRerun(value, client, session)
  )()
}

/** Records the person's permission at once. The returned work checks the pages again, then starts the run. */
export async function authorizeApprovedRerun(
  value: unknown,
  client: PrismaClient = prisma,
  session?: CoordinatorSessionCredentials,
) {
  if (session !== trustedHumanCoordinatorSession)
    throw new ServiceError('Browser permission requires a UI decision.', 'UNAUTHORIZED', 403)
  const input = qualityJourneyExecutionReconcileSchema
    .extend({ expectedStateHash: qualityJourneyExecutionStartSchema.shape.expectedStateHash })
    .parse(value)
  const { authorizeRetryDiscovery } = await import('./journey-rerun-discovery')
  const inspect = await authorizeRetryDiscovery(input, client)
  return async () => {
    await inspect()
    await runtimeAdapter.start({ executionCycleId: input.cycleId })
  }
}

async function currentRerunReportBinding(
  journeyId: string,
  sourceExecutionCycleId: string,
  tx: Prisma.TransactionClient,
  approvedProposal?: { id: string; proposalHash: string },
) {
  const journey = await tx.qualityJourney.findUniqueOrThrow({ where: { id: journeyId } })
  if (journey.stage !== 'REPORT_REVIEW') return { reportRevisionId: null, reportHash: null }
  const report = await tx.qualityJourneyTriageReport.findFirst({
    where: { id: journey.activeTriageReportId ?? '', journeyId },
    include: { assignment: true, review: true },
  })
  if (
    !report ||
    !rerunReviewIsCurrent(report, approvedProposal) ||
    report.assignment.executionCycleId !== sourceExecutionCycleId
  )
    throw conflict('Report-review reruns must bind the current report and its exact execution cycle.')
  return { reportRevisionId: report.id, reportHash: report.contentHash }
}

function rerunReviewIsCurrent(
  report: { review: { kind: string; requestHash: string } | null },
  approvedProposal?: { id: string; proposalHash: string },
) {
  if (!approvedProposal) return !report.review
  return (
    report.review?.kind === 'RERUN_APPROVED' &&
    report.review.requestHash === hash({ proposalId: approvedProposal.id, proposalHash: approvedProposal.proposalHash })
  )
}

async function assertRerunReportCurrent(
  proposal: {
    id: string
    proposalHash: string
    status: string
    journeyId: string
    sourceExecutionCycleId: string
    reportRevisionId: string | null
    reportHash: string | null
  },
  tx: Prisma.TransactionClient,
) {
  const current = await currentRerunReportBinding(
    proposal.journeyId,
    proposal.sourceExecutionCycleId,
    tx,
    proposal.status === 'APPROVED' ? proposal : undefined,
  )
  if (proposal.reportRevisionId !== current.reportRevisionId || proposal.reportHash !== current.reportHash)
    throw conflict('Rerun report approval is stale; propose and approve the current report scope.')
}
