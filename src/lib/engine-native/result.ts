import { createHash } from 'node:crypto'
import { parsePlaywrightNativePolicyEvidence, parsePlaywrightNativeResult } from './playwright-result'
import { parseSeleniumNativePolicyEvidence, parseSeleniumNativeResult } from './selenium-result'
import type { SealedNativeArtifact } from './artifact'
import type { EngineNativeArtifactRepository } from './repository'
import type { launchMaterializedNativeQualification } from './launch'

export function nativePolicyScope(engine: 'playwright' | 'selenium') {
  return engine === 'playwright' ? 'http-loopback-origin-method-v1' : 'http-loopback-get-head-v1'
}

/** Native reporters are normalized by engine, not by compiling Cucumber output.
 * Every step is matched to the retained action/step identity. */
export async function readNativeQualificationResult(input: {
  repository: EngineNativeArtifactRepository
  projectId: string
  result: Awaited<ReturnType<typeof launchMaterializedNativeQualification>>
  policy?: { scope: string; requireNavigation: boolean }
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
  policy?: { scope: string; requireNavigation: boolean },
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
    stepIds: retained.artifact.stepMappings.filter(s => s.caseId === c.caseId).map(s => s.stepId),
  }))
  const payload = { reportText: result.reportText, exitCode: result.exitCode, expectedCases }
  if (!policy)
    return result.engine === 'playwright' ? parsePlaywrightNativeResult(payload) : parseSeleniumNativeResult(payload)
  if (policy.scope !== nativePolicyScope(result.engine))
    throw Error('Native policy scope differs from the admitted engine.')
  const projected =
    result.engine === 'playwright'
      ? parsePlaywrightNativeResult({ ...payload, requireManagedPolicy: true })
      : parseSeleniumNativeResult(payload)
  // An assertion failure is product evidence too. Without an actual guard
  // receipt it cannot be distinguished from a failed/compromised guard.
  if (result.engine === 'playwright') {
    const proofs = parsePlaywrightNativePolicyEvidence({ ...payload, requireManagedPolicy: true }).cases
    for (const c of projected.cases) {
      if (c.status !== 'passed' && c.status !== 'failed') continue
      const proof = proofs.find(p => p.caseId === c.caseId)?.policyReceipt
      if (
        !proof ||
        proof.mutationAllowed ||
        proof.continuedMutationRequests ||
        proof.proxiedMutationAttempts ||
        proof.deniedRequests ||
        (policy.requireNavigation && (!proof.continuedReadRequests || !proof.proxiedReadAttempts))
      )
        throw Error('Native Playwright read-only guard did not prove the observed case verdict.')
    }
  } else {
    const proofs = parseSeleniumNativePolicyEvidence(payload)
    for (const c of projected.cases) {
      if (c.status !== 'passed' && c.status !== 'failed') continue
      const proof = proofs.find(p => p.caseId === c.caseId)?.policy
      if (!proof || (policy.requireNavigation && (!proof.continuedReadRequests || !proof.proxiedReadAttempts)))
        throw Error('Native Selenium read-only guard did not prove the observed case verdict.')
    }
  }
  return projected
}
