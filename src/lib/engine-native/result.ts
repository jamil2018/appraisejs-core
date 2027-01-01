import { requiresReviewedDownloadScope } from './native-reviewed-download'
import {
  isNativeHttpsPolicyScope,
  isNativeDirectHttpsPolicyScope,
  isNativeDirectSessionScope,
  nativeDirectSessionReadScope,
  nativeDirectSessionPermissionScope,
  nativeDirectHttpsPermissionScope,
  nativeDirectHttpsReadScope,
  isNativeJourneyPermissionScope,
  nativeHttpsPermissionScope,
  ownedNativeJourneyPolicyScope,
} from './managed-policy-scope'
import { z } from 'zod'
import { DIRECT_SESSION_POLICY } from './direct-session'
import {
  isNativeCredentialLoginActionSequence,
  nativeCredentialLoginScopeForEngine,
  seleniumNativeCredentialLoginScope,
  isNativeCredentialLoginScope,
  hasNativeCredentialLoginSource,
} from './credential-login-scope'
import { createHash } from 'node:crypto'
import { independentNativeTargetScope } from './independent-target'
import {
  parsePlaywrightNativeCredentialEvidence,
  parsePlaywrightNativePolicyEvidence,
  parsePlaywrightNativeResult,
} from './playwright-result'
import { parseSeleniumNativePolicyEvidence, parseSeleniumNativeResult } from './selenium-result'
import type { SealedNativeArtifact } from './artifact'
import type { EngineNativeArtifactRepository } from './repository'
import type { launchMaterializedNativeQualification } from './launch'

/** The report parser must prove every explicit log step and forbid receipts from unrelated steps. */
function expectedNativeDiagnosticSteps(retained: SealedNativeArtifact) {
  return retained.artifact.stepMappings
    .filter(s => s.action.id === 'browser.data.diagnostics.log.stored.variable' && s.action.version === '1')
    .map(({ caseId, stepId }) => ({ caseId, stepId }))
}

export function expectedAdvancedMetricSteps(retained: SealedNativeArtifact) {
  return retained.artifact.stepMappings.flatMap(s => {
    const kind =
      s.action.id === 'browser.visual.compare.baseline'
        ? ('visual' as const)
        : s.action.id === 'browser.accessibility.scan'
          ? ('accessibility' as const)
          : undefined
    return s.action.version === '1' && kind ? [{ caseId: s.caseId, stepId: s.stepId, kind }] : []
  })
}

export function nativePolicyScope(engine: 'playwright' | 'selenium') {
  return engine === 'playwright' ? 'http-loopback-origin-method-v1' : 'http-loopback-get-head-v1'
}

const permissionProofSchema = z
  .object({
    caseId: z.string(),
    scope: z.enum([
      'http-loopback-per-request-v1',
      'https-loopback-per-request-v1',
      nativeDirectHttpsPermissionScope,
      nativeDirectSessionPermissionScope,
    ]),
    tlsTrustHash: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .optional(),
    directTrustHash: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .optional(),
    permissionMode: z.literal('per-request-v1'),
    continuedReadRequests: z.number().int().nonnegative(),
    proxiedReadAttempts: z.number().int().nonnegative(),
    permissionRequests: z.number().int().nonnegative(),
    permissionApprovals: z.number().int().nonnegative(),
    permissionConsumes: z.number().int().nonnegative(),
    permissionViolations: z.literal(0),
    permissionRequestIds: z.array(z.string().uuid()).max(128),
    permissionConsumedIds: z.array(z.string().uuid()).max(128),
  })
  .passthrough()
  .refine(
    p =>
      p.permissionRequests === p.permissionApprovals &&
      p.permissionApprovals === p.permissionConsumes &&
      p.permissionRequestIds.length === p.permissionRequests &&
      p.permissionConsumedIds.length === p.permissionConsumes &&
      new Set(p.permissionRequestIds).size === p.permissionRequestIds.length &&
      p.permissionRequestIds.every((id, index) => id === p.permissionConsumedIds[index]),
    'Native request permission proof is inconsistent.',
  )

