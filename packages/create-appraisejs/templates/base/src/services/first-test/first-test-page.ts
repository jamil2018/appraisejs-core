import { chromium, type Browser, type Page } from 'playwright'

import { normalizedLoopbackOrigin } from '@/services/environment/environment-origin-reservation'
import { ServiceError } from '@/services/shared/errors'

/** Something a signed-out visitor sees on the page that a test can check without AI. */
export type PageCheck = { kind: 'heading'; selector: string; text: string } | { kind: 'title'; text: string }
export type HeadingReading = { raw: string; shown: string; parts: string[] }
type PageReading = { origin: string; path: string; checks: PageCheck[] }

const headingTags = ['h1', 'h2', 'h3'] as const
const loadTimeoutMs = 20_000
const settleTimeoutMs = 15_000
const headingWaitMs = 6_000
const quietMs = 750

const invalid = (message: string) => new ServiceError(message, 'VALIDATION', 400)

/** Accept what people paste: a full URL, a bare host, or a local address without its scheme. */
export function parseFirstTestAddress(value: string): URL {
  const typed = value.trim()
  const local = normalizedLoopbackOrigin(`http://${typed}`) !== null
  const url = URL.parse(/^[a-z][a-z\d+.-]*:\/\//i.test(typed) ? typed : `${local ? 'http' : 'https'}://${typed}`)
  if (!typed || !url || !['http:', 'https:'].includes(url.protocol))
    throw invalid('Enter a web address, for example https://example.com.')
  if (url.username || url.password) throw invalid('Remove the username and password from the address.')
  // The saved test opens the address again, so it must not keep one-time tokens or tracking values.
  url.search = ''
  url.hash = ''
  return url
}

const bareHost = (url: URL) => url.hostname.replace(/^www\./, '')

/** A site may move visitors to its own www or app host, but not to somebody else's sign-in page. */
export function isSameSite(requested: URL, landed: URL) {
  // Every local app shares one host name, so there the port tells apps apart.
  const local = normalizedLoopbackOrigin(requested.href)
  if (local) return normalizedLoopbackOrigin(landed.href) === local
  const [from, to] = [bareHost(requested), bareHost(landed)]
  return from === to || from.endsWith(`.${to}`) || to.endsWith(`.${from}`)
}

/** Pick words that are both readable and an exact part of the element's text, which is what the test compares. */
export function headingText({ raw, shown, parts }: HeadingReading) {
  const words = shown.replace(/\s+/g, ' ').trim()
  // Keep the element's own spaces: a non-breaking one looks like a plain space but doesn't compare as equal.
  const start = raw.replace(/\s/g, ' ').indexOf(words)
  const whole = start < 0 ? '' : raw.slice(start, start + words.length)
  const candidates = [whole, ...parts.map(part => part.trim()).sort((a, b) => b.length - a.length)]
  return candidates.find(text => text.length > 1 && text.length <= 200 && !/[\r\n]/.test(text) && raw.includes(text))
}

async function readHeadings(page: Page): Promise<PageCheck[]> {
  const checks: PageCheck[] = []
  for (const tag of headingTags) {
    const readings = await page.locator(`${tag}:visible`).evaluateAll(elements =>
      elements.slice(0, 5).map(element => {
        const parts: string[] = []
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) parts.push(walker.currentNode.textContent ?? '')
        return { raw: element.textContent ?? '', shown: (element as HTMLElement).innerText ?? '', parts }
      }),
    )
    const unique = readings.length === 1 && (await page.locator(tag).count()) === 1
    readings.forEach((reading, index) => {
      const text = headingText(reading)
      if (text) checks.push({ kind: 'heading', selector: unique ? tag : `${tag}:visible >> nth=${index}`, text })
    })
  }
  return checks
}

/** Wait until the same headings have been on screen for a moment, so a loading message is not mistaken for one. */
async function settledHeadings(page: Page) {
  const started = Date.now()
  let previous = ''
  let since = started
  for (;;) {
    // A client-side redirect can replace the page while it is being read.
    const checks = await readHeadings(page).catch((): PageCheck[] => [])
    const current = JSON.stringify([page.url(), checks])
    const now = Date.now()
    if (current !== previous) {
      previous = current
      since = now
    }
    const waited = now - started
    if (checks.length ? now - since >= quietMs : waited >= headingWaitMs) return checks
    if (waited >= settleTimeoutMs) return checks
    await page.waitForTimeout(150)
  }
}

export function openPageError(url: URL, error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  if (/ERR_NAME_NOT_RESOLVED/.test(message)) return invalid(`Couldn’t find ${url.host}. Check the address.`)
  if (/ERR_CONNECTION_REFUSED/.test(message))
    return invalid(`Nothing answered at ${url.host}. Check that the app is running.`)
  if (/ERR_CERT_|ERR_SSL_/.test(message)) return invalid(`${url.host} doesn’t have a valid security certificate.`)
  if (/Timeout/i.test(message)) return invalid(`${url.host} took too long to answer. Try again.`)
  return invalid(`Couldn’t open ${url.host}. Check the address and try again.`)
}

async function readOnce(browser: Browser, url: URL): Promise<PageReading> {
  // Managed test runs start from the same fresh, signed-out default context.
  const context = await browser.newContext({ acceptDownloads: false })
  try {
    const page = await context.newPage()
    const response = await page
      .goto(url.href, { waitUntil: 'domcontentloaded', timeout: loadTimeoutMs })
      .catch(error => {
        throw openPageError(url, error)
      })
    if (response && response.status() >= 400)
      throw invalid(`${url.host} answered with error ${response.status()}. Paste the address of a page that opens.`)
    const firstTitle = await page.title().catch(() => '')
    const checks = await settledHeadings(page)
    const landed = new URL(page.url())
    if (!isSameSite(url, landed))
      throw invalid(`That address sends visitors to ${landed.host}. Paste the address of the page you want to test.`)
    // The title step compares at once, so only use a title that was there from the start.
    const title = await page.title()
    if (title && title === firstTitle) checks.push({ kind: 'title', text: title })
    return { origin: landed.origin, path: landed.pathname, checks }
  } finally {
    await context.close()
  }
}

/** Open the page twice as separate visitors and keep a check that holds for both. */
export async function readFirstTestPage(url: URL) {
  const browser = await chromium.launch({ headless: true, timeout: 15_000 }).catch(error => {
    if (/Executable doesn't exist/.test(String(error)))
      throw new ServiceError(
        'The test browser isn’t installed. Run npm run install-playwright, then try again.',
        'CONFLICT',
      )
    throw error
  })
  try {
    const [first, second] = await Promise.all([readOnce(browser, url), readOnce(browser, url)])
    if (first.origin !== second.origin || first.path !== second.path)
      throw invalid('That address opens a different page on each visit. Paste the address of one page.')
    const repeated = new Set(second.checks.map(check => JSON.stringify(check)))
    const check = first.checks.find(item => repeated.has(JSON.stringify(item)))
    if (!check) throw invalid('Couldn’t find a heading or title that stays the same between visits. Try another page.')
    return { origin: first.origin, path: first.path, check }
  } finally {
    await browser.close()
  }
}
export type FirstTestPage = Awaited<ReturnType<typeof readFirstTestPage>>
