import { isPassiveNativeJourneyOperation } from './journey-passive-operations'

/** A bounded, opt-in owned fixture capability, not general authentication. */
export const nativeCredentialLoginScope = 'http-loopback-credential-login-v1'
export const seleniumNativeCredentialLoginScope = 'http-loopback-credential-auth-v1'
export const nativeCredentialLoginScopeForEngine = (engine: 'playwright' | 'selenium') =>
  engine === 'playwright' ? nativeCredentialLoginScope : seleniumNativeCredentialLoginScope
export const isNativeCredentialLoginScope = (scope: string | null | undefined) =>
  scope === nativeCredentialLoginScope || scope === seleniumNativeCredentialLoginScope
export const nativeCredentialLoginPath = '/login'
export const nativeCredentialLoginMarker = '// appraise-native-managed-credential-login-no-redirect: v1'
export const nativeCredentialActionId = 'browser.forms.fill.configured.credential'
export const nativeCredentialLoginClickId = 'browser.mouse.click'

export function isNativeCredentialLoginActionSequence(
  operations: readonly string[],
  engine?: 'playwright' | 'selenium',
) {
  const click = operations.indexOf(nativeCredentialLoginClickId)
  const fills = operations.filter(id => id === nativeCredentialActionId).length
  return (
    operations[0] === 'browser.navigation.goto' &&
    operations.filter(id => id === 'browser.navigation.goto').length === 1 &&
    operations.filter(id => id === nativeCredentialLoginClickId).length === 1 &&
    fills >= (engine === 'selenium' ? 2 : 1) &&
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

/** A separately reviewed Selenium source binds the actual auth path and permission mode
 * into the single native test, rather than relying on a runtime switch or a marker alone. */
export function hasNativeCredentialLoginSource(artifact: {
  engine: 'playwright' | 'selenium'
  files: readonly { path: string; source: string }[]
}) {
  if (artifact.engine === 'playwright')
    return artifact.files.some(f => f.path === 'managed-policy.cjs' && f.source.includes(nativeCredentialLoginMarker))
  const tests = artifact.files.filter(f => f.path.startsWith('tests/') && f.path.endsWith('.test.cjs'))
  return (
    tests.length === 1 &&
    tests[0].source.includes('credentialPreflight(true)') &&
    tests[0].source.includes('credentialSubmissionPath:' + JSON.stringify(nativeCredentialLoginPath)) &&
    artifact.files.some(f => f.path === 'managed-policy.cjs' && f.source.includes(seleniumNativeCredentialLoginScope))
  )
}
