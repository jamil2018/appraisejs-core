import { describe, expect, it } from 'vitest'

import { scenarioOperationIcon, scenarioStepIcon } from './scenario-flow-icons'

describe('scenario flow icons', () => {
  it.each([
    ['Given navigate to the sign-in page', 'navigate'],
    ['When I enter a username', 'input'],
    ['When the user navigates to checkout', 'navigate'],
    ['When fill authentication fields', 'input'],
    ['Click the login button', 'click'],
    ['Check auth state', 'auth'],
    ['Check the authentication redirect URL', 'url'],
    ['Check the page title after signing in', 'title'],
    ['Verify the network request', 'network'],
    ['Wait for the sign-in page to finish loading', 'wait'],
    ['Check the checkbox', 'toggle'],
    ['Check the error message is not visible', 'hidden'],
    ['Take a screenshot of the confirmation', 'screenshot'],
    ['Prepare account data', 'step'],
  ])('uses the planned action in %s', (action, icon) => {
    expect(scenarioStepIcon(action)).toBe(icon)
  })

  it.each([
    ['browser.navigation.goto', 'navigate'],
    ['browser.navigation.reload', 'reload'],
    ['browser.navigation.go.back', 'back'],
    ['browser.forms.fill', 'input'],
    ['browser.forms.fill.configured.credential', 'input'],
    ['browser.keyboard.press.key.on.element', 'keyboard'],
    ['browser.input.select.dropdown.option', 'select'],
    ['browser.input.check', 'toggle'],
    ['browser.mouse.click', 'click'],
    ['browser.navigation.assertion.assert.url.route.equals', 'url'],
    ['browser.browser.assertion.assert.page.title', 'title'],
    ['browser.browser.assertion.assert.session.storage.value', 'storage'],
    ['browser.assertions.no-failed-network-requests', 'network'],
    ['browser.synchronization.wait.for.element.text', 'wait'],
    ['browser.data.diagnostics.capture.page.screenshot', 'screenshot'],
    ['browser.forms.upload.file', 'upload'],
    ['browser.downloads.click.and.wait.for.download', 'download'],
    ['custom.operation', 'operation'],
  ])('uses the canonical operation in %s', (operation, icon) => {
    expect(scenarioOperationIcon(operation)).toBe(icon)
  })
})
