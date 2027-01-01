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
