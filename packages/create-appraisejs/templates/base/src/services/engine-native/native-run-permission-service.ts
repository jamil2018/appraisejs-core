import {
  isNativeJourneyPermissionScope,
  isNativeHttpsPolicyScope,
  isNativeDirectHttpsPolicyScope,
  isNativeDirectSessionScope,
} from '@/lib/engine-native/managed-policy-scope'
import type { EngineNativeQualificationReceipt, Prisma, PrismaClient } from '@prisma/client'
import { hashRuntimeCapsuleValue } from '@/lib/runtime-capsule/contracts'
import { qualityJourneyExecutionConsentScopeSchema } from '@/lib/quality-journey/execution-contracts'
import {
  nativeCredentialLoginClickId,
  nativeCredentialLoginPath,
  isNativeCredentialLoginScope,
  nativeCredentialLoginScopeForEngine,
} from '@/lib/engine-native/credential-login-scope'
import { currentCredentialScope, verifyNativeCredentialIssue } from './native-credential-issue-service'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import type { SealedNativeArtifact } from '@/lib/engine-native/artifact'
import type { RunPermissionRequest } from '@/lib/test-run/run-progress'
import { ServiceError } from '@/services/shared/errors'
import { validateRetainedExecutionUseForTestRunInTransaction } from '@/services/coordinator/quality-journey-shared-resource-use-service'
import {
  startNativePermissionBroker,
  type NativePermissionAnswer,
  type NativePermissionRequest,
} from './native-permission-broker'

export const nativePermissionScope = 'http-loopback-per-request-v1'
type ApprovedStep = { caseId: string; stepId: string; control: string }
const conflict = () =>
  new ServiceError('Native request permission is unavailable or its exact approval changed.', 'CONFLICT', 409)
const global = globalThis as {
  appraiseNativePermissionSessions?: Map<string, ReturnType<typeof ownedSession>>
}
type RuntimeBroker = Awaited<ReturnType<typeof startNativePermissionBroker>>
const sessions = (global.appraiseNativePermissionSessions ??= new Map())
function ownedSession(
  broker: RuntimeBroker,
  receipt: EngineNativeQualificationReceipt,
  ui: Map<string, NativePermissionAnswer>,
) {
  return {
    broker,
    receipt,
    receiptId: receipt.id,
    projectId: receipt.targetProjectId,
    testRunId: receipt.testRunId!,
    ui,
  }
}

/** Verify the exact current consumed Journey grant, frozen policy, target and
 * retained artifact before accepting a request or giving an ALLOWED decision.
 * A definition ID or policy filename alone never establishes permission. */
