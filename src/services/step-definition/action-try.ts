import { chromium, type Browser, type BrowserContext } from 'playwright'

import { openPageError } from '@/services/first-test/first-test-page'
import { ServiceError } from '@/services/shared/errors'
import { ActionPageBridge } from './action-page-bridge'
import { outlinePage, type ActionPageOutline } from './action-page-outline'
import { runActionExample, type ActionRunResult } from './action-runner'

const EXAMPLE_TIMEOUT_MS = 45_000
const TOTAL_TIMEOUT_MS = 180_000
const CALL_TIMEOUT_MS = 10_000
const NAVIGATION_TIMEOUT_MS = 20_000
/** A click can send its request just after the action has finished. */
const LATE_REQUEST_MS = 500

export type ActionTryPage = { environmentName: string; baseUrl: string; url: string; selectors: Record<string, string> }
export type ActionTryResult = ActionRunResult & {
  name: string
  durationMs: number
  /** Where the page ended up, and a picture of it as a data address. */
  url?: string
  screenshot?: string
  /** Requests that could change the site and were held back, such as "POST /cart". */
  held?: string[]
  /** What the page held after a failed try. */
  outline?: ActionPageOutline
}
/** How the agent tries an action: it needs the page to learn from, and the person's yes before anything changes. */
export type ActionTryOptions = { holdChanges?: boolean; outline?: boolean }

/** The page to open must belong to the environment, so a try can't wander off to an address nobody chose. */
export function actionTryAddress(baseUrl: string, pagePath: string) {
  const base = new URL(baseUrl)
  const url = URL.parse(pagePath.trim() || base.href, base)
  if (!url || url.origin !== base.origin)
    throw new ServiceError(`Enter a page on ${base.host}, such as /products.`, 'VALIDATION', 400)
  return url.href
}

/** AppraiseJS's own addresses. An action must not be able to open the app and approve itself. */
function ownPorts() {
  return [process.env.PORT ?? '3000', process.env.APPRAISE_MCP_PORT ?? '3010'].filter(port => /^\d+$/.test(port))
}

const loopback = (host: string) =>
  /^(localhost|.*\.localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1?\]|\[::ffff:7f.*\])$/i.test(host)

export function browserArguments(url: URL) {
  // The rule covers every name and address on those ports, so another spelling of this computer doesn't get past it.
  const rules = ownPorts().map(port => `MAP *:${port} ~NOTFOUND`)
  if (loopback(url.hostname) && ownPorts().includes(url.port))
    throw new ServiceError(
      'An action can’t be tried on AppraiseJS itself. Choose another environment.',
      'VALIDATION',
      400,
    )
  if (!loopback(url.hostname) && ownPorts().includes(url.port)) rules.push(`EXCLUDE ${url.hostname}`)
  return [`--host-resolver-rules=${rules.join(' , ')}`]
}

async function launch(url: URL) {
  return chromium.launch({ headless: true, timeout: 15_000, args: browserArguments(url) }).catch(error => {
    if (/Executable doesn't exist/.test(String(error)))
      throw new ServiceError(
        'The test browser isn’t installed. Run npm run install-playwright, then try again.',
        'CONFLICT',
      )
    throw error
  })
}

type Example = { name: string; inputs: Record<string, unknown> }
type Runnable = { compiledSource: string; handlerSource: string; runtime: string }

/** Holds back what could change the site once the action starts. Opening the page is an ordinary visit. */
async function changeGate(context: BrowserContext, siteOrigin: string) {
  const held = new Set<string>()
  let closed = false
  await context.route('**/*', async route => {
    const request = route.request()
    if (!closed || ['GET', 'HEAD', 'OPTIONS'].includes(request.method())) return route.fallback()
    // Pages send visitor statistics as pings. They aren't worth a question.
    if (request.resourceType() !== 'ping') {
      const { host, origin, pathname } = new URL(request.url())
      held.add(`${request.method()} ${origin === siteOrigin ? '' : host}${pathname}`)
    }
    await route.abort('blockedbyclient').catch(() => undefined)
  })
  return { close: () => (closed = true), held }
}

async function openTab(context: BrowserContext, page: ActionTryPage, signal: AbortSignal) {
  context.setDefaultTimeout(CALL_TIMEOUT_MS)
  context.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS)
  const tab = await context.newPage()
  const response = await tab.goto(page.url).catch(error => {
    if (signal.aborted) throw new ServiceError('Trying the action was cancelled.', 'CONFLICT')
    throw openPageError(new URL(page.url), error)
  })
  if (response && response.status() >= 400)
    throw new ServiceError(
      `${page.url} answered with error ${response.status()}. Choose a page that opens.`,
      'VALIDATION',
      400,
    )
  return tab
}