const directProof = z
  .object({
    scope: z.enum([
      nativeDirectHttpsReadScope,
      nativeDirectHttpsPermissionScope,
      nativeDirectSessionReadScope,
      nativeDirectSessionPermissionScope,
    ]),
    directTrustHash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    mutationAllowed: z.boolean(),
    continuedReadRequests: z.literal(0),
    continuedMutationRequests: z.literal(0),
    proxiedReadAttempts: z.literal(0),
    proxiedMutationAttempts: z.literal(0),
    deniedRequests: z.literal(0),
    directAuthorizedReadRequests: z.number().int().min(0),
    directAuthorizedMutationRequests: z.number().int().min(0).max(1),
    directUpstreamReadAttempts: z.number().int().min(0),
    directUpstreamMutationAttempts: z.number().int().min(0).max(1),
    directFulfilledResponses: z.number().int().min(0),
    directDroppedCookieResponses: z.literal(0),
    tlsVerifiedRequests: z.number().int().min(0),
    tlsRejectedRequests: z.literal(0),
  })
  .passthrough()
function assertDirectProof(value: unknown, scope: string, trustHash: string | undefined, requireNavigation: boolean) {
  const p = directProof.parse(value)
  if (
    p.scope !== scope ||
    !trustHash ||
    p.directTrustHash !== trustHash ||
    p.mutationAllowed !== isNativeJourneyPermissionScope(scope) ||
    p.directAuthorizedReadRequests !== p.directUpstreamReadAttempts ||
    p.directAuthorizedMutationRequests !== p.directUpstreamMutationAttempts ||
    p.directFulfilledResponses !== p.directUpstreamReadAttempts + p.directUpstreamMutationAttempts ||
    p.tlsVerifiedRequests !== p.directFulfilledResponses ||
    (!isNativeJourneyPermissionScope(scope) && p.directUpstreamMutationAttempts !== 0) ||
    (requireNavigation && p.directUpstreamReadAttempts === 0)
  )
    throw Error('Native direct HTTPS guard did not prove the reviewed navigation or exact trusted request.')
  if (isNativeDirectSessionScope(scope)) {
    const session = z
      .object({
        directSessionPolicy: z.literal(DIRECT_SESSION_POLICY),
        directSessionAcceptedCookies: z.literal(1),
        directSessionStrippedCookieResponses: z.literal(1),
        directSessionCookieRequests: z.number().int().min(1),
        directSessionRejectedCookies: z.literal(0),
      })
      .passthrough()
      .parse(value)
    if (session.directSessionCookieRequests > p.directUpstreamReadAttempts + p.directUpstreamMutationAttempts - 1)
      throw Error('Native session custody counts differ from verified transport.')
  } else if (Object.keys(p).some(key => key.startsWith('directSession')))
    throw Error('Unexpected native session custody evidence on anonymous scope.')
  return p
}