async function currentScope(tx: Prisma.TransactionClient, receiptId: string, requireCredentialIssue = false) {
  const receipt = await tx.engineNativeQualificationReceipt.findUnique({
    where: { id: receiptId },
    include: { testRun: true },
  })
  if (receipt && isNativeCredentialLoginScope(receipt.policyScope)) {
    if (
      process.env.APPRAISE_ENGINE_NATIVE_CREDENTIAL_LOGIN_QUALIFICATION !== '1' ||
      (receipt.engine !== 'playwright' && receipt.engine !== 'selenium') ||
      receipt.policyScope !== nativeCredentialLoginScopeForEngine(receipt.engine) ||
      receipt.journeyExecutionCycleId ||
      receipt.testRun?.intent !== 'INDEPENDENT'
    )
      throw conflict()
    const credential = await currentCredentialScope(tx, receiptId)
    if (requireCredentialIssue) {
      const issue = await tx.engineNativeCredentialIssue.findUnique({ where: { qualificationReceiptId: receiptId } })
      if (!issue) throw conflict()
      await verifyNativeCredentialIssue(tx, credential.receipt, {
        version: 1,
        requestId: issue.requestId,
        caseId: credential.receipt.caseId,
        environmentId: credential.receipt.environmentId,
        origin: credential.receipt.fixtureOrigin,
      })
    }
    const click = credential.retained.artifact.stepMappings.filter(
      s => s.action.id === nativeCredentialLoginClickId && s.action.version === '1',
    )
    if (click.length !== 1 || click[0].caseId !== receipt.caseId) throw conflict()
    return {
      receipt: credential.receipt,
      owner: null,
      scope: { actions: ['MATERIAL_OR_UNREVIEWED_EFFECT:' + click[0].action.id + '@' + click[0].action.version] },
      artifact: credential.retained,
    }
  }
  if (
    !receipt ||
    !receipt.testRun ||
    !receipt.testRunId ||
    !receipt.journeyExecutionCycleId ||
    receipt.status !== 'RUNNING' ||
    receipt.testRun.status !== 'RUNNING' ||
    receipt.cancellationRequestedAt ||
    !isNativeJourneyPermissionScope(receipt.policyScope) ||
    (receipt.engine !== 'playwright' && receipt.engine !== 'selenium') ||
    receipt.testRun.intent !== 'QUALITY_JOURNEY' ||
    receipt.testRun.targetProjectId !== receipt.targetProjectId
  )
    throw conflict()
  const owner = await tx.qualityJourneyExecutionTestRun.findUnique({
    where: { testRunId: receipt.testRunId },
    include: { executionCycle: true },
  })
  if (
    !owner ||
    !['LAUNCHING', 'RUNNING'].includes(owner.status) ||
    owner.runId !== receipt.testRun.runId ||
    owner.executionCycle.id !== receipt.journeyExecutionCycleId ||
    owner.executionCycle.targetProjectId !== receipt.targetProjectId ||
    owner.executionCycle.environmentId !== receipt.environmentId ||
    owner.executionCycle.environmentSnapshotHash !== receipt.testRun.environmentSnapshotHash
  )
    throw conflict()
  const cycle = owner.executionCycle
  const frozen = JSON.parse(cycle.preparedCapsulesJson)
  if (hashRuntimeCapsuleValue(frozen) !== cycle.preparedCapsulesHash) throw conflict()
  const selected = frozen.find(
    (item: { preparedCapsuleId: string }) => item.preparedCapsuleId === owner.preparedCapsuleId,
  )
  if (
    !selected ||
    selected.nativeTarget !== receipt.engine ||
    selected.testCaseId !== receipt.caseId ||
    selected.retainedNativeSource?.artifactHash !== receipt.artifactHash ||
    selected.retainedNativeSource?.policyScope !== receipt.policyScope ||
    (selected.retainedNativeSource?.tlsTrustHash ?? null) !== (receipt.tlsTrustHash ?? null)
  )
    throw conflict()
  const grants = await tx.qualityJourneyExecutionConsent.findMany({ where: { executionCycleId: cycle.id } })
  const grant = grants[0]
  if (
    grants.length !== 1 ||
    grant.status !== 'CONSUMED' ||
    grant.grantSource !== 'UI' ||
    grant.revokedAt ||
    !grant.usedAt ||
    !grant.grantedAt ||
    !grant.expiresAt ||
    grant.usedAt < grant.grantedAt ||
    grant.usedAt >= grant.expiresAt ||
    grant.targetProjectId !== receipt.targetProjectId ||
    grant.journeyId !== cycle.journeyId
  )
    throw conflict()
  const scope = qualityJourneyExecutionConsentScopeSchema.parse(JSON.parse(grant.scopeJson))
  if (
    hashRuntimeCapsuleValue(scope) !== grant.scopeHash ||
    scope.targetProjectId !== receipt.targetProjectId ||
    scope.environmentSnapshotHash !== cycle.environmentSnapshotHash ||
    scope.nativeTarget !== receipt.engine ||
    scope.nativeSourceHashes?.[owner.preparedCapsuleId] !== receipt.artifactHash ||
    scope.nativePolicyScopes?.[owner.preparedCapsuleId] !== receipt.policyScope ||
    (scope.nativeTlsTrustHashes?.[owner.preparedCapsuleId] ?? null) !== (receipt.tlsTrustHash ?? null) ||
    !scope.preparedRuntimeCapsuleIds.includes(owner.preparedCapsuleId)
  )
    throw conflict()
  const protection = await validateRetainedExecutionUseForTestRunInTransaction(tx, receipt.testRunId)
  if (
    protection.executionIdentity.executionCycleId !== cycle.id ||
    protection.executionIdentity.executionBindingId !== owner.id ||
    protection.executionIdentity.testRunDbId !== receipt.testRunId
  )
    throw conflict()
  const artifact = await new EngineNativeArtifactRepository(tx).read({
    projectId: receipt.targetProjectId,
    engine: receipt.engine,
    artifactHash: receipt.artifactHash,
  })
  return { receipt, owner, scope, artifact }
}