async function tryOne(
  browser: Browser,
  page: ActionTryPage,
  runnable: Runnable,
  example: Example,
  signal: AbortSignal,
  options: ActionTryOptions,
) {
  const started = Date.now()
  // Like a test run, every example starts as a new, signed-out visitor.
  const context = await browser.newContext({
    baseURL: page.baseUrl,
    // A service worker sends requests that a held try wouldn't see.
    ...(options.holdChanges ? { serviceWorkers: 'block' as const } : {}),
  })
  try {
    const gate = options.holdChanges ? await changeGate(context, new URL(page.baseUrl).origin) : null
    const tab = await openTab(context, page, signal)
    gate?.close()
    const result = await runActionExample({
      ...runnable,
      inputs: example.inputs,
      timeoutMs: EXAMPLE_TIMEOUT_MS,
      signal,
      page: {
        open: notify => new ActionPageBridge(tab, page.baseUrl, notify),
        url: tab.url(),
        baseUrl: page.baseUrl,
        selectors: page.selectors,
      },
    })
    if (gate) await tab.waitForTimeout(LATE_REQUEST_MS).catch(() => undefined)
    const held = gate?.held.size ? [...gate.held] : undefined
    const picture = await tab.screenshot({ type: 'jpeg', quality: 70, timeout: 5_000 }).catch(() => undefined)
    return {
      ...result,
      // Whatever the code reported, it didn't get to do what it does.
      ...(held ? { ok: false, error: `It wasn’t allowed to change the site yet: ${held.join(', ')}.`, held } : {}),
      name: example.name,
      durationMs: Date.now() - started,
      url: tab.url(),
      ...(picture ? { screenshot: `data:image/jpeg;base64,${picture.toString('base64')}` } : {}),
      ...(options.outline && !result.ok ? { outline: await outlinePage(tab) } : {}),
    }
  } finally {
    await context.close().catch(() => undefined)
  }
}

async function withBrowser<Result>(
  url: string,
  signal: AbortSignal | undefined,
  task: (browser: Browser, limit: AbortSignal) => Promise<Result>,
) {
  const limit = AbortSignal.any([AbortSignal.timeout(TOTAL_TIMEOUT_MS), ...(signal ? [signal] : [])])
  const browser = await launch(new URL(url))
  const close = () => void browser.close().catch(() => undefined)
  limit.addEventListener('abort', close, { once: true })
  try {
    return await task(browser, limit)
  } finally {
    limit.removeEventListener('abort', close)
    await browser.close()
  }
}

/** Opens a page as a signed-out visitor and says what is on it. */
export function readActionPage(page: ActionTryPage, signal?: AbortSignal) {
  return withBrowser(page.url, signal, async (browser, limit) => {
    const context = await browser.newContext({ baseURL: page.baseUrl, acceptDownloads: false })
    return outlinePage(await openTab(context, page, limit))
  })
}

/** Runs each example on the real page, one after another, in a browser that closes afterwards. */
export function tryOnPage(
  page: ActionTryPage,
  runnable: Runnable,
  examples: Example[],
  signal?: AbortSignal,
  options: ActionTryOptions = {},
): Promise<ActionTryResult[]> {
  return withBrowser(page.url, signal, async (browser, limit) => {
    const results: ActionTryResult[] = []
    for (const example of examples) {
      if (limit.aborted)
        results.push({
          name: example.name,
          ok: false,
          error: 'Trying the action was stopped.',
          logs: [],
          durationMs: 0,
        })
      else results.push(await tryOne(browser, page, runnable, example, limit, options))
      if (results.at(-1)?.held) break
    }
    return results
  })
}