export function readNativePermissionProofs(
  retained: SealedNativeArtifact,
  result: { reportText: string; exitCode: number | null; engine: 'playwright' | 'selenium' },
  tlsTrustHash?: string,
  directHttps = false,
  directSession = false,
) {
  if (directSession && !directHttps) throw Error('Session permission evidence requires direct HTTPS.')
  if (retained.artifact.engine !== result.engine) throw Error('Native permission evidence engine differs.')
  const payload: Parameters<typeof parseSeleniumNativeResult>[0] = {
    reportText: result.reportText,
    exitCode: result.exitCode,
    ...(tlsTrustHash
      ? directHttps
        ? {
            expectedDirectHttpsTrustHash: tlsTrustHash,
            expectedDirectHttpsSessionPolicy: directSession ? DIRECT_SESSION_POLICY : null,
          }
        : { expectedHttpsTrustHash: tlsTrustHash }
      : {}),
    expectedDiagnosticSteps: expectedNativeDiagnosticSteps(retained),
    expectedAdvancedMetricSteps: expectedAdvancedMetricSteps(retained),
    expectedCases: retained.artifact.cases.map(c => ({
      caseId: c.caseId,
      ...(c.flow ? { flow: c.flow } : {}),
      stepIds: retained.artifact.stepMappings.filter(s => s.caseId === c.caseId).map(s => s.stepId),
    })),
  }
  const pwPayload = {
    ...payload,
    requireManagedPolicy: true,
    requireManagedPermission: true,
    ...(tlsTrustHash
      ? directHttps
        ? { requireManagedDirectHttpsPolicy: true, requireManagedDirectHttpsSessionPolicy: directSession }
        : { requireManagedHttpsPolicy: true }
      : {}),
  }
  const projected =
    result.engine === 'playwright' ? parsePlaywrightNativeResult(pwPayload) : parseSeleniumNativeResult(payload)
  const rows =
    result.engine === 'playwright'
      ? parsePlaywrightNativePolicyEvidence(pwPayload).cases.map(c => ({ caseId: c.caseId, proof: c.policyReceipt }))
      : parseSeleniumNativePolicyEvidence(payload).map(c => ({ caseId: c.caseId, proof: c.policy }))
  const proofs = projected.cases
    .filter(c => c.status === 'passed' || c.status === 'failed')
    .map(c => {
      const raw = rows.find(row => row.caseId === c.caseId)?.proof
      const proof = permissionProofSchema.parse(raw)
      if (proof.caseId !== c.caseId) throw Error('Native permission proof case differs.')
      if (directHttps) {
        const direct = assertDirectProof(
          raw,
          directSession ? nativeDirectSessionPermissionScope : nativeDirectHttpsPermissionScope,
          tlsTrustHash,
          true,
        )
        if (proof.permissionConsumes !== direct.directUpstreamMutationAttempts)
          throw Error('Direct HTTPS permission consumption differs.')
      } else if (
        !proof.continuedReadRequests ||
        !proof.proxiedReadAttempts ||
        proof.scope !== (tlsTrustHash ? nativeHttpsPermissionScope : 'http-loopback-per-request-v1') ||
        proof.tlsTrustHash !== tlsTrustHash ||
        proof.directTrustHash !== undefined
      )
        throw Error('Native permission proof lacks the reviewed case navigation.')
      return { caseId: c.caseId, requestIds: proof.permissionRequestIds, consumedIds: proof.permissionConsumedIds }
    })
  return { projected, proofs }
}

export const playwrightCredentialScope = 'http-loopback-credential-broker-v1'
export const seleniumCredentialScope = 'http-loopback-credential-dom-v1'
export const isNativeCredentialScope = (scope: string | null) =>
  scope === playwrightCredentialScope || scope === seleniumCredentialScope || isNativeCredentialLoginScope(scope)
export const nativeCredentialScope = (engine: 'playwright' | 'selenium') =>
  engine === 'playwright' ? playwrightCredentialScope : seleniumCredentialScope
