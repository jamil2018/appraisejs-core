import { chromium, type Browser } from 'playwright'

import { openPageError } from '@/services/first-test/first-test-page'
import { ServiceError } from '@/services/shared/errors'
import { ActionPageBridge } from './action-page-bridge'
import { runActionExample, type ActionRunResult } from './action-runner'

const EXAMPLE_TIMEOUT_MS = 45_000
const TOTAL_TIMEOUT_MS = 180_000
const CALL_TIMEOUT_MS = 10_000
const NAVIGATION_TIMEOUT_MS = 20_000

export type ActionTryPage = { environmentName: string; baseUrl: string; url: string; selectors: Record<string, string> }
export type ActionTryResult = ActionRunResult & {
  name: string
  durationMs: number
  /** Where the page ended up, and a picture of it as a data address. */
  url?: string
  screenshot?: string
}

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

function browserArguments(url: URL) {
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

async function tryOne(
  browser: Browser,
  page: ActionTryPage,
  runnable: Runnable,
  example: Example,
  signal: AbortSignal,
) {
  const started = Date.now()
  // Like a test run, every example starts as a new, signed-out visitor.
  const context = await browser.newContext({ baseURL: page.baseUrl })
  try {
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
    const picture = await tab.screenshot({ type: 'jpeg', quality: 70, timeout: 5_000 }).catch(() => undefined)
    return {
      ...result,
      name: example.name,
      durationMs: Date.now() - started,
      url: tab.url(),
      ...(picture ? { screenshot: `data:image/jpeg;base64,${picture.toString('base64')}` } : {}),
    }
  } finally {
    await context.close().catch(() => undefined)
  }
}

/** Runs each example on the real page, one after another, in a browser that closes afterwards. */
export async function tryOnPage(
  page: ActionTryPage,
  runnable: Runnable,
  examples: Example[],
  signal?: AbortSignal,
): Promise<ActionTryResult[]> {
  const limit = AbortSignal.any([AbortSignal.timeout(TOTAL_TIMEOUT_MS), ...(signal ? [signal] : [])])
  const browser = await launch(new URL(page.url))
  const close = () => void browser.close().catch(() => undefined)
  limit.addEventListener('abort', close, { once: true })
  try {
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
      else results.push(await tryOne(browser, page, runnable, example, limit))
    }
    return results
  } finally {
    limit.removeEventListener('abort', close)
    await browser.close()
  }
}
