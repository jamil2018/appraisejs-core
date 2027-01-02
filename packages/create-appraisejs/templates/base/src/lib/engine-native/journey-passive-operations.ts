/** Shared, narrow passive inspection operation set for owned native Journey
 * qualification. Other Journey actions require separately proven semantics. */
export const passiveNativeJourneyOperationIds = [
  'browser.navigation.goto',
  'browser.navigation.assertion.assert.url.route.equals',
  'browser.synchronization.wait.for.element.state',
  'browser.assertions.visible',
  'browser.text.assertion.assert.element.equals.text',
  'browser.element.state.assertion.assert.element.enabled',
] as const
export const isPassiveNativeJourneyOperation = (id: string) =>
  (passiveNativeJourneyOperationIds as readonly string[]).includes(id)

/** First per-request qualification is one reviewed activation, never a
 * dynamically assembled mutation or mixed custom/credential workflow. */
export function isSingleClickPermissionJourney(operations: readonly string[]) {
  return (
    operations[0] === 'browser.navigation.goto' &&
    operations.filter(id => id === 'browser.navigation.goto').length === 1 &&
    operations.filter(id => id === 'browser.mouse.click').length === 1 &&
    operations.every(id => isPassiveNativeJourneyOperation(id) || id === 'browser.mouse.click')
  )
}
