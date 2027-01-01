import { describe, it, expect } from 'vitest'
import { parseSeleniumNativeLocator } from './selenium-selector'
import { prepareSeleniumArtifact } from './selenium'

const action = { id: 'action', version: '1', definitionHash: 'sha256:' + '1'.repeat(64) }
describe('native Selenium reviewed locator dialect', () => {
  it('keeps exact standard CSS proven by Journey structural bindings without any selector conversion', () => {
    for (const css of [
      '#shipping',
      'header input',
      'html:nth-of-type(1) > body:nth-of-type(1) > main:nth-of-type(1) > h2:nth-of-type(1)',
      ':is(header,[role=banner]) input[data-field="query"]',
      'button.primary[data-testid="Add item"]',
      '[role="heading"], h1',
      'main :not(.hidden) > h2',
    ])
      expect(parseSeleniumNativeLocator('css=' + css)).toEqual({ kind: 'css', css })
  })
  it('admits explicit exact rendered-text only, not the prior engine selector semantics', () => {
    const expected = 'Free "shipping"'
    expect(parseSeleniumNativeLocator('selenium-text=' + JSON.stringify(expected))).toEqual({
      kind: 'rendered-text',
      expected,
    })
    for (const selector of [
      'role=button[name="Add"]',
      'text=Receipt',
      'css=:text-is("Receipt"):visible',
      'css=button:visible',
      'css=main >> text=Receipt',
      'css=//button',
      'css=:is(header input,main)',
      'selenium-text=""',
      'selenium-text=" trailing "',
      'selenium-text="' + String.fromCharCode(92) + 'u0041"',
      'selenium-text=Receipt',
    ])
      expect(parseSeleniumNativeLocator(selector), selector).toBeUndefined()
  })
  it('does not reinterpret rendered-text selectors as mutating control locators or unlock unqualified Journey attribution', () => {
    const open = {
      stepId: 'open',
      operationId: 'browser.navigation.navigate.to.environment.base.url',
      version: '1' as const,
      inputs: {},
      action,
    }
    const next = {
      stepId: 'next',
      operationId: 'browser.mouse.click',
      version: '1' as const,
      inputs: { target: 'selenium-text="Receipt"' },
      action,
    }
    const plan = {
      cases: [{ caseId: 'id', scenarioRevisionId: 'rev', title: 'reviewed', steps: [open, next] }],
      changesData: true,
    }
    expect(() => prepareSeleniumArtifact(plan)).toThrow(/only qualified for read-only/)
    expect(() =>
      prepareSeleniumArtifact({
        ...plan,
        cases: [
          {
            ...plan.cases[0],
            steps: [open, { ...next, operationId: 'browser.assertions.visible', locatorMode: 'journey' }],
          },
        ],
      }),
    ).not.toThrow()
    expect(() =>
      prepareSeleniumArtifact({
        ...plan,
        cases: [
          { ...plan.cases[0], steps: [open, { ...next, inputs: { target: '#submit' }, locatorMode: 'journey' }] },
        ],
      }),
    ).toThrow(/Journey Selenium operation not qualified/)
    expect(() =>
      prepareSeleniumArtifact({
        ...plan,
        cases: [{ ...plan.cases[0], steps: [open, { ...next, operationId: 'browser.assertions.visible' }] }],
      }),
    ).not.toThrow()
  })
})
