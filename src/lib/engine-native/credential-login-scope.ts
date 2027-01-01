import { isPassiveNativeJourneyOperation } from './journey-passive-operations'

/** A bounded, opt-in owned fixture capability, not general authentication. */
export const nativeCredentialLoginScope = 'http-loopback-credential-login-v1'
export const nativeCredentialLoginPath = '/login'
export const nativeCredentialLoginMarker = '// appraise-native-managed-credential-login-no-redirect: v1'
export const nativeCredentialActionId = 'browser.forms.fill.configured.credential'
export const nativeCredentialLoginClickId = 'browser.mouse.click'

export function isNativeCredentialLoginActionSequence(operations: readonly string[]) {
  const click = operations.indexOf(nativeCredentialLoginClickId)
  const fills = operations.filter(id => id === nativeCredentialActionId).length
  return (
    operations[0] === 'browser.navigation.goto' &&
    operations.filter(id => id === 'browser.navigation.goto').length === 1 &&
    operations.filter(id => id === nativeCredentialLoginClickId).length === 1 &&
    fills >= 1 &&
    fills <= 2 &&
    operations.slice(0, click).filter(id => id === nativeCredentialActionId).length === fills &&
    operations
      .slice(click + 1)
      .some(id =>
        [
          'browser.assertions.visible',
          'browser.text.assertion.assert.element.equals.text',
          'browser.navigation.assertion.assert.url.route.equals',
        ].includes(id),
      ) &&
    operations.every(
      id =>
        id === nativeCredentialLoginClickId || id === nativeCredentialActionId || isPassiveNativeJourneyOperation(id),
    )
  )
}
