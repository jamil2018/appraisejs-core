import { prepareSeleniumArtifact } from '@/lib/engine-native/selenium'
import { describe, expect, it } from 'vitest'
import {
  assertOwnedPassiveNativeJourneyPolicy,
  assertOwnedSingleClickNativePermissionPolicy,
} from './native-journey-policy'
import type { VerifiedRun } from '../../../packages/cucumber-runtime/src/verified-run'

const actions = [
  'browser.navigation.goto',
  'browser.navigation.assertion.assert.url.route.equals',
  'browser.synchronization.wait.for.element.state',
  'browser.assertions.visible',
  'browser.text.assertion.assert.element.equals.text',
]
const policy: VerifiedRun = {
  kind: 'inspect',
  caseId: 'owned',
  origin: 'http://127.0.0.1:43218',
  route: '/explore',
  loadResources: true,
  expected: 'Explore',
  bindings: { result: 'h1' },
  operations: actions,
}
const check = (value: VerifiedRun, selected = actions) =>
  assertOwnedPassiveNativeJourneyPolicy(value, policy.origin, policy.caseId, selected)
describe('owned passive native Journey policy admission', () => {
  it('prepares only engine-native Selenium passive Journey source, not an unqualified click', () => {
    const selector = 'css=html:nth-of-type(1) > body:nth-of-type(1) > main:nth-of-type(1) > h1:nth-of-type(1)'
    const inputs: Array<Record<string, string | boolean>> = [
      { url: '/explore' },
      { route: '/explore' },
      { state: 'visible', elementName: selector },
      { target: selector },
      { shouldEqual: true, elementText: 'Explore', elementName: selector },
    ]
    const steps = actions.map((operationId, index) => ({
      stepId: 's' + index,
      operationId,
      version: '1' as const,
      locatorMode: 'journey' as const,
      inputs: inputs[index],
      action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
    }))
    const value = { cases: [{ caseId: 'owned', scenarioRevisionId: 'approved', title: 'Explore', steps }] }
    expect(prepareSeleniumArtifact(value).stepMappings.map(m => m.action.id)).toEqual(actions)
    const click = {
      ...steps[0],
      stepId: 'unqualified',
      operationId: 'browser.mouse.click',
      inputs: { target: selector },
      action: { ...steps[0].action, id: 'browser.mouse.click' },
    }
    expect(() => prepareSeleniumArtifact({ cases: [{ ...value.cases[0], steps: [...steps, click] }] })).toThrow(
      /Journey Selenium operation/,
    )
  })
  it('admits only an approved passive inspect with resource loads allowed', () => {
    expect(() => check(policy)).not.toThrow()
    for (const changed of [
      { ...policy, loadResources: undefined },
      { ...policy, kind: 'activate' as const },
      { ...policy, bindings: { permission: 'ask' } },
      { ...policy, origin: 'http://127.0.0.1:43219' },
      { ...policy, detailRoute: '/other' },
      { ...policy, query: 'unexpected' },
      { ...policy, route: '//external' },
      { ...policy, operations: [...actions, 'browser.mouse.click'] },
      { ...policy, operations: [...actions, 'browser.navigation.goto'] },
    ])
      expect(() => check(changed)).toThrow()
    expect(() => check(policy, actions.slice().reverse())).toThrow()
  })
})

describe('native verified one-click mutation permission admission', () => {
  it('requires an explicit ask policy and single exact approved click', () => {
    const clicks = [...actions.slice(0, 2), 'browser.mouse.click', ...actions.slice(2)]
    const activated = {
      ...policy,
      kind: 'activate' as const,
      bindings: { permission: 'ask', field: '#submit', result: 'h1' },
      operations: clicks,
    }
    const verify = (value: VerifiedRun, ids = clicks) =>
      assertOwnedSingleClickNativePermissionPolicy(value, policy.origin, policy.caseId, ids)
    expect(() => verify(activated)).not.toThrow()
    expect(() => verify({ ...activated, bindings: { ...activated.bindings, permission: undefined } })).toThrow()
    expect(() => verify({ ...activated, operations: [...clicks, 'browser.mouse.click'] })).toThrow()
    expect(() => verify({ ...activated, loadResources: undefined })).toThrow()
    const inputs: Array<Record<string, string | boolean>> = [
      { url: '/explore' },
      { route: '/explore' },
      { target: '#submit' },
      { state: 'visible', elementName: 'h1' },
      { target: 'h1' },
      { shouldEqual: true, elementText: 'Explore', elementName: 'h1' },
    ]
    const steps = clicks.map((operationId, index) => ({
      stepId: 's' + index,
      operationId,
      version: '1' as const,
      locatorMode: 'journey' as const,
      inputs: inputs[index],
      action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
    }))
    const plan = {
      changesData: true,
      cases: [{ caseId: 'owned', scenarioRevisionId: 'rev', title: 'One owned click', steps }],
    }
    expect(() => prepareSeleniumArtifact(plan)).toThrow(/Journey Selenium operation/)
    expect(
      prepareSeleniumArtifact({ ...plan, permissionMode: 'per-request-v1' }).stepMappings.map(m => m.action.id),
    ).toEqual(clicks)
  })
})
