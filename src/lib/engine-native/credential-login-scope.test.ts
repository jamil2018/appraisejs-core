import { describe, expect, it } from 'vitest'
import { isNativeCredentialLoginActionSequence as eligible } from './credential-login-scope'
const open = 'browser.navigation.goto',
  fill = 'browser.forms.fill.configured.credential',
  click = 'browser.mouse.click',
  assert = 'browser.text.assertion.assert.element.equals.text'
describe('native fixture credential login scope', () => {
  it('admits exactly one submitted credential interaction and explicit outcome assertion', () => {
    expect(eligible([open, fill, click, assert])).toBe(true)
    expect(eligible([open, fill, fill, click, assert])).toBe(true)
    expect(eligible([open, fill, click, assert], 'selenium')).toBe(false)
    expect(eligible([open, fill, fill, click, assert], 'selenium')).toBe(true)
    for (const invalid of [
      [open, fill, click],
      [open, fill, click, click, assert],
      [open, click, fill, assert],
      [open, fill, click, open, assert],
      [open, fill, fill, fill, click, assert],
      [open, fill, 'browser.data.diagnostics.capture.page.screenshot', click, assert],
      [open, fill, click, 'browser.forms.fill.configured.credential', assert],
    ])
      expect(eligible(invalid)).toBe(false)
  })
})