export function nativeRequestScopeHash(
  receipt: Pick<
    EngineNativeQualificationReceipt,
    | 'id'
    | 'targetProjectId'
    | 'testRunId'
    | 'journeyExecutionCycleId'
    | 'artifactHash'
    | 'environmentId'
    | 'engine'
    | 'policyScope'
  > &
    Partial<Pick<EngineNativeQualificationReceipt, 'credentialMode' | 'credentialScopeVersion' | 'tlsTrustHash'>>,
  request: Pick<
    NativePermissionRequest,
    'requestId' | 'caseId' | 'stepId' | 'origin' | 'method' | 'path' | 'expiresAt'
  >,
) {
  return hashRuntimeCapsuleValue({
    qualificationReceiptId: receipt.id,
    projectId: receipt.targetProjectId,
    testRunId: receipt.testRunId,
    journeyExecutionCycleId: receipt.journeyExecutionCycleId,
    artifactHash: receipt.artifactHash,
    environmentId: receipt.environmentId,
    engine: receipt.engine,
    policyScope: receipt.policyScope,
    ...(receipt.tlsTrustHash ? { tlsTrustHash: receipt.tlsTrustHash } : {}),
    ...(isNativeCredentialLoginScope(receipt.policyScope)
      ? { credentialMode: receipt.credentialMode, credentialScopeVersion: receipt.credentialScopeVersion }
      : {}),
    requestId: request.requestId,
    caseId: request.caseId,
    stepId: request.stepId,
    origin: request.origin,
    method: request.method,
    path: request.path,
    expiresAt: request.expiresAt,
  })
}
function matchesRecordedRequest(
  record: {
    requestId: string
    caseId: string
    stepId: string
    origin: string
    method: string
    path: string
    expiresAt: Date
    scopeHash: string
  },
  receipt: EngineNativeQualificationReceipt,
  request: NativePermissionRequest,
) {
  return (
    record.requestId === request.requestId &&
    record.caseId === request.caseId &&
    record.stepId === request.stepId &&
    record.origin === request.origin &&
    record.method === request.method &&
    record.path === request.path &&
    record.expiresAt.toISOString() === request.expiresAt &&
    record.scopeHash === nativeRequestScopeHash(receipt, request)
  )
}
function checkApprovedAction(
  current: Awaited<ReturnType<typeof currentScope>>,
  request: Pick<NativePermissionRequest, 'caseId' | 'stepId' | 'origin'> &
    Partial<Pick<NativePermissionRequest, 'method' | 'path'>>,
) {
  const { receipt, artifact, scope } = current
  const mapping = artifact.artifact.stepMappings.find(
    step => step.caseId === request.caseId && step.stepId === request.stepId,
  )
  if (
    !mapping ||
    request.caseId !== receipt.caseId ||
    request.origin !== receipt.fixtureOrigin ||
    (isNativeCredentialLoginScope(receipt.policyScope) &&
      (mapping.action.id !== nativeCredentialLoginClickId ||
        mapping.action.version !== '1' ||
        (request.method !== undefined && (request.method !== 'POST' || request.path !== nativeCredentialLoginPath)))) ||
    !scope.actions.includes('MATERIAL_OR_UNREVIEWED_EFFECT:' + mapping.action.id + '@' + mapping.action.version)
  )
    throw conflict()
  return mapping
}

/** Start only after the owning run is durably admitted. This is not yet called
 * by the launcher; the root qualification gate must explicitly opt in to
 * per-request mode and supply the exact reviewed effectful Action IDs. */
