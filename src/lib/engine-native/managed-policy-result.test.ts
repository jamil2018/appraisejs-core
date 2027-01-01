import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { sealNativeArtifact, type EngineNativePlan, type NativeEngine } from './artifact'
import { preparePlaywrightArtifact } from './playwright'
import { prepareSeleniumArtifact } from './selenium'
import { nativePolicyScope, verifyHistoricalNativeResult } from './result'

const plan: EngineNativePlan = {
  cases: [
    {
      caseId: 'owned',
      scenarioRevisionId: 'rev-1',
      title: 'Owned fixture',
      steps: [
        {
          stepId: 'open',
          operationId: 'browser.navigation.goto',
          version: '1',
          action: { id: 'browser.navigation.goto', version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
          inputs: { url: '/' },
        },
      ],
    },
  ],
}
// Synthetic parser contract only, not physical browser evidence.
function fixture(engine: NativeEngine, receipt: 'missing' | 'valid' | 'foreign' | 'zero' | 'mutation') {
  const generated = engine === 'playwright' ? preparePlaywrightArtifact(plan) : prepareSeleniumArtifact(plan)
  const sealed = sealNativeArtifact({ projectId: 'owned-project', engine, plan, generated })
  const caseId = receipt === 'foreign' ? 'foreign' : 'owned'
  const reads = receipt === 'zero' ? 0 : 1
  const policy = {
    caseId,
    scope: nativePolicyScope(engine),
    continuedReadRequests: reads,
    proxiedReadAttempts: reads,
    unscopedWireDenials: 0,
  }
  const annotations = [{ type: 'appraise.caseId', description: 'owned' }]
  if (receipt !== 'missing')
    annotations.push({
      type: 'appraise.policyReceipt',
      description: JSON.stringify({
        ...policy,
        version: '1',
        mutationAllowed: receipt === 'mutation',
        continuedMutationRequests: receipt === 'mutation' ? 1 : 0,
        proxiedMutationAttempts: receipt === 'mutation' ? 1 : 0,
        deniedRequests: 0,
      }),
    })
  const raw =
    engine === 'playwright'
      ? {
          errors: [],
          suites: [
            {
              specs: [
                {
                  title: 'owned: Owned fixture',
                  tests: [
                    {
                      annotations,
                      expectedStatus: 'passed',
                      status: 'expected',
                      results: [
                        {
                          status: 'passed',
                          retry: 0,
                          duration: 1,
                          errors: [],
                          annotations,
                          steps: [{ title: 'open', duration: 1 }],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        }
      : {
          version: 1,
          engine: 'selenium',
          cases: [
            {
              caseId: 'owned',
              outcome: 'passed',
              steps: [{ caseId: 'owned', stepId: 'open', status: 'passed', durationMs: 1 }],
              ...(receipt === 'missing' ? {} : { policy }),
            },
          ],
          invalid: [],
          summary: { success: true, counts: { tests: 1, passed: 1, failed: 0, skipped: 0, cancelled: 0, todo: 0 } },
        }
  const reportText = JSON.stringify(raw)
  return {
    sealed,
    result: {
      artifactHash: sealed.artifactHash,
      executableHash: sealed.artifact.executableHash,
      engine,
      exitCode: 0,
      reportText,
      reportHash: 'sha256:' + createHash('sha256').update(reportText).digest('hex'),
      closure: {
        kind: 'group_exit_observed' as const,
        groupId: 1,
        observedAt: '2027-01-01T00:00:00Z',
        supervisorProtocol: 'appraise.owned-supervisor/v1' as const,
        runtimeBrowserCleanup: 'CLOSE_ACKNOWLEDGED' as const,
      },
    },
  }
}
describe('managed native verdict requires independently parsed case policy proof', () => {
  it.each(['playwright', 'selenium'] as const)(
    'admits qualified %s and refuses missing/wrong scope or case',
    engine => {
      const good = fixture(engine, 'valid')
      const missing = fixture(engine, 'missing')
      const foreign = fixture(engine, 'foreign')
      const policy = { scope: nativePolicyScope(engine), requireNavigation: true }
      expect(verifyHistoricalNativeResult(good.sealed, good.result, policy).cases[0].status).toBe('passed')
      expect(verifyHistoricalNativeResult(missing.sealed, missing.result).cases[0].status).toBe('passed')
      expect(() => verifyHistoricalNativeResult(missing.sealed, missing.result, policy)).toThrow()
      expect(() => verifyHistoricalNativeResult(foreign.sealed, foreign.result, policy)).toThrow()
      expect(() => verifyHistoricalNativeResult(good.sealed, good.result, { ...policy, scope: 'foreign' })).toThrow()
      const zero = fixture(engine, 'zero')
      expect(() => verifyHistoricalNativeResult(zero.sealed, zero.result, policy)).toThrow()
    },
  )
  it('refuses a native Playwright mutation grant even with a successful terminal result', () => {
    const f = fixture('playwright', 'mutation')
    expect(() =>
      verifyHistoricalNativeResult(f.sealed, f.result, {
        scope: nativePolicyScope('playwright'),
        requireNavigation: true,
      }),
    ).toThrow()
  })
})

it.each(['playwright', 'selenium'] as const)(
  'direct HTTPS %s evidence must match the frozen hash, navigation and non-relay proof',
  engine => {
    const trust = 'sha256:' + 'f'.repeat(64)
    const { sealed, result } = fixture(engine, 'valid')
    const scope = 'https-direct-authorized-read-v1'
    const proof = {
      scope,
      mutationAllowed: false,
      continuedReadRequests: 0,
      continuedMutationRequests: 0,
      proxiedReadAttempts: 0,
      proxiedMutationAttempts: 0,
      deniedRequests: 0,
      unscopedWireDenials: 0,
      directTrustHash: trust,
      directTrustMode: 'custom-public-ca',
      directAuthorizedReadRequests: 1,
      directAuthorizedMutationRequests: 0,
      directUpstreamReadAttempts: 1,
      directUpstreamMutationAttempts: 0,
      directFulfilledResponses: 1,
      directResponseBytes: 100,
      tlsVerifiedRequests: 1,
      tlsRejectedRequests: 0,
      directDroppedCookieResponses: 0,
    }
    function withProof(p: Record<string, unknown>) {
      const raw = JSON.parse(result.reportText)
      if (engine === 'playwright') {
        const test = raw.suites[0].specs[0].tests[0]
        const annotations = [
          { type: 'appraise.caseId', description: 'owned' },
          { type: 'appraise.policyReceipt', description: JSON.stringify({ ...p, version: '1', caseId: 'owned' }) },
        ]
        test.annotations = annotations
        test.results[0].annotations = annotations
      } else raw.cases[0].policy = { ...p, caseId: 'owned' }
      const reportText = JSON.stringify(raw)
      return { ...result, reportText, reportHash: 'sha256:' + createHash('sha256').update(reportText).digest('hex') }
    }
    const policy = { scope, tlsTrustHash: trust, requireNavigation: true }
    expect(verifyHistoricalNativeResult(sealed, withProof(proof), policy).cases[0].status).toBe('passed')
    expect(() =>
      verifyHistoricalNativeResult(sealed, withProof(proof), { ...policy, tlsTrustHash: 'sha256:' + 'a'.repeat(64) }),
    ).toThrow()
    expect(() =>
      verifyHistoricalNativeResult(sealed, withProof({ ...proof, proxiedReadAttempts: 1 }), policy),
    ).toThrow()
    expect(() =>
      verifyHistoricalNativeResult(
        sealed,
        withProof({
          ...proof,
          directAuthorizedReadRequests: 0,
          directUpstreamReadAttempts: 0,
          directFulfilledResponses: 0,
          tlsVerifiedRequests: 0,
        }),
        policy,
      ),
    ).toThrow()
    expect(() =>
      verifyHistoricalNativeResult(sealed, withProof(proof), { ...policy, scope: 'https-loopback-get-head-v1' }),
    ).toThrow()
    const sessionPolicy = { ...policy, scope: 'https-direct-session-authorized-read-v1' }
    const sessionProof = {
      ...proof,
      scope: sessionPolicy.scope,
      directAuthorizedReadRequests: 2,
      directUpstreamReadAttempts: 2,
      directFulfilledResponses: 2,
      tlsVerifiedRequests: 2,
      directSessionPolicy: 'ephemeral-exact-origin-cookie-v1',
      directSessionAcceptedCookies: 1,
      directSessionStrippedCookieResponses: 1,
      directSessionCookieRequests: 1,
      directSessionRejectedCookies: 0,
    }
    expect(verifyHistoricalNativeResult(sealed, withProof(sessionProof), sessionPolicy).cases[0].status).toBe('passed')
    expect(() => verifyHistoricalNativeResult(sealed, withProof(sessionProof), policy)).toThrow()
    expect(() => verifyHistoricalNativeResult(sealed, withProof(proof), sessionPolicy)).toThrow()
    for (const altered of [
      { ...sessionProof, directSessionAcceptedCookies: 0 },
      { ...sessionProof, directSessionStrippedCookieResponses: 0 },
      { ...sessionProof, directSessionCookieRequests: 2 },
      { ...sessionProof, directSessionRejectedCookies: 1 },
    ])
      expect(() => verifyHistoricalNativeResult(sealed, withProof(altered), sessionPolicy)).toThrow()
  },
)
