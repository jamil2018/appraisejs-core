import { requiresReviewedDownloadScope, reviewedDownloadTarget } from '@/lib/engine-native/native-reviewed-download'
import { nativeAdvancedActionIds } from '@/lib/engine-native/native-action-catalog'
import {
  readSessionManifest,
  sessionIdentityEnvironment,
  type NativeSessionIdentityGrant,
} from '@/lib/engine-native/native-session-artifact-support'
import {
  readNativeApiClientManifest,
  apiClientIdentityEnvironment,
  type NativeApiClientGrant,
} from '@/lib/engine-native/native-api-client-contract'
import {
  isNativeHttpsPolicyScope,
  isNativeDirectHttpsPolicyScope,
  isNativeDirectSessionScope,
  ownedNativeJourneyPolicyScope,
} from '@/lib/engine-native/managed-policy-scope'
import { ownedNativeTargetScope } from './managed-https-admission'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { canonicalContractJson } from '@/lib/catalog-contracts/canonical-json'
import { promisify } from 'node:util'
import path from 'node:path'
import type { PrismaClient, EngineNativeQualificationReceipt } from '@prisma/client'
import {
  hasManagedNativePolicy,
  hasNativeCredentialProtection,
  hashReviewedNativePlan,
  type NativeEngine,
} from '@/lib/engine-native/artifact'
import {
  independentNativeTargetScope,
  independentNativeTargetUrl,
  makeIndependentNativeTargetReview,
  readIndependentNativeTargetReview,
} from '@/lib/engine-native/independent-target'
import { EngineNativeArtifactRepository } from '@/lib/engine-native/repository'
import { materializeRetainedNativeArtifact } from '@/lib/engine-native/materialize'
import { launchMaterializedNativeQualification, NativeQualificationCancelled } from '@/lib/engine-native/launch'
import {
  nativePolicyScope,
  readNativePermissionProofs,
  readNativeQualificationResult,
} from '@/lib/engine-native/result'
import {
  isNativeCredentialLoginActionSequence,
  hasNativeCredentialLoginSource,
  nativeCredentialLoginScopeForEngine,
} from '@/lib/engine-native/credential-login-scope'
import { credentialOperationId } from '@/lib/engine-native/playwright-credential'
import { isPassiveNativeJourneyOperation } from '@/lib/engine-native/journey-passive-operations'
import { readNativeCredentialProof } from '@/lib/engine-native/result'
import {
  startNativeRunCredentialSession,
  verifyNativeCredentialIssue,
  privateCredentialReference,
  nativeCredentialScopeForEngine,
} from './native-credential-issue-service'
import { startNativeCredentialDenyMutationSocket } from './native-credential-deny-mutation'
import { persistNativeTestRunReport } from './native-test-run-report'
import { captureNativeRunArtifacts, readNativeArtifactDescriptors } from './native-artifact-custody'
import {
  assertNativePermissionConsumption,
  nativePermissionScope,
  startNativeRunPermissionSession,
} from './native-run-permission-service'
import {
  registerNativeFixtureRunControl,
  unregisterNativeFixtureRunControl,
  beginNativeFixtureOwnership,
  endNativeFixtureOwnership,
} from './native-test-run-stop'
import { readSavedNativeSelectionPlan } from './saved-scenario-source'

const exec = promisify(execFile)
/** Explicit in-app qualification of an exact artifact on an operator-configured,
 * anonymous owned fixture. Explicit policy admission is separately gated. */
