import { chromium, type Page } from 'playwright'
import { guardVerifiedPage } from '../../../packages/cucumber-runtime/src/verified-navigation'
export { requiredForVisibility } from '../../../packages/cucumber-runtime/src/verified-navigation'
import type { ObserverScope } from './journey-observer-contract'
import { showJourneyBrowser, type LiveViewScope } from './journey-live-view'

/** Dedicated ephemeral browser. Never adopt a provider's browser or a user's signed-in session. */
export async function startJourneyObserver(view?: LiveViewScope) {
  const browser = await chromium.launch({ headless: true, timeout: 15000 })
  let endView: (() => void) | undefined
  const close = async () => {
    endView?.()
    await browser.close()
    if (browser.isConnected()) throw new Error('OBSERVER_CLOSE_UNCERTAIN')
  }
  try {
    const context = await browser.newContext({
      serviceWorkers: 'block',
      acceptDownloads: false,
      permissions: [],
      locale: 'en-US',
    })
    const page = await context.newPage()
    issued.add(page)
    if (view) endView = await showJourneyBrowser(page, view).catch(() => undefined)
    return { page, close }
  } catch {
    await close()
    throw new Error('OBSERVER_START_FAILED')
  }
}

const issued = new WeakSet<Page>()

export function guardObserverPage(
  page: Page,
  scope: ObserverScope & { publicExamples?: boolean },
  onPartialRender?: (reason: string) => void,
  readDocument?: Parameters<typeof guardVerifiedPage>[3],
) {
  if (!issued.delete(page)) throw new Error('OBSERVER_REQUIRES_FRESH_CONTEXT')
  return guardVerifiedPage(page, scope, onPartialRender, readDocument)
}