export async function startNativeRunPermissionSession(input: {
  client: PrismaClient
  receiptId: string
  approvedSteps: ApprovedStep[]
  timeoutMs: number
  allowedMethods: ('POST' | 'PUT' | 'PATCH' | 'DELETE')[]
}) {
  const { client } = input
  const current = await client.$transaction(tx => currentScope(tx, input.receiptId))
  const { receipt, artifact } = current
  const testRunId = receipt.testRunId!
  const publicRunId = receipt.testRun!.runId
  if (sessions.has(publicRunId)) throw conflict()
  if (
    isNativeCredentialLoginScope(receipt.policyScope) &&
    (input.approvedSteps.length !== 1 || input.allowedMethods.length !== 1 || input.allowedMethods[0] !== 'POST')
  )
    throw conflict()
  for (const step of input.approvedSteps) checkApprovedAction(current, { ...step, origin: receipt.fixtureOrigin })
  if (!artifact.artifact.stepMappings.every(mapping => mapping.caseId === receipt.caseId)) throw conflict()
  const ui = new Map<string, NativePermissionAnswer>()
  const broker = await startNativePermissionBroker({
    origin: receipt.fixtureOrigin,
    ...(receipt.tlsTrustHash
      ? {
          httpsTrustHash: receipt.tlsTrustHash,
          directHttps: isNativeDirectHttpsPolicyScope(receipt.policyScope),
          directSession: isNativeDirectSessionScope(receipt.policyScope),
        }
      : {}),
    approvedSteps: input.approvedSteps,
    timeoutMs: input.timeoutMs,
    allowedMethods: input.allowedMethods,
    onPending: async request => {
      await client.$transaction(async tx => {
        const fresh = await currentScope(tx, receipt.id, true)
        checkApprovedAction(fresh, request)
        if (
          isNativeCredentialLoginScope(receipt.policyScope) &&
          (await tx.engineNativeRunPermission.count({ where: { qualificationReceiptId: receipt.id } }))
        )
          throw conflict()
        await tx.engineNativeRunPermission.create({
          data: {
            requestId: request.requestId,
            qualificationReceiptId: receipt.id,
            targetProjectId: receipt.targetProjectId,
            testRunId,
            caseId: request.caseId,
            stepId: request.stepId,
            origin: request.origin,
            method: request.method,
            path: request.path,
            expiresAt: new Date(request.expiresAt),
            scopeHash: nativeRequestScopeHash(fresh.receipt, request),
            status: 'WAITING',
          },
        })
      })
    },
    onDecision: async (request, resolution) => {
      await client.$transaction(async tx => {
        const record = await tx.engineNativeRunPermission.findUnique({ where: { requestId: request.requestId } })
        if (
          !record ||
          record.status !== 'WAITING' ||
          record.qualificationReceiptId !== receipt.id ||
          !matchesRecordedRequest(record, receipt, request)
        )
          throw conflict()
        const fromUi = ui.get(request.requestId) === resolution
        if (resolution === 'ALLOWED') {
          if (!fromUi || record.expiresAt.getTime() <= Date.now()) throw conflict()
          const fresh = await currentScope(tx, receipt.id, true)
          checkApprovedAction(fresh, request)
          if (record.scopeHash !== nativeRequestScopeHash(fresh.receipt, request)) throw conflict()
        }
        const decidedAt = new Date()
        const decisionSource = fromUi ? 'UI' : 'RUNTIME'
        const decisionHash = hashRuntimeCapsuleValue({
          scopeHash: record.scopeHash,
          resolution,
          decisionSource,
          decidedAt: decidedAt.toISOString(),
        })
        const changed = await tx.engineNativeRunPermission.updateMany({
          where: { requestId: request.requestId, qualificationReceiptId: receipt.id, status: 'WAITING' },
          data: { status: resolution, decidedAt, decisionSource, decisionHash },
        })
        if (changed.count !== 1) throw conflict()
      })
    },
  })
  if (sessions.has(publicRunId)) {
    await broker.close()
    throw conflict()
  }
  const stored = ownedSession(broker, receipt, ui)
  sessions.set(publicRunId, stored)
  return {
    publicRunId,
    socketPath: broker.socketPath,
    token: broker.token,
    close: async () => {
      if (sessions.get(publicRunId) === stored) sessions.delete(publicRunId)
      await broker.close()
    },
  }
}

export async function readNativePendingRunPermission(
  client: PrismaClient,
  runId: string,
  projectId: string,
): Promise<RunPermissionRequest | undefined> {
  const session = sessions.get(runId)
  if (!session || session.projectId !== projectId) return
  const permission = session.broker.getPending()
  if (!permission) return
  const row = await client.engineNativeRunPermission.findFirst({
    where: {
      requestId: permission.requestId,
      qualificationReceiptId: session.receiptId,
      targetProjectId: projectId,
      testRunId: session.testRunId,
      status: 'WAITING',
      expiresAt: { gt: new Date() },
    },
  })
  if (!row || !matchesRecordedRequest(row, session.receipt, permission)) return
  return {
    state: 'WAITING',
    requestId: permission.requestId,
    caseId: permission.caseId,
    control: permission.control,
    method: permission.method,
    url: permission.origin + permission.path,
    body: '',
    expiresAt: permission.expiresAt,
    hardToUndo: !isNativeCredentialLoginScope(session.receipt.policyScope),
    ...(isNativeCredentialLoginScope(session.receipt.policyScope) ? { protectedCredential: true as const } : {}),
  }
}