export async function runSavedNativeQualification(input: {
  client: PrismaClient
  projectId: string
  caseId: string
  expectedUpdatedAt: Date
  additionalCases?: Array<{ caseId: string; expectedUpdatedAt: Date }>
  artifactHash: string
  requestId: string
  independentTargetHash?: string
  approveDataChanges?: boolean
  credentialTargetHash?: string
  apiClientIdentities?: NativeApiClientGrant
  requireCredentialTargetReview?: boolean
  sessionIdentities?: NativeSessionIdentityGrant
  managedRoot: string
  /** Internal fixture TestRun binding, not admitted from the ordinary UI until lifecycle parity. */
  qualificationTestRunId?: string
  createQualificationTestRun?: boolean
  runSelection?: {
    /** The chat offer claims a UUID before admission so two tabs cannot start two runs. */
    id?: string
    name: string
    environmentId: string
    membership: Array<{ testCaseId: string; testSuiteId?: string | null }>
    tagIds: string[]
  }
  onAdmitted?: (run: { id: string; runId: string }) => void
}) {
  if (process.env.APPRAISE_ENGINE_NATIVE_REVIEW !== '1') throw Error('Native source review is not enabled.')
  const configured = process.env.APPRAISE_NATIVE_FIXTURE_ORIGIN
  const independentTarget = !!input.independentTargetHash
  if (
    (process.platform === 'win32' && process.env.APPRAISE_NATIVE_WINDOWS_QUALIFICATION !== '1') ||
    (!independentTarget && !configured)
  )
    throw Error('Configure the owned native qualification fixture first.')
  if (
    independentTarget &&
    (process.env.APPRAISE_ENGINE_NATIVE_INDEPENDENT_TARGETS !== '1' ||
      !input.createQualificationTestRun ||
      !input.runSelection ||
      input.qualificationTestRunId)
  )
    throw Error('Exact independent native target review is not admitted.')
  const origin = new URL(configured ?? 'http://127.0.0.1')
  const disallowed = new Set([process.env.PORT ?? '3000', process.env.APPRAISE_MCP_PORT ?? '3010'])
  if (
    !independentTarget &&
    (origin.protocol !== 'http:' ||
      origin.hostname !== '127.0.0.1' ||
      origin.href !== origin.origin + '/' ||
      origin.username ||
      origin.password ||
      disallowed.has(origin.port))
  )
    throw Error('Native qualification requires an exact owned loopback origin, not AppraiseJS itself.')
  const enforceManagedPolicy = !independentTarget && process.env.APPRAISE_ENGINE_NATIVE_MANAGED_POLICY === '1'
  const { receipt, engine, baseUrl, credentialQualification, loginQualification } = await input.client.$transaction(
    async tx => {
      const { engine, plan } = await readSavedNativeSelectionPlan(tx, {
        projectId: input.projectId,
        cases: [{ caseId: input.caseId, expectedUpdatedAt: input.expectedUpdatedAt }, ...(input.additionalCases ?? [])],
      })
      if (
        !independentTarget &&
        plan.cases.some(c => c.flow || c.steps.some(s => nativeAdvancedActionIds.includes(s.operationId)))
      )
        throw Error('Advanced native Actions and typed flow require independently reviewed execution.')
      const hasCredential = plan.cases.some(c => c.steps.some(s => s.operationId === credentialOperationId))
      const credentialBase =
        hasCredential &&
        !independentTarget &&
        process.platform !== 'win32' &&
        process.env.APPRAISE_ENGINE_NATIVE_CREDENTIAL_QUALIFICATION === '1' &&
        enforceManagedPolicy &&
        Boolean(input.createQualificationTestRun || input.qualificationTestRunId) &&
        plan.cases.length === 1 &&
        !plan.reviewedExtensions?.length
      const loginQualification =
        credentialBase &&
        process.env.APPRAISE_ENGINE_NATIVE_CREDENTIAL_LOGIN_QUALIFICATION === '1' &&
        isNativeCredentialLoginActionSequence(
          plan.cases[0].steps.map(s => s.operationId),
          engine,
        )
      const credentialQualification =
        credentialBase &&
        (loginQualification ||
          plan.cases[0].steps.every(
            s => s.operationId === credentialOperationId || isPassiveNativeJourneyOperation(s.operationId),
          ))
      if (hasCredential && !credentialQualification)
        throw Error(
          'Managed credential qualification requires one reviewed DOM-only or explicitly enabled single-login fixture case.',
        )
      if (
        plan.changesData &&
        !credentialQualification &&
        (!independentTarget ||
          input.approveDataChanges !== true ||
          plan.cases.some(c => c.steps.some(s => s.operationId === 'browser.forms.fill.configured.credential')))
      )
        throw Error(
          'Changing independent native tests require explicit approval of this exact anonymous target; protected credential tests use a separate managed path.',
        )
      const retained = await new EngineNativeArtifactRepository(tx).read({
        projectId: input.projectId,
        engine,
        artifactHash: input.artifactHash,
      })
      if (
        retained.artifact.planHash !== hashReviewedNativePlan(engine, plan) ||
        retained.artifact.cases.length !== plan.cases.length ||
        retained.artifact.cases.some(
          (c, i) => c.caseId !== plan.cases[i].caseId || c.scenarioRevisionId !== plan.cases[i].scenarioRevisionId,
        )
      )
        throw Error('Prepared native source is stale. Review a new native revision first.')
      if (independentTarget && retained.artifact.extensions?.length)
        throw Error('Reviewed extension execution is not admitted for independent target preview.')
      if (enforceManagedPolicy && (!hasManagedNativePolicy(retained.artifact) || retained.artifact.extensions?.length))
        throw Error('This reviewed source is not eligible for the qualified managed runtime.')
      if (credentialQualification && !hasNativeCredentialProtection(retained.artifact))
        throw Error('Review native credential-protected source before execution.')
      if (loginQualification && !hasNativeCredentialLoginSource(retained.artifact))
        throw Error('Review credential login source with redirect protection before execution.')
      const eligible = await tx.environment.findMany({
        where: {
          targetProjectId: input.projectId,
          archivedAt: null,
          ...(credentialQualification
            ? {
                credentialState: 'REFERENCE_CONFIGURED',
                passwordEnvironmentVariable: { not: null },
                discoveryAuthTransitPolicyJson: null,
              }
            : { credentialState: 'NONE', username: null, passwordEnvironmentVariable: null }),
          ...(independentTarget ? { id: input.runSelection!.environmentId } : {}),
        },
        select: { id: true, baseUrl: true, scopeVersion: true, passwordEnvironmentVariable: true },
        take: 100,
      })
      const matches = eligible.filter(env => {
        try {
          if (independentTarget) return !!independentNativeTargetUrl(env.baseUrl, true)
          return new URL(env.baseUrl).origin === origin.origin
        } catch {
          return false
        }
      })
      if (matches.length !== 1)
        throw Error(
          independentTarget
            ? 'Select one reviewed anonymous environment.'
            : 'Register exactly one anonymous environment at the configured native fixture origin.',
        )
      const env = matches[0]!
      const targetReview = independentTarget
        ? makeIndependentNativeTargetReview({
            version: 1,
            projectId: input.projectId,
            environmentId: env.id,
            scopeVersion: env.scopeVersion,
            baseUrl: independentNativeTargetUrl(env.baseUrl, true),
            engine,
            artifactHash: input.artifactHash,
            ...(plan.changesData ? { allowDataChanges: true as const } : {}),
          })
        : undefined
      if (targetReview && targetReview.hash !== input.independentTargetHash)
        throw Error('The selected environment changed. Review the exact native target again.')
      if (requiresReviewedDownloadScope(retained.artifact.stepMappings.map(s => s.action.id))) {
        if (!targetReview || process.platform === 'win32' || !input.approveDataChanges)
          throw Error(
            'Reviewed file assertions require explicit independent download approval on an owned loopback environment.',
          )
        const target = new URL(reviewedDownloadTarget(targetReview.value.baseUrl))
        if (disallowed.has(target.port)) throw Error('AppraiseJS itself is not an owned test fixture.')
      }
      const sessionResources = readSessionManifest(retained.artifact.files)
      if (sessionResources) {
        if (
          !targetReview ||
          !input.approveDataChanges ||
          !input.sessionIdentities ||
          credentialQualification ||
          process.platform === 'win32'
        )
          throw Error('Approve exact named fixture identities before starting ordinary native session execution.')
        sessionIdentityEnvironment(
          { projectId: input.projectId, artifactHash: input.artifactHash, baseUrl: targetReview.value.baseUrl },
          sessionResources,
          input.sessionIdentities,
        )
      } else if (input.sessionIdentities) throw Error('Unexpected native session identity grant.')

      const apiClients = readNativeApiClientManifest(retained.artifact.files)
      if (apiClients) {
        if (
          !targetReview ||
          targetReview.value.allowDataChanges !== true ||
          input.approveDataChanges !== true ||
          credentialQualification ||
          process.platform === 'win32' ||
          !input.apiClientIdentities ||
          retained.artifact.files.some(f => f.path === 'native-session-manifest.json')
        )
          throw Error('API client identities require explicit exact reviewed independent fixture approval.')
        apiClientIdentityEnvironment(
          { projectId: input.projectId, artifactHash: input.artifactHash, baseUrl: targetReview.value.baseUrl },
          apiClients,
          input.apiClientIdentities,
        )
      } else if (input.apiClientIdentities) throw Error('Unexpected private API client grant.')
      if (credentialQualification && !privateCredentialReference(env.passwordEnvironmentVariable))
        throw Error('Configure a private runtime credential reference for the owned fixture.')
      if (credentialQualification && (input.requireCredentialTargetReview || input.credentialTargetHash)) {
        const { credentialTargetReview } = await import('@/lib/engine-native/credential-target-review')
        const review = credentialTargetReview({
          projectId: input.projectId,
          environmentId: env.id,
          scopeVersion: env.scopeVersion,
          baseUrl: env.baseUrl,
          engine,
          artifactHash: input.artifactHash,
        })
        if (input.credentialTargetHash !== review.hash)
          throw Error('The credential environment changed; review the exact native source and environment again.')
      } else if (!credentialQualification && input.credentialTargetHash)
        throw Error('Unexpected native credential target review.')

      if (input.runSelection) {
        const selection = input.runSelection
        if (
          !input.createQualificationTestRun ||
          selection.environmentId !== env.id ||
          selection.membership.length !== plan.cases.length ||
          new Set(selection.membership.map(m => m.testCaseId)).size !== plan.cases.length ||
          selection.membership.some(m => !plan.cases.some(c => c.caseId === m.testCaseId))
        )
          throw Error('Native TestRun selection changed.')
        for (const m of selection.membership) {
          if (!m.testSuiteId) continue
          const suite = await tx.testSuite.findFirst({
            where: {
              id: m.testSuiteId,
              targetProjectId: input.projectId,
              archivedAt: null,
              module: { is: { targetProjectId: input.projectId, archivedAt: null } },
              testCases: { some: { id: m.testCaseId, targetProjectId: input.projectId, archivedAt: null } },
            },
            select: { id: true },
          })
          if (!suite) throw Error('Native reviewed suite membership changed.')
        }
        const tagCount = await tx.tag.count({
          where: { id: { in: selection.tagIds }, targetProjectId: input.projectId, archivedAt: null },
        })
        if (tagCount !== selection.tagIds.length) throw Error('Native reviewed tags changed.')
        if (await tx.testRun.count({ where: { name: selection.name, targetProjectId: input.projectId } }))
          throw Error('Choose a unique native TestRun name.')
      }

      const prior = await tx.engineNativeQualificationReceipt.findUnique({
        where: { targetProjectId_requestId: { targetProjectId: input.projectId, requestId: input.requestId } },
      })
      if (prior) throw Error('This native qualification request was already submitted. It was not launched again.')
      if (
        await tx.engineNativeQualificationReceipt.findFirst({
          where: { targetProjectId: input.projectId, artifactHash: input.artifactHash, status: 'RUNNING' },
          select: { id: true },
        })
      )
        throw Error('This native source already has an active owned fixture run.')

      let testRunId = input.qualificationTestRunId
      if (input.createQualificationTestRun) {
        if (testRunId) throw Error('Choose one native fixture TestRun admission path.')
        const created = await tx.testRun.create({
          data: {
            ...(input.runSelection?.id ? { id: input.runSelection.id } : {}),
            name:
              input.runSelection?.name ??
              'Native fixture: ' +
                (plan.cases.length === 1 ? plan.cases[0].title.slice(0, 90) : plan.cases.length + ' scenarios') +
                ' (' +
                input.requestId.slice(0, 8) +
                ')',
            targetProjectId: input.projectId,
            environmentId: env.id,
            testCases: { create: input.runSelection?.membership ?? plan.cases.map(c => ({ testCaseId: c.caseId })) },
            ...(input.runSelection?.tagIds.length
              ? { tags: { connect: input.runSelection.tagIds.map(id => ({ id })) } }
              : {}),
          },
        })
        testRunId = created.id
      }
      if (testRunId) {
        const run = await tx.testRun.findFirst({
          where: {
            id: testRunId,
            targetProjectId: input.projectId,
            environmentId: env.id,
            intent: 'INDEPENDENT',
            status: 'QUEUED',
            result: 'PENDING',
            runtimeCapsule: null,
            runtimeCapsuleExecutionAttempt: null,
            engineNativeQualification: null,
          },
          include: { testCases: true, reports: { select: { id: true } } },
        })
        if (
          !run ||
          run.reports.length ||
          run.browserEngine !== 'CHROMIUM' ||
          run.testWorkersCount !== 1 ||
          run.testCases.length !== plan.cases.length ||
          new Set(run.testCases.map(c => c.testCaseId)).size !== plan.cases.length ||
          run.testCases.some(
            c =>
              !plan.cases.some(item => item.caseId === c.testCaseId) ||
              c.status !== 'PENDING' ||
              c.result !== 'UNTESTED',
          )
        )
          throw Error('Native fixture TestRun is not an exact unstarted independent selection.')
        const updated = await tx.testRun.updateMany({
          where: { id: run.id, status: 'QUEUED', result: 'PENDING' },
          data: { status: 'RUNNING' },
        })
        if (updated.count !== 1) throw Error('Native fixture TestRun is already reserved.')
        await tx.testRunTestCase.updateMany({
          where: { testRunId: run.id, status: 'PENDING' },
          data: { status: 'RUNNING' },
        })
      }
      const receipt = await tx.engineNativeQualificationReceipt.create({
        data: {
          targetProjectId: input.projectId,
          requestId: input.requestId,
          testRunId,
          caseTitle: testRunId ? plan.cases[0].title : undefined,
          artifactHash: input.artifactHash,
          caseId: input.caseId,
          environmentId: env.id,
          fixtureOrigin: targetReview ? new URL(targetReview.value.baseUrl).origin : origin.origin,
          policyScope: targetReview
            ? independentNativeTargetScope
            : credentialQualification
              ? loginQualification
                ? nativeCredentialLoginScopeForEngine(engine)
                : nativeCredentialScopeForEngine(engine)
              : enforceManagedPolicy
                ? nativePolicyScope(engine)
                : null,
          ...(targetReview ? { targetReviewHash: targetReview.hash, targetReviewJson: targetReview.json } : {}),
          ...(sessionResources ? { sessionIdentityApprovalHash: input.sessionIdentities!.approvalHash } : {}),
          ...(apiClients ? { apiClientIdentityApprovalHash: input.apiClientIdentities!.approvalHash } : {}),
          ...(credentialQualification
            ? { credentialMode: 'brokered-http-loopback-v1', credentialScopeVersion: env.scopeVersion }
            : {}),
          engine,
          status: 'RUNNING',
        },
      })
      return {
        receipt,
        engine,
        baseUrl: targetReview?.value.baseUrl ?? env.baseUrl,
        credentialQualification,
        loginQualification,
      }
    },
    { timeout: 30000 },
  )
  if (input.onAdmitted && receipt.testRunId) {
    const run = await input.client.testRun.findUniqueOrThrow({
      where: { id: receipt.testRunId },
      select: { id: true, runId: true },
    })
    input.onAdmitted(run)
  }
  return executeAdmittedNativeFixtureReceipt({
    client: input.client,
    receipt,
    engine,
    baseUrl,
    managedRoot: input.managedRoot,
    enforceManagedPolicy,
    enforceNativeCredentials: credentialQualification,
    enforceNativeCredentialLogin: loginQualification,
    sessionIdentities: input.sessionIdentities,
    apiClientIdentities: input.apiClientIdentities,
  })
}

