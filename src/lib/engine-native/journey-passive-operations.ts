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
