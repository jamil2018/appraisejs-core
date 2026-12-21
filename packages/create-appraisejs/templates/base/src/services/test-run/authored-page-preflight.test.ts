import { expect, it } from 'vitest'
import { checkAuthoredPageSetup } from './authored-page-preflight'

const step = (id: string) => ({ id, version: '1' })
const open = step('browser.navigation.navigate.to.environment.base.url')
const text = step('browser.assertions.text')
const click = step('browser.mouse.click')
it('rejects a required locator on a fresh page even if navigation follows', () => {
  for (const operation of [text, click]) {
    expect(() => checkAuthoredPageSetup([operation, open])).toThrow(/Open the environment/)
    expect(() => checkAuthoredPageSetup([open, operation])).not.toThrow()
  }
})
it('handles each case independently and leaves custom setup to its runtime', () => {
  checkAuthoredPageSetup([step('browser.navigation.goto'), text])
  expect(() => checkAuthoredPageSetup([step('browser.navigation.reload'), text])).toThrow(/Open the environment/)
  checkAuthoredPageSetup([step('custom.setup'), text])
  checkAuthoredPageSetup([step('browser.browser.state.navigate.to.stored.url'), text])
})
