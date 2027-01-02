import { setTimeout as delay } from 'node:timers/promises'
import { sensitivePage } from './analysis-browser-grant'
import { guardObserverPage, requiredForVisibility, startJourneyObserver } from './journey-observer-runtime'
import type { ObserverScope } from './journey-observer-contract'
export { visibleExamples } from '../../../packages/cucumber-runtime/src/public-examples'
import { visibleSearchSample } from '../../../packages/cucumber-runtime/src/public-examples'

export async function readPublicExamples(
  scope: ObserverScope,
  route: string,
  body: boolean,
  articlesOnly: boolean,
  needsAbsent = false,
) {
  if (scope.allowSearch || scope.routes.length !== 1 || scope.routes[0] !== route || sensitivePage(scope.origin, route))
    return
  const browser = await startJourneyObserver(scope)
  try {
    const { page } = browser
    let failed = false
    const guard = await guardObserverPage(page, { ...scope, publicExamples: true }, reason => {
      if (requiredForVisibility(reason)) failed = true
    })
    await page.goto(guard.allow(route), { waitUntil: 'load', timeout: 20000 })
    await guard.settle()
    const cdp = await page.context().newCDPSession(page)

    let last: string | undefined
    const until = Date.now() + 5200
    while (Date.now() < until && !failed && !guard.blocked) {
      if (guard.ready && page.url() === scope.origin + route) {
        const sample = await visibleSearchSample(cdp, body, articlesOnly, needsAbsent)
        const { examples } = sample
        const key = JSON.stringify(sample)
        if (
          examples.length &&
          (!body || examples[0].word) &&
          last === key &&
          !failed &&
          guard.ready &&
          page.url() === scope.origin + route
        )
          return sample
        last = key
      } else last = undefined
      await delay(250)
    }
  } catch {
    // Report an unavailable read without retaining page text or diagnostics.
    return
  } finally {
    await browser.close()
  }
}
