import { describe, expect, it } from 'vitest'
import { prepareSeleniumArtifact } from './selenium'

const action = { id: 'action', version: '1', definitionHash: 'sha256:' + '1'.repeat(64) }
const make = (operationId: string, inputs: Record<string, string | number | boolean | string[]>, stepId = 'step') => ({
  operationId,
  inputs,
  stepId,
  version: '1' as const,
  action,
})
const open = make('browser.navigation.navigate.to.environment.base.url', {}, 'open')
const fixture = {
  caseId: 'case-50',
  scenarioRevisionId: 'rev-1',
  title: 'Shipping from $50',
  steps: [
    open,
    make(
      'browser.text.assertion.assert.element.equals.text',
      { elementName: '#shipping', shouldEqual: true, elementText: 'Free' },
      'check-shipping',
    ),
  ],
}

describe('engine-native Selenium artifact', () => {
  it('emits deterministic native driver source, runner and exact identity without Cucumber or Playwright', () => {
    const built = prepareSeleniumArtifact({ cases: [fixture] })
    expect(prepareSeleniumArtifact({ cases: [fixture] })).toEqual(built)
    expect(built.engine).toBe('selenium')
    expect(built.stepMappings).toEqual(
      fixture.steps.map(({ stepId, action }) => ({
        caseId: fixture.caseId,
        scenarioRevisionId: fixture.scenarioRevisionId,
        stepId,
        action,
      })),
    )
    expect(built.entrypoint.slice(0, 3)).toEqual(['node', '--test', '--test-concurrency=1'])
    expect(built.files.map(f => f.path)).toContain('package-lock.json')
    expect(built.files.find(f => f.path === 'managed-policy.cjs')?.source).toContain(
      'APPRAISE_NATIVE_SELENIUM_POLICY_V1',
    )
    const source = built.files.find(f => f.path.endsWith('.test.cjs'))!.source
    expect(source).toContain("require('selenium-webdriver')")
    expect(source).toContain("require('node:test')")
    expect(source).toContain('actions.assertTextEquality(context,')
    expect(source).toContain('Step check-shipping failed')
    const helpers = built.files.find(f => f.path === 'actions.cjs')!.source
    expect(helpers).toContain(".getProperty('textContent')")
    expect(helpers).toContain(".getProperty('value')")
    expect(helpers).not.toContain('.getDomProperty(')
    expect(built.files.map(f => f.source).join('\n')).not.toMatch(/require\(['"](?:playwright|@cucumber)/)
    const manifest = JSON.parse(built.files.find(f => f.path === 'package.json')!.source)
    expect(manifest.devDependencies).toEqual({ 'selenium-webdriver': '4.55.0' })
  })

  it('rejects alternate runtime, unknown operations, non-CSS locator and unqualified Journey semantics', () => {
    for (const bad of [
      make('browser.unknown', {}),
      make('browser.assertions.text', { target: 'text=Free', text: 'Free' }),
      { ...make('browser.mouse.click', { target: '#submit' }), locatorMode: 'journey' as const },
    ])
      expect(() =>
        prepareSeleniumArtifact({ cases: [{ ...fixture, steps: [open, bad] }], changesData: true }),
      ).toThrow()
  })

  it('requires explicit classification for data-changing actions, and preserves portable opt-in', () => {
    const click = make('browser.mouse.click', { target: '#submit' })
    const c = { ...fixture, steps: [open, click] }
    expect(() => prepareSeleniumArtifact({ cases: [c] })).toThrow(/changesData/)
    const built = prepareSeleniumArtifact({ cases: [c], changesData: true })
    expect(built.files.find(f => f.path.endsWith('.test.cjs'))!.source).toContain(
      "process.env.APPRAISE_ALLOW_CHANGES !== 'true'",
    )
  })

  it('rejects ambiguous IDs and cross-origin relative path forms', () => {
    expect(() => prepareSeleniumArtifact({ cases: [fixture, fixture] })).toThrow(/Duplicate/)
    expect(() => prepareSeleniumArtifact({ cases: [{ ...fixture, steps: [open, open] }] })).toThrow(/Duplicate/)
    expect(() =>
      prepareSeleniumArtifact({
        cases: [{ ...fixture, steps: [make('browser.navigation.goto', { url: '//outside' })] }],
      }),
    ).toThrow()
  })
})