export function readNativeCredentialProof(
  retained: SealedNativeArtifact,
  result: {
    engine: 'playwright' | 'selenium'
    reportText: string
    exitCode: number | null
  },
  environmentId: string,
  mode: 'dom' | 'login' = 'dom',
) {
  if (retained.artifact.engine !== result.engine || retained.artifact.cases.length !== 1)
    throw Error('Unsupported native credential evidence.')
  if (
    mode === 'login' &&
    (!isNativeCredentialLoginActionSequence(
      retained.artifact.stepMappings.map(s => s.action.id),
      result.engine,
    ) ||
      !hasNativeCredentialLoginSource(retained.artifact))
  )
    throw Error('Native credential login source scope is unavailable.')
  const expectedCases = retained.artifact.cases.map(c => ({
    caseId: c.caseId,
    ...(c.flow ? { flow: c.flow } : {}),
    stepIds: retained.artifact.stepMappings.filter(s => s.caseId === c.caseId).map(s => s.stepId),
  }))
  const expectedCredentialSteps = retained.artifact.stepMappings
    .filter(s => s.action.id === 'browser.forms.fill.configured.credential')
    .map(({ caseId, stepId }) => ({ caseId, stepId }))
  if (!expectedCredentialSteps.length) throw Error('Native credential Action evidence required.')
  const payload = {
    reportText: result.reportText,
    exitCode: result.exitCode,
    expectedCases,
    expectedDiagnosticSteps: expectedNativeDiagnosticSteps(retained),
    expectedAdvancedMetricSteps: expectedAdvancedMetricSteps(retained),
    expectedCredentialSteps,
    expectedCredentialEnvironmentId: environmentId,
    requireManagedPolicy: true,
    requireManagedPermission: true,
    requireManagedCredentials: true,
  }
  if (result.engine === 'selenium') {
    const projected = parseSeleniumNativeResult(payload)
    const row = parseSeleniumNativePolicyEvidence(payload)[0]
    const policy = row?.policy
    if (
      !policy ||
      policy.scope !== (mode === 'login' ? seleniumNativeCredentialLoginScope : seleniumCredentialScope) ||
      policy.credentialMode !== 'brokered-http-loopback-v1' ||
      policy.credentialFillCount !== expectedCredentialSteps.length ||
      !policy.continuedReadRequests ||
      !policy.proxiedReadAttempts ||
      row.caseId !== expectedCases[0].caseId ||
      !['passed', 'failed'].includes(projected.cases[0]?.status ?? '') ||
      expectedCredentialSteps.some(
        step =>
          !projected.cases
            .find(c => c.caseId === step.caseId)
            ?.steps.some(s => s.stepId === step.stepId && s.status === 'passed'),
      )
    )
      throw Error('Native DOM-only credential execution did not establish a verdict with zero writes.')
    const login = policy.scope === seleniumNativeCredentialLoginScope
    if (
      login &&
      (policy.permissionRequests !== 1 ||
        policy.permissionApprovals !== 1 ||
        policy.permissionConsumes !== 1 ||
        policy.permissionViolations !== 0 ||
        policy.permissionRequestIds.length !== 1 ||
        JSON.stringify(policy.permissionRequestIds) !== JSON.stringify(policy.permissionConsumedIds) ||
        !retained.artifact.stepMappings.some(
          s =>
            s.action.id === 'browser.mouse.click' &&
            projected.cases[0].steps.some(step => step.stepId === s.stepId && step.status === 'passed'),
        ))
    )
      throw Error('Native credential login request evidence is inconsistent.')
    return {
      projected,
      proof: { version: '1' as const, requestId: policy.credentialRequestId, caseId: row.caseId, environmentId },
      requestIds: login ? policy.permissionRequestIds : [],
      consumedIds: login ? policy.permissionConsumedIds : [],
    }
  }
  const projected = parsePlaywrightNativeResult(payload)
  const proofs = parsePlaywrightNativeCredentialEvidence(payload).cases
  const policy = parsePlaywrightNativePolicyEvidence(payload).cases[0]?.policyReceipt
  const proof = proofs[0]
  if (
    !proof?.credentialReceipt ||
    !policy ||
    policy.scope !== 'http-loopback-per-request-v1' ||
    policy.permissionRequests !== (mode === 'login' ? 1 : 0) ||
    policy.permissionApprovals !== (mode === 'login' ? 1 : 0) ||
    policy.permissionConsumes !== (mode === 'login' ? 1 : 0) ||
    policy.permissionViolations ||
    policy.permissionRequestIds?.length !== (mode === 'login' ? 1 : 0) ||
    policy.permissionConsumedIds?.length !== (mode === 'login' ? 1 : 0) ||
    JSON.stringify(policy.permissionRequestIds) !== JSON.stringify(policy.permissionConsumedIds) ||
    policy.continuedMutationRequests !== (mode === 'login' ? 1 : 0) ||
    policy.proxiedMutationAttempts !== (mode === 'login' ? 1 : 0) ||
    policy.deniedRequests ||
    !policy.continuedReadRequests ||
    !policy.proxiedReadAttempts ||
    !['passed', 'failed'].includes(projected.cases[0]?.status ?? '')
  )
    throw Error('Native credential execution did not establish a verdict in its exact reviewed request scope.')
  return {
    projected,
    proof: proof.credentialReceipt,
    requestIds: policy.permissionRequestIds!,
    consumedIds: policy.permissionConsumedIds!,
  }
}

