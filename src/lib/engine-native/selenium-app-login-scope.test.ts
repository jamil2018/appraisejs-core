import { describe, expect, it } from 'vitest'
import { engineNativePlanSchema, hashReviewedNativePlan, sealNativeArtifact } from './artifact'
import { prepareSeleniumArtifact } from './selenium'
import { hasNativeCredentialLoginSource, nativeCredentialLoginScopeForEngine } from './credential-login-scope'

const step = (stepId: string, operationId: string, inputs: Record<string, string | boolean>) => ({
  stepId,
  operationId,
  inputs,
  version: '1' as const,
  action: { id: operationId, version: '1', definitionHash: 'sha256:' + '1'.repeat(64) },
})
const plan = {
  changesData: true,
  permissionMode: 'per-request-v1' as const,
  credentialSubmissionPath: '/login' as const,
  cases: [
    {
      caseId: 'owned-case',
      scenarioRevisionId: 'owned-rev',
      title: 'Owned login',
      steps: [
        step('open', 'browser.navigation.goto', { url: '/' }),
        step('username', 'browser.forms.fill.configured.credential', { target: '#username' }),
        step('password', 'browser.forms.fill.configured.credential', { target: '#password' }),
        step('click', 'browser.mouse.click', { target: '#submit' }),
        step('verify', 'browser.text.assertion.assert.element.equals.text', {
          elementName: '#status',
          shouldEqual: true,
          elementText: 'Signed in',
        }),
      ],
    },
  ],
}
describe('Selenium app reviewed login scope', () => {
  it('binds path and protected source once in the selected engine plan', () => {
    expect(engineNativePlanSchema.parse(plan)).toEqual(plan)
    const generated = prepareSeleniumArtifact(plan)
    expect(hasNativeCredentialLoginSource(generated)).toBe(true)
    const retained = sealNativeArtifact({ projectId: 'owned', engine: 'selenium', plan, generated })
    expect(retained.artifact.planHash).toBe(hashReviewedNativePlan('selenium', plan))
    expect(retained.artifact.engine).toBe('selenium')
    expect(nativeCredentialLoginScopeForEngine('selenium')).toBe('http-loopback-credential-auth-v1')
    expect(nativeCredentialLoginScopeForEngine('playwright')).toBe('http-loopback-credential-login-v1')
    const substituted = {
      ...generated,
      files: generated.files.map(f => ({
        ...f,
        source: f.source.replace('credentialSubmissionPath:"/login"', 'credentialSubmissionPath:"/other"'),
      })),
    }
    expect(() => sealNativeArtifact({ projectId: 'owned', engine: 'selenium', plan, generated: substituted })).toThrow(
      'reviewed scope',
    )
  })
  it('fails closed for alternate paths, unreviewed writes, missing permission and wrong fill count', () => {
    for (const bad of [
      { ...plan, credentialSubmissionPath: '/other' },
      { ...plan, permissionMode: undefined },
      { ...plan, credentialSubmissionPath: undefined },
      { ...plan, cases: [{ ...plan.cases[0], steps: plan.cases[0].steps.filter(s => s.stepId !== 'username') }] },
      {
        ...plan,
        cases: [
          {
            ...plan.cases[0],
            steps: [...plan.cases[0].steps, step('second', 'browser.mouse.click', { target: '#submit' })],
          },
        ],
      },
    ])
      expect(engineNativePlanSchema.safeParse(bad).success).toBe(false)
  })
})