export async function answerNativeRunPermission(
  client: PrismaClient,
  input: {
    runId: string
    targetProjectId: string
    requestId: string
    answer: NativePermissionAnswer
  },
) {
  const session = sessions.get(input.runId)
  if (!session || session.projectId !== input.targetProjectId) throw conflict()
  const { ui } = session
  const current = await readNativePendingRunPermission(client, input.runId, input.targetProjectId)
  if (!current || current.requestId !== input.requestId || ui.has(input.requestId)) throw conflict()
  ui.set(input.requestId, input.answer)
  await session.broker.answer(input.requestId, input.answer)
}

/** ALLOWED is only a decision; the native reporter must independently name each
 * exact wire consumption UUID. Do not infer traffic from the database alone. */
export async function assertNativePermissionConsumption(
  client: Pick<PrismaClient, 'engineNativeRunPermission'>,
  receipt: EngineNativeQualificationReceipt,
  source: SealedNativeArtifact,
  caseId: string,
  requestIds: string[],
  consumedIds: string[],
) {
  if (
    (!isNativeJourneyPermissionScope(receipt.policyScope) && !isNativeCredentialLoginScope(receipt.policyScope)) ||
    (isNativeCredentialLoginScope(receipt.policyScope) &&
      ((receipt.engine !== 'playwright' && receipt.engine !== 'selenium') ||
        receipt.policyScope !== nativeCredentialLoginScopeForEngine(receipt.engine) ||
        receipt.journeyExecutionCycleId ||
        receipt.credentialMode !== 'brokered-http-loopback-v1' ||
        receipt.credentialScopeVersion === null ||
        requestIds.length !== 1)) ||
    isNativeHttpsPolicyScope(receipt.policyScope) !== !!receipt.tlsTrustHash ||
    caseId !== receipt.caseId ||
    requestIds.length > 128 ||
    new Set(requestIds).size !== requestIds.length ||
    JSON.stringify(requestIds) !== JSON.stringify(consumedIds)
  )
    throw conflict()
  if (receipt.engine !== 'playwright' && receipt.engine !== 'selenium') throw conflict()
  if (
    source.artifactHash !== receipt.artifactHash ||
    source.artifact.engine !== receipt.engine ||
    source.artifact.projectId !== receipt.targetProjectId
  )
    throw conflict()
  const records = await client.engineNativeRunPermission.findMany({
    where: { qualificationReceiptId: receipt.id, caseId },
  })
  if (records.length !== requestIds.length || new Set(records.map(r => r.stepId)).size !== records.length)
    throw conflict()
  for (const requestId of requestIds) {
    const decision = records.find(row => row.requestId === requestId)
    if (
      !decision ||
      decision.targetProjectId !== receipt.targetProjectId ||
      decision.testRunId !== receipt.testRunId ||
      decision.status !== 'ALLOWED' ||
      decision.decisionSource !== 'UI' ||
      !decision.decidedAt ||
      decision.origin !== receipt.fixtureOrigin ||
      !['POST', 'PUT', 'PATCH', 'DELETE'].includes(decision.method) ||
      (isNativeCredentialLoginScope(receipt.policyScope) &&
        (decision.method !== 'POST' ||
          decision.path !== nativeCredentialLoginPath ||
          !source.artifact.stepMappings.some(
            s =>
              s.caseId === caseId &&
              s.stepId === decision.stepId &&
              s.action.id === nativeCredentialLoginClickId &&
              s.action.version === '1',
          ))) ||
      !source.artifact.stepMappings.some(step => step.caseId === caseId && step.stepId === decision.stepId) ||
      decision.decidedAt >= decision.expiresAt ||
      decision.scopeHash !==
        nativeRequestScopeHash(receipt, {
          requestId,
          caseId,
          stepId: decision.stepId,
          origin: decision.origin,
          method: decision.method as NativePermissionRequest['method'],
          path: decision.path,
          expiresAt: decision.expiresAt.toISOString(),
        }) ||
      decision.decisionHash !==
        hashRuntimeCapsuleValue({
          scopeHash: decision.scopeHash,
          resolution: 'ALLOWED',
          decisionSource: 'UI',
          decidedAt: decision.decidedAt.toISOString(),
        })
    )
      throw conflict()
  }
}