/** Internal execution boundary, only from an owning committed TestRun/fixture reservation.
 * No compiler, no mutable scenario resolution, no raw provider input. */
export async function executeAdmittedNativeFixtureReceipt(input: {
  client: PrismaClient
  receipt: EngineNativeQualificationReceipt
  engine: NativeEngine
  baseUrl: string
  managedRoot: string
  enforceManagedPolicy?: boolean
  enforceNativePermission?: boolean
  enforceNativeCredentials?: boolean
  enforceNativeCredentialLogin?: boolean
  sessionIdentities?: NativeSessionIdentityGrant
  apiClientIdentities?: NativeApiClientGrant
}) {
  const { receipt, engine, baseUrl } = input
  const persisted = await input.client.engineNativeQualificationReceipt.findUniqueOrThrow({ where: { id: receipt.id } })
  if (
    persisted.status !== 'RUNNING' ||
    persisted.artifactHash !== receipt.artifactHash ||
    persisted.engine !== engine ||
    persisted.targetProjectId !== receipt.targetProjectId ||
    persisted.testRunId !== receipt.testRunId ||
    persisted.journeyExecutionCycleId !== receipt.journeyExecutionCycleId ||
    persisted.fixtureOrigin !== receipt.fixtureOrigin ||
    persisted.policyScope !== receipt.policyScope ||
    persisted.targetReviewHash !== receipt.targetReviewHash ||
    persisted.sessionIdentityApprovalHash !== receipt.sessionIdentityApprovalHash ||
    persisted.tlsTrustHash !== receipt.tlsTrustHash ||
    persisted.targetReviewJson !== receipt.targetReviewJson ||
    persisted.credentialMode !== receipt.credentialMode ||
    persisted.credentialScopeVersion !== receipt.credentialScopeVersion ||
    persisted.apiClientIdentityApprovalHash !== receipt.apiClientIdentityApprovalHash ||
    persisted.ownedProcessGroupId !== null
  )
    throw Error('Native fixture receipt is not the current reserved execution.')
  const httpsPolicy = isNativeHttpsPolicyScope(receipt.policyScope)
  const directHttps = isNativeDirectHttpsPolicyScope(receipt.policyScope)
  const directSession = isNativeDirectSessionScope(receipt.policyScope)
  if (httpsPolicy) {
    if (
      !receipt.tlsTrustHash ||
      new URL(baseUrl).protocol !== 'https:' ||
      new URL(baseUrl).origin !== receipt.fixtureOrigin ||
      !receipt.journeyExecutionCycleId ||
      !input.enforceManagedPolicy ||
      input.enforceNativeCredentials ||
      input.enforceNativeCredentialLogin ||
      (input.enforceNativePermission && process.env.APPRAISE_ENGINE_NATIVE_JOURNEY_PERMISSION_QUALIFICATION !== '1') ||
      receipt.policyScope !==
        ownedNativeJourneyPolicyScope(engine, Boolean(input.enforceNativePermission), true, directHttps, directSession)
    )
      throw Error('Reviewed native HTTPS fixture trust changed or scope was not admitted.')
  } else if (receipt.tlsTrustHash) throw Error('Unexpected TLS trust on non-HTTPS native receipt.')
  const portableTarget = receipt.policyScope === independentNativeTargetScope
  let approvedIndependentChanges = false
  if (portableTarget) {
    if (
      process.env.APPRAISE_ENGINE_NATIVE_INDEPENDENT_TARGETS !== '1' ||
      receipt.journeyExecutionCycleId ||
      !receipt.testRunId ||
      input.enforceNativePermission ||
      input.enforceManagedPolicy ||
      input.enforceNativeCredentials ||
      input.enforceNativeCredentialLogin ||
      receipt.credentialMode !== null ||
      !receipt.targetReviewHash ||
      !receipt.targetReviewJson
    )
      throw Error('Independent native target lacks exact reviewed admission.')
    const reviewed = readIndependentNativeTargetReview(receipt.targetReviewJson, receipt.targetReviewHash)
    if (
      reviewed.projectId !== receipt.targetProjectId ||
      reviewed.environmentId !== receipt.environmentId ||
      reviewed.artifactHash !== receipt.artifactHash ||
      reviewed.engine !== engine ||
      reviewed.baseUrl !== independentNativeTargetUrl(baseUrl, true) ||
      new URL(baseUrl).origin !== receipt.fixtureOrigin
    )
      throw Error('Reviewed independent native target changed before execution.')
    approvedIndependentChanges = reviewed.allowDataChanges === true
  } else if (
    !httpsPolicy &&
    (receipt.policyScope !==
      (input.enforceNativeCredentials
        ? input.enforceNativeCredentialLogin
          ? nativeCredentialLoginScopeForEngine(engine)
          : nativeCredentialScopeForEngine(engine)
        : input.enforceNativePermission
          ? nativePermissionScope
          : input.enforceManagedPolicy
            ? nativePolicyScope(engine)
            : null) ||
      (receipt.journeyExecutionCycleId && !input.enforceManagedPolicy) ||
      (input.enforceNativeCredentialLogin &&
        (!input.enforceNativeCredentials ||
          process.env.APPRAISE_ENGINE_NATIVE_CREDENTIAL_LOGIN_QUALIFICATION !== '1')) ||
      (input.enforceNativeCredentials &&
        (!receipt.testRunId ||
          receipt.journeyExecutionCycleId ||
          !input.enforceManagedPolicy ||
          input.enforceNativePermission ||
          process.env.APPRAISE_ENGINE_NATIVE_CREDENTIAL_QUALIFICATION !== '1' ||
          receipt.credentialMode !== 'brokered-http-loopback-v1' ||
          receipt.credentialScopeVersion === null)) ||
      (!input.enforceNativeCredentials && receipt.credentialMode !== null) ||
      (input.enforceNativePermission &&
        (!receipt.journeyExecutionCycleId ||
          !input.enforceManagedPolicy ||
          process.env.APPRAISE_ENGINE_NATIVE_JOURNEY_PERMISSION_QUALIFICATION !== '1')))
  )
    throw Error('Native run policy does not match its exact admitted scope.')
  if (
    Boolean(receipt.apiClientIdentityApprovalHash) !== Boolean(input.apiClientIdentities) ||
    (input.apiClientIdentities &&
      (!portableTarget ||
        !approvedIndependentChanges ||
        receipt.apiClientIdentityApprovalHash !== input.apiClientIdentities.approvalHash))
  )
    throw Error('The exact reviewed API client grant is unavailable.')
  const repository = new EngineNativeArtifactRepository(input.client)
  if (
    Boolean(receipt.sessionIdentityApprovalHash) !== Boolean(input.sessionIdentities) ||
    (input.sessionIdentities &&
      (!portableTarget ||
        !approvedIndependentChanges ||
        receipt.sessionIdentityApprovalHash !== input.sessionIdentities.approvalHash))
  )
    throw Error('Native session identity approval is missing or changed.')
  const ownerRun = receipt.testRunId
    ? await input.client.testRun.findUniqueOrThrow({ where: { id: receipt.testRunId }, select: { runId: true } })
    : null
  beginNativeFixtureOwnership(receipt.id, receipt.testRunId, ownerRun?.runId ?? null)
  const requested = async () =>
    receipt.testRunId
      ? (
          await input.client.engineNativeQualificationReceipt.findUniqueOrThrow({
            where: { id: receipt.id },
            select: { cancellationRequestedAt: true },
          })
        ).cancellationRequestedAt !== null
      : false
  let permissionSession: Awaited<ReturnType<typeof startNativeRunPermissionSession>> | undefined
  let credentialSession: Awaited<ReturnType<typeof startNativeRunCredentialSession>> | undefined
  let denyMutationSession: Awaited<ReturnType<typeof startNativeCredentialDenyMutationSocket>> | undefined
  try {
    if (await requested()) throw new NativeQualificationCancelled(null)
    if (httpsPolicy) {
      const actual = await ownedNativeTargetScope(baseUrl)
      if (
        !actual.https ||
        Boolean(actual.direct) !== directHttps ||
        Boolean(actual.https && actual.session) !== directSession ||
        actual.trustHash !== receipt.tlsTrustHash ||
        actual.origin !== receipt.fixtureOrigin
      )
        throw Error('Reviewed native HTTPS trust changed before launch.')
    }
    const scope = { repository, projectId: receipt.targetProjectId, engine, artifactHash: receipt.artifactHash }
    if (input.enforceNativeCredentials) {
      const exact = await repository.read(scope)
      const steps = exact.artifact.stepMappings
      const environment = await input.client.environment.findFirst({
        where: {
          id: receipt.environmentId,
          targetProjectId: receipt.targetProjectId,
          archivedAt: null,
          scopeVersion: receipt.credentialScopeVersion!,
          credentialState: 'REFERENCE_CONFIGURED',
        },
        select: { passwordEnvironmentVariable: true },
      })
      if (
        !environment ||
        !privateCredentialReference(environment.passwordEnvironmentVariable) ||
        exact.artifact.cases.length !== 1 ||
        exact.artifact.extensions?.length ||
        !steps.some(s => s.action.id === credentialOperationId) ||
        (input.enforceNativeCredentialLogin
          ? !isNativeCredentialLoginActionSequence(
              steps.map(s => s.action.id),
              engine,
            ) || !hasNativeCredentialLoginSource(exact.artifact)
          : steps.some(s => s.action.id !== credentialOperationId && !isPassiveNativeJourneyOperation(s.action.id)))
      )
        throw Error('Native credential qualification is unavailable for this exact reviewed case.')
    }
    const materialized = await materializeRetainedNativeArtifact({ ...scope, managedRoot: input.managedRoot })
    // Exact engine dependency installation, with package lifecycle scripts disabled.
    // No generation/transpilation and no need to install or invoke Cucumber.
    // Include devDependencies explicitly: production app startup may set NODE_ENV=production.
    await exec(
      process.platform === 'win32' ? 'npm.cmd' : 'npm',
      ['ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund'],
      {
        shell: process.platform === 'win32',
        cwd: materialized.root,
        timeout: 120000,
        maxBuffer: 1024 * 1024,
        ...(input.enforceNativeCredentials || input.sessionIdentities || input.apiClientIdentities
          ? {
              env: {
                // A fixed value, not inherited credential or provider environment.
                NODE_ENV: 'test',
                ...Object.fromEntries(
                  ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP'].flatMap(key =>
                    process.env[key] ? [[key, process.env[key]!]] : [],
                  ),
                ),
              },
            }
          : {}),
      },
    )
    if (await requested()) throw new NativeQualificationCancelled(null)
    const waitMs = 30000
    if (input.enforceNativePermission || input.enforceNativeCredentialLogin) {
      const retained = await repository.read(scope)
      const clickSteps = retained.artifact.stepMappings.filter(m => m.action.id === 'browser.mouse.click')
      if (clickSteps.length !== 1)
        throw Error('Native managed permission qualification requires one exact reviewed click.')
      permissionSession = await startNativeRunPermissionSession({
        client: input.client,
        receiptId: receipt.id,
        timeoutMs: waitMs,
        allowedMethods: ['POST'],
        approvedSteps: clickSteps.map(m => ({
          caseId: m.caseId,
          stepId: m.stepId,
          control: input.enforceNativeCredentialLogin ? 'Reviewed credential login submit' : 'Reviewed click Action',
        })),
      })
    }
    if (input.enforceNativeCredentials) {
      credentialSession = await startNativeRunCredentialSession(input.client, receipt.id)
      if (engine === 'playwright' && !input.enforceNativeCredentialLogin)
        denyMutationSession = await startNativeCredentialDenyMutationSocket()
    }
    if (await requested()) throw new NativeQualificationCancelled(null)
    const launched = await launchMaterializedNativeQualification({
      ...scope,
      materialized,
      baseUrl,
      approvedFixtureOrigin: receipt.fixtureOrigin,
      ...(input.apiClientIdentities ? { apiClientIdentities: input.apiClientIdentities } : {}),
      ...(receipt.tlsTrustHash ? { tlsTrustHash: receipt.tlsTrustHash, directHttps, directSession } : {}),
      ...(portableTarget
        ? { approvedIndependentTarget: baseUrl, allowIndependentChanges: approvedIndependentChanges }
        : {}),
      ...(input.enforceManagedPolicy ? { enforceManagedPolicy: true } : {}),
      ...(input.sessionIdentities ? { sessionIdentities: input.sessionIdentities } : {}),
      ...(permissionSession
        ? {
            allowFixtureChanges: true,
            timeoutMs: 120000 + waitMs,
            permission: { socketPath: permissionSession.socketPath, token: permissionSession.token, waitMs },
          }
        : {}),
      ...(credentialSession
        ? {
            allowFixtureChanges: true,
            ...(denyMutationSession
              ? {
                  permission: {
                    socketPath: denyMutationSession.socketPath,
                    token: denyMutationSession.token,
                    waitMs: 2000,
                  },
                }
              : {}),
            credential: {
              socketPath: credentialSession.socketPath,
              token: credentialSession.token,
              environmentId: credentialSession.environmentId,
              login: input.enforceNativeCredentialLogin,
            },
          }
        : {}),
      ...(receipt.testRunId
        ? {
            onControl: async control => {
              registerNativeFixtureRunControl(receipt.testRunId!, control)
              const observed = await input.client.engineNativeQualificationReceipt.updateMany({
                where: { id: receipt.id, status: 'RUNNING', ownedProcessGroupId: null },
                data: { ownedProcessGroupId: control.groupId },
              })
              if (observed.count !== 1) throw Error('Could not bind the owned native process.')
              if (await requested()) await control.requestCancellation()
            },
          }
        : {}),
    })
    if (await requested()) throw new NativeQualificationCancelled(launched.closure)
    const result = await readNativeQualificationResult({
      repository,
      projectId: receipt.targetProjectId,
      result: launched,
      ...(receipt.policyScope
        ? {
            policy: {
              scope: receipt.policyScope,
              ...(receipt.tlsTrustHash ? { tlsTrustHash: receipt.tlsTrustHash } : {}),
              requireNavigation: Boolean(receipt.journeyExecutionCycleId),
              ...(input.enforceNativeCredentials ? { credentialEnvironmentId: receipt.environmentId } : {}),
            },
          }
        : {}),
    })
    const retained = await repository.read(scope)
    if (input.enforceNativePermission) {
      const nativeProof = readNativePermissionProofs(
        retained,
        launched,
        receipt.tlsTrustHash ?? undefined,
        directHttps,
        directSession,
      )
      for (const proof of nativeProof.proofs)
        await assertNativePermissionConsumption(
          input.client,
          receipt,
          retained,
          proof.caseId,
          proof.requestIds,
          proof.consumedIds,
        )
    }
    let credentialIssueHash: string | undefined
    if (input.enforceNativeCredentials) {
      const { proof, requestIds, consumedIds } = readNativeCredentialProof(
        retained,
        launched,
        receipt.environmentId,
        input.enforceNativeCredentialLogin ? 'login' : 'dom',
      )
      if (input.enforceNativeCredentialLogin)
        await assertNativePermissionConsumption(input.client, receipt, retained, proof.caseId, requestIds, consumedIds)
      credentialIssueHash = await verifyNativeCredentialIssue(input.client, receipt, {
        version: 1,
        requestId: proof.requestId,
        caseId: proof.caseId,
        environmentId: proof.environmentId,
        origin: receipt.fixtureOrigin,
      })
    }
    const descriptors = readNativeArtifactDescriptors(retained, launched)
    const custody = descriptors
      ? await captureNativeRunArtifacts(materialized.root, retained, result, descriptors)
      : undefined
    const receiptHash =
      'sha256:' +
      createHash('sha256')
        .update(
          canonicalContractJson({
            id: receipt.id,
            ...(receipt.testRunId ? { testRunId: receipt.testRunId, caseTitle: receipt.caseTitle } : {}),
            ...(receipt.journeyExecutionCycleId ? { journeyExecutionCycleId: receipt.journeyExecutionCycleId } : {}),
            artifactHash: launched.artifactHash,
            executableHash: launched.executableHash,
            engine,
            environmentId: receipt.environmentId,
            fixtureOrigin: receipt.fixtureOrigin,
            ...(receipt.policyScope ? { policyScope: receipt.policyScope } : {}),
            ...(receipt.targetReviewHash ? { targetReviewHash: receipt.targetReviewHash } : {}),
            ...(receipt.sessionIdentityApprovalHash
              ? { sessionIdentityApprovalHash: receipt.sessionIdentityApprovalHash }
              : {}),
            ...(receipt.apiClientIdentityApprovalHash
              ? { apiClientIdentityApprovalHash: receipt.apiClientIdentityApprovalHash }
              : {}),
            ...(receipt.tlsTrustHash ? { tlsTrustHash: receipt.tlsTrustHash } : {}),
            ...(custody ? { artifactManifestHash: custody.manifestHash } : {}),
            ...(credentialIssueHash
              ? {
                  credentialIssueHash,
                  credentialScopeVersion: receipt.credentialScopeVersion,
                  credentialMode: receipt.credentialMode,
                }
              : {}),
            exitCode: launched.exitCode,
            reportHash: launched.reportHash,
            closure: launched.closure,
          }),
        )
        .digest('hex')
    const completedAt = new Date()
    await input.client.$transaction(async tx => {
      const changed = await tx.engineNativeQualificationReceipt.updateMany({
        where: { id: receipt.id, status: 'RUNNING', cancellationRequestedAt: null },
        data: {
          status: 'COMPLETED',
          completedAt,
          resultJson: JSON.stringify(result),
          reportText: launched.reportText,
          ...(custody ? { artifactManifestHash: custody.manifestHash } : {}),
          ...(credentialIssueHash ? { credentialIssueHash } : {}),
          reportHash: launched.reportHash,
          closureJson: JSON.stringify(launched.closure),
          exitCode: launched.exitCode,
          receiptHash,
        },
      })
      if (changed.count !== 1) {
        const current = await tx.engineNativeQualificationReceipt.findUniqueOrThrow({ where: { id: receipt.id } })
        if (current.cancellationRequestedAt) throw new NativeQualificationCancelled(launched.closure)
        throw Error('Native qualification receipt state changed.')
      }
      if (receipt.testRunId) {
        const retained = await new EngineNativeArtifactRepository(tx).read({
          projectId: receipt.targetProjectId,
          engine,
          artifactHash: receipt.artifactHash,
        })
        await persistNativeTestRunReport(tx, {
          testRunId: receipt.testRunId,
          projectId: receipt.targetProjectId,
          artifact: retained,
          result,
          completedAt,
          journeyExecutionCycleId: receipt.journeyExecutionCycleId ?? undefined,
          ...(custody ? { artifacts: custody.artifacts } : {}),
        })
      }
    })
    const testRun = receipt.testRunId
      ? await input.client.testRun.findUnique({ where: { id: receipt.testRunId }, select: { runId: true } })
      : null
    return { id: receipt.id, result, reportHash: launched.reportHash, testRunRunId: testRun?.runId ?? null }
  } catch (error) {
    const message = (
      input.enforceNativeCredentials
        ? 'Native credential qualification did not complete.'
        : error instanceof Error
          ? error.message
          : 'Native qualification infrastructure failed.'
    ).slice(0, 2000)
    await input.client.$transaction(async tx => {
      const current = await tx.engineNativeQualificationReceipt.findUniqueOrThrow({ where: { id: receipt.id } })
      if (current.status !== 'RUNNING') return
      const cancelled =
        error instanceof NativeQualificationCancelled &&
        current.cancellationRequestedAt &&
        (error.closure !== null || current.ownedProcessGroupId === null)
      // Never claim a cancelled launched browser unless the supervisor acknowledged its drain and close.
      if (current.cancellationRequestedAt && !cancelled && current.ownedProcessGroupId !== null) {
        await tx.engineNativeQualificationReceipt.updateMany({
          where: { id: receipt.id, status: 'RUNNING' },
          data: { errorMessage: 'Native cancellation closure remains unverified.' },
        })
        return
      }
      const failed = await tx.engineNativeQualificationReceipt.updateMany({
        where: { id: receipt.id, status: 'RUNNING' },
        data: {
          status: 'ERROR',
          completedAt: new Date(),
          errorMessage: message,
          ...(cancelled
            ? { cancelledAt: new Date(), closureJson: error.closure ? JSON.stringify(error.closure) : undefined }
            : {}),
        },
      })
      if (failed.count === 1 && receipt.testRunId) {
        const terminal = await tx.testRun.updateMany({
          where: { id: receipt.testRunId, status: { in: ['RUNNING', 'CANCELLING'] } },
          data: {
            status: cancelled ? 'CANCELLED' : 'COMPLETED',
            result: cancelled ? 'CANCELLED' : 'BLOCKED',
            evidenceHealth: cancelled ? 'invalid_missing_report' : 'infrastructure_failure',
            completedAt: new Date(),
          },
        })
        if (terminal.count === 1)
          await tx.testRunTestCase.updateMany({
            where: { testRunId: receipt.testRunId, status: 'RUNNING' },
            data: { status: cancelled ? 'CANCELLED' : 'COMPLETED', result: 'UNTESTED' },
          })
      }
    })
    throw Error(message)
  } finally {
    if (credentialSession) await credentialSession.close().catch(() => undefined)
    if (denyMutationSession) await denyMutationSession.close().catch(() => undefined)
    if (permissionSession) await permissionSession.close().catch(() => undefined)
    if (receipt.testRunId) unregisterNativeFixtureRunControl(receipt.testRunId)
    endNativeFixtureOwnership(receipt.id)
  }
}

export const defaultNativeQualificationRoot = () =>
  path.join(/* turbopackIgnore: true */ process.cwd(), '.appraise', 'engine-native-qualification')

/** Starts the owned native fixture run without blocking the Create Run screen until completion.
 * A successful return means admission was committed, not that tests passed. */
export function startSavedNativeQualification(input: Parameters<typeof runSavedNativeQualification>[0]) {
  if (!input.createQualificationTestRun && !input.qualificationTestRunId)
    throw Error('Native asynchronous run must be bound to a TestRun.')
  return new Promise<{ id: string; runId: string }>((resolve, reject) => {
    let admitted = false
    void runSavedNativeQualification({
      ...input,
      onAdmitted: run => {
        admitted = true
        resolve(run)
      },
    }).catch(error => {
      if (!admitted) reject(error)
      else console.error('Owned native fixture execution ended without a passing completion.')
    })
  })
}
