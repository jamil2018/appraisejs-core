import type { Locator } from 'playwright'

export async function collectionHasVisible(locator: Locator): Promise<boolean> {
  const count = await locator.count()
  for (let index = 0; index < count; index++) {
    if (await locator.nth(index).isVisible()) return true
  }
  return false
}

export async function collectionMatchesState(locator: Locator, state: 'attached' | 'detached' | 'visible' | 'hidden') {
  if (state === 'attached') return (await locator.count()) > 0
  if (state === 'detached') return (await locator.count()) === 0
  const visible = await collectionHasVisible(locator)
  return state === 'visible' ? visible : !visible
}

export async function waitForCollectionState(
  locator: Locator,
  state: 'attached' | 'detached' | 'visible' | 'hidden',
  timeoutMs = 10_000,
) {
  const deadline = Date.now() + timeoutMs
  do {
    if (await collectionMatchesState(locator, state)) return
    await new Promise(resolve => setTimeout(resolve, 100))
  } while (Date.now() < deadline)
  throw new Error(`Collection did not become ${state} within ${timeoutMs} ms`)
}
