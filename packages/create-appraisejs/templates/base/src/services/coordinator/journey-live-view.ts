import { setTimeout as delay } from 'node:timers/promises'
import type { Page } from 'playwright'
import { sensitivePage } from './analysis-browser-grant'

export type LiveViewScope = { journeyId: string; targetProjectId: string; signedIn?: boolean }
/** Fractions of the picture, so the app can draw the mark without touching the observed page. */
type Mark = { x: number; y: number; width: number; height: number }
type View = {
  image: string
  sequence: number
  path: string
  personal: boolean
  live: boolean
  marks: Mark[]
}
/** Without a picture, the app already has it or the page may show personal details. */
export type JourneyLiveView = Omit<View, 'image'> & { image?: string }
type Watched = { mark: (locators: string[]) => Promise<void> }

const lingerMs = 10_000
const maximumMarks = 48
const markLimitMs = 300
const picture = { format: 'jpeg', quality: 60, maxWidth: 960, maxHeight: 600 } as const

// Next can load separate copies of this module for a page, a route or a hot reload.
const host = globalThis as typeof globalThis & {
  appraiseLiveViews?: { views: Map<string, View>; sequence: number }
}
const store = (host.appraiseLiveViews ??= { views: new Map(), sequence: 0 })
const watched = new WeakMap<Page, Watched>()

const key = (scope: LiveViewScope) => JSON.stringify([scope.targetProjectId, scope.journeyId])

/**
 * The latest picture, for the person on this computer only. It lives in memory while a page is explored.
 * Never write it to a Journey, a log or a provider request.
 */
export function readJourneyLiveView(
  scope: LiveViewScope,
  after: number,
  showPersonal: boolean,
): JourneyLiveView | null {
  const view = store.views.get(key(scope))
  if (!view) return null
  const { image, ...state } = view
  const hidden = view.personal && !showPersonal
  return { ...state, ...(!hidden && view.sequence !== after && { image }) }
}

const measure = `function (selectors) {
  return selectors.flatMap(selector => {
    const box = document.querySelector(selector)?.getBoundingClientRect()
    if (!box?.width || !box.height) return []
    const x = Math.max(0, box.left), y = Math.max(0, box.top)
    const width = Math.min(innerWidth, box.right) - x, height = Math.min(innerHeight, box.bottom) - y
    if (width <= 0 || height <= 0) return []
    return [{ x: x / innerWidth, y: y / innerHeight, width: width / innerWidth, height: height / innerHeight }]
  })
}`

/** Follows one observer page. The browser sends a picture only when the page repaints. */
export async function showJourneyBrowser(page: Page, scope: LiveViewScope) {
  const id = key(scope)
  const cdp = await page.context().newCDPSession(page)
  let view: View | undefined
  let ended = false
  let marks: Mark[] = []
  // A later picture can still show the earlier page, so one personal page hides the rest of this browser.
  let personal = Boolean(scope.signedIn)

  function publish(image = view?.image) {
    if (ended || !image) return
    const url = new URL(page.url())
    if (!['http:', 'https:'].includes(url.protocol)) return
    personal ||= sensitivePage(url.origin, url.pathname)
    view = { image, sequence: ++store.sequence, path: url.pathname, personal, live: true, marks }
    store.views.set(id, view)
  }

  cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
    // A late reply makes the browser drop the page's final state.
    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined)
    publish(data)
  })
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame()) marks = []
  })
  watched.set(page, {
    async mark(locators) {
      const { frameTree } = await cdp.send('Page.getFrameTree')
      const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
        frameId: frameTree.frame.id,
        worldName: '__appraiseLiveView',
      })
      const { result } = await cdp.send('Runtime.callFunctionOn', {
        executionContextId,
        functionDeclaration: measure,
        returnByValue: true,
        silent: true,
        arguments: [{ value: locators.slice(0, maximumMarks) }],
      })
      marks = Array.isArray(result.value) ? result.value : []
      publish()
    },
  })
  await cdp.send('Page.startScreencast', picture)

  // The last picture stays briefly, so moving to the next page doesn't flicker.
  return function end() {
    if (ended) return
    ended = true
    if (!view) return
    const last = { ...view, live: false, sequence: ++store.sequence }
    if (store.views.get(id) !== view) return
    store.views.set(id, last)
    setTimeout(() => {
      if (store.views.get(id) === last) store.views.delete(id)
    }, lingerMs).unref()
  }
}

/** Outlines what the agent is looking at. The picture is a courtesy: its failure never affects the inspection. */
export async function markJourneyElements(page: Page, locators: Array<string | null | undefined>) {
  const marking = watched.get(page)?.mark(locators.filter(locator => locator != null))
  if (marking) await Promise.race([marking.catch(() => undefined), delay(markLimitMs, undefined, { ref: false })])
}