/** Native reporters are normalized by engine, not by compiling Cucumber output.
 * Every step is matched to the retained action/step identity. */
export async function readNativeQualificationResult(input: {
  repository: EngineNativeArtifactRepository
  projectId: string
  result: Awaited<ReturnType<typeof launchMaterializedNativeQualification>>
  policy?: { scope: string; requireNavigation: boolean; credentialEnvironmentId?: string; tlsTrustHash?: string }
}) {
  const { result } = input
  const retained = await input.repository.read({
    projectId: input.projectId,
    engine: result.engine,
    artifactHash: result.artifactHash,
  })
  return verifyHistoricalNativeResult(retained, result, input.policy)
}

/** Evidence-only verification. Retired source may describe a prior execution but cannot be launched. */
export function verifyHistoricalNativeResult(
  retained: SealedNativeArtifact,
  result: Awaited<ReturnType<typeof launchMaterializedNativeQualification>>,
  policy?: { scope: string; requireNavigation: boolean; credentialEnvironmentId?: string; tlsTrustHash?: string },
) {
  if (
    retained.artifactHash !== result.artifactHash ||
    retained.artifact.engine !== result.engine ||
    retained.artifact.executableHash !== result.executableHash ||
    'sha256:' + createHash('sha256').update(result.reportText).digest('hex') !== result.reportHash ||
    result.closure.runtimeBrowserCleanup !== 'CLOSE_ACKNOWLEDGED'
  )
    throw Error('Native execution evidence does not match the retained artifact.')
  const expectedCases = retained.artifact.cases.map(c => ({
    caseId: c.caseId,
    ...(c.flow ? { flow: c.flow } : {}),
    stepIds: retained.artifact.stepMappings.filter(s => s.caseId === c.caseId).map(s => s.stepId),
  }))
  const payload = {
    reportText: result.reportText,
    exitCode: result.exitCode,
    expectedCases,
    expectedDiagnosticSteps: expectedNativeDiagnosticSteps(retained),
    expectedAdvancedMetricSteps: expectedAdvancedMetricSteps(retained),
  }
  const reviewedDownloads = requiresReviewedDownloadScope(retained.artifact.stepMappings.map(s => s.action.id))
  // File assertions carry the same-origin read-only proof even when admitted
  // through an ordinary exact independent target review.
  if (reviewedDownloads && policy?.scope === independentNativeTargetScope)
    policy = { scope: nativePolicyScope(result.engine), requireNavigation: true }
  if (!policy || policy.scope === independentNativeTargetScope)
    return result.engine === 'playwright' ? parsePlaywrightNativeResult(payload) : parseSeleniumNativeResult(payload)
  if (policy.scope === nativeCredentialLoginScopeForEngine(result.engine) && policy.credentialEnvironmentId)
    return readNativeCredentialProof(retained, result, policy.credentialEnvironmentId, 'login').projected
  if (policy.scope === nativeCredentialScope(result.engine) && policy.credentialEnvironmentId)
    return readNativeCredentialProof(retained, result, policy.credentialEnvironmentId).projected
  const https = isNativeHttpsPolicyScope(policy.scope)
  const directHttps = isNativeDirectHttpsPolicyScope(policy.scope)
  const directSession = isNativeDirectSessionScope(policy.scope)
  if (https !== !!policy.tlsTrustHash) throw Error('Native HTTPS proof requires the exact reviewed TLS trust digest.')
  if (isNativeJourneyPermissionScope(policy.scope))
    return readNativePermissionProofs(retained, result, policy.tlsTrustHash, directHttps, directSession).projected
  const expectedScope = https
    ? ownedNativeJourneyPolicyScope(result.engine, false, true, directHttps, directSession)
    : nativePolicyScope(result.engine)
  if (policy.scope !== expectedScope) throw Error('Native policy scope differs from the admitted engine.')
  const httpsPayload: Parameters<typeof parseSeleniumNativeResult>[0] = policy.tlsTrustHash
    ? {
        ...payload,
        ...(directHttps
          ? {
              expectedDirectHttpsTrustHash: policy.tlsTrustHash,
              expectedDirectHttpsSessionPolicy: directSession ? DIRECT_SESSION_POLICY : null,
            }
          : { expectedHttpsTrustHash: policy.tlsTrustHash }),
      }
    : payload
  const pwPayload = {
    ...httpsPayload,
    requireManagedPolicy: true,
    ...(https
      ? directHttps
        ? { requireManagedDirectHttpsPolicy: true, requireManagedDirectHttpsSessionPolicy: directSession }
        : { requireManagedHttpsPolicy: true }
      : {}),
  }
  const projected =
    result.engine === 'playwright' ? parsePlaywrightNativeResult(pwPayload) : parseSeleniumNativeResult(httpsPayload)
  if (directHttps) {
    const proofs =
      result.engine === 'playwright'
        ? parsePlaywrightNativePolicyEvidence(pwPayload).cases.map(c => ({ caseId: c.caseId, proof: c.policyReceipt }))
        : parseSeleniumNativePolicyEvidence(httpsPayload).map(c => ({ caseId: c.caseId, proof: c.policy }))
    for (const c of projected.cases)
      if (c.status === 'passed' || c.status === 'failed')
        assertDirectProof(
          proofs.find(p => p.caseId === c.caseId)?.proof,
          directSession ? nativeDirectSessionReadScope : nativeDirectHttpsReadScope,
          policy.tlsTrustHash,
          policy.requireNavigation,
        )
    return projected
  }
  // An assertion failure is product evidence too. Without an actual guard
  // receipt it cannot be distinguished from a failed/compromised guard.
  if (result.engine === 'playwright') {
    const proofs = parsePlaywrightNativePolicyEvidence(pwPayload).cases
    for (const c of projected.cases) {
      if (c.status !== 'passed' && c.status !== 'failed') continue
      const proof = proofs.find(p => p.caseId === c.caseId)?.policyReceipt
      if (
        !proof ||
        proof.scope !== expectedScope ||
        (https && (!('tlsTrustHash' in proof) || proof.tlsTrustHash !== policy.tlsTrustHash)) ||
        proof.mutationAllowed ||
        proof.continuedMutationRequests ||
        proof.proxiedMutationAttempts ||
        proof.deniedRequests ||
        (policy.requireNavigation && (!proof.continuedReadRequests || !proof.proxiedReadAttempts))
      )
        throw Error('Native Playwright read-only guard did not prove the observed case verdict.')
    }
  } else {
    const proofs = parseSeleniumNativePolicyEvidence(httpsPayload)
    for (const c of projected.cases) {
      if (c.status !== 'passed' && c.status !== 'failed') continue
      const proof = proofs.find(p => p.caseId === c.caseId)?.policy
      if (
        !proof ||
        proof.scope !== expectedScope ||
        (https && (!('tlsTrustHash' in proof) || proof.tlsTrustHash !== policy.tlsTrustHash)) ||
        (policy.requireNavigation && (!proof.continuedReadRequests || !proof.proxiedReadAttempts))
      )
        throw Error('Native Selenium read-only guard did not prove the observed case verdict.')
    }
  }
  return projected
}
