import { chromium } from 'playwright'
import { z } from 'zod'
import { utcTimestamp } from '@/lib/wire-timestamp'

export const explorePath = '/explore'
const inventoryPath = '/rest/v1/posts'
const articleId = z.string().regex(/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/)
const article = z.object({ id: articleId, title: z.string().trim().min(1).max(500) })
const visible = 'browser.assertions.visible'
const orderedTexts = 'browser.assertions.ordered.texts'
export const exploreWaitOperation = 'browser.synchronization.wait.for.element.state'
const click = 'browser.mouse.click'
const input = 'input[aria-label="Search posts by title, summary, or description"]'
const submit = 'form:has(' + input + ') button[type=submit]'
const titles = '#explore-results a[href^="/posts/"] article h3'
const heading = 'article header h1'
const body = '#article-content article'
const result = (id: string) => `#explore-results a[href="/posts/${id}"]`
const resultTitle = (id: string) => `${result(id)} article h3`

export const explorePreparationEvidenceSchema = z
  .object({
    origin: z.string().url(),
    observedAt: utcTimestamp,
    inventorySource: z.string().url(),
    inventory: z.array(article).min(1).max(40),
    example: article,
    loadingRaceVerified: z.literal(true).optional(),
  })
  .strict()
export type ExplorePreparationEvidence = z.infer<typeof explorePreparationEvidenceSchema>

type Profile = { origin: string; source: URL | null; publishableKey: string | undefined }

export function readExplorePreparationProfile(origin: string): Profile | null {
  if (process.env.APPRAISE_EXPLORE_TARGET_ORIGIN !== origin || !/^https:\/\/[a-z0-9.-]+$/.test(origin)) return null
  let source: URL | null = null
  try {
    const url = new URL(process.env.APPRAISE_EXPLORE_INVENTORY_ORIGIN ?? '')
    if (/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url.origin) && url.href === url.origin + '/')
      source = new URL(inventoryPath, url)
  } catch {
    // An absent or malformed authority is an inventory question.
  }
  const publishableKey = process.env.APPRAISE_EXPLORE_INVENTORY_PUBLISHABLE_KEY
  return { origin, source, publishableKey: publishableKey?.startsWith('sb_publishable_') ? publishableKey : undefined }
}

async function readInventory({ source, publishableKey }: Profile) {
  if (!source || !publishableKey) return null
  const url = new URL(source)
  url.search = new URLSearchParams({
    select: 'id,title',
    status: 'eq.published',
    distribution_mode: 'neq.email_only',
    order: 'published_at.desc.nullslast,created_at.desc',
    limit: '41',
  }).toString()
  try {
    const response = await fetch(url, {
      headers: { apikey: publishableKey, Prefer: 'count=exact' },
      signal: AbortSignal.timeout(10_000),
      redirect: 'error',
      cache: 'no-store',
    })
    if (!response.ok) return null
    const rows = (await response.json()) as unknown
    const list = z.array(article).max(41).parse(rows)
    const range = /^(?:\d+-\d+|\*)\/(\d+)$/.exec(response.headers.get('content-range') ?? '')
    if (!range || Number(range[1]) !== list.length || new Set(list.map(row => row.id)).size !== list.length) return null
    return list
  } catch {
    return null
  }
}

export async function collectExplorePreparationEvidence(profile: Profile, verifyLoadingRace = false) {
  const inventory = await readInventory(profile)
  if (!inventory) return { status: 'INVENTORY_UNVERIFIED' as const }
  if (!inventory.length || inventory.length > 40) return { status: 'EVIDENCE_UNAVAILABLE' as const }
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  try {
    browser = await chromium.launch({ headless: true, timeout: 10_000 })
    const context = await browser.newContext({ serviceWorkers: 'block' })
    // Search uses a same-origin Next server action. Restrict it to the public Explore path.
    await context.route('**/*', route => {
      const request = route.request()
      const url = new URL(request.url())
      const method = request.method()
      if (
        url.origin !== profile.origin ||
        (!['GET', 'HEAD'].includes(method) && !(method === 'POST' && url.pathname === explorePath)) ||
        (request.isNavigationRequest() &&
          url.pathname !== explorePath &&
          !inventory.some(row => url.pathname === `/posts/${row.id}`))
      )
        return route.abort()
      return route.continue()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8_000)
    const url = new URL(explorePath, profile.origin)
    await page.goto(url.href, { waitUntil: 'domcontentloaded' })
    const initialResults = verifyLoadingRace ? await page.locator(titles).count() : 0
    if (initialResults > 0) return { status: 'EVIDENCE_UNAVAILABLE' as const }
    await page.locator(titles).first().waitFor()
    const observed = await page.locator(titles).evaluateAll(elements =>
      elements.map(element => ({
        path: element.closest('a')?.getAttribute('href'),
        title: element.textContent,
      })),
    )
    const names = new Set(inventory.map(row => row.title))
    // Verify a one-page fixture. A partial render or additional page cannot pass as a complete inventory.
    if (
      names.size !== inventory.length ||
      observed.length !== inventory.length ||
      inventory.some(row => !observed.some(item => item.path === `/posts/${row.id}` && item.title === row.title)) ||
      (await page.locator('#explore-results').getByRole('button', { name: 'Next', exact: true }).count())
    )
      return { status: 'EVIDENCE_UNAVAILABLE' as const }

    const example = inventory[0]!
    await page.locator(input).fill(example.title)
    await page.locator(submit).click()
    await page.waitForURL(
      candidate =>
        candidate.origin === url.origin &&
        candidate.pathname === explorePath &&
        candidate.searchParams.get('q') === example.title,
    )
    await page.locator(resultTitle(example.id)).waitFor()
    if ((await page.locator(resultTitle(example.id)).textContent()) !== example.title)
      return { status: 'EVIDENCE_UNAVAILABLE' as const }
    await page.locator(result(example.id)).click()
    await page.waitForURL(new URL(`/posts/${example.id}`, profile.origin).href)
    await page.locator(body).waitFor()
    if ((await page.locator(heading).textContent()) !== example.title || !(await page.locator(body).innerText()).trim())
      return { status: 'EVIDENCE_UNAVAILABLE' as const }

    return {
      status: 'VERIFIED' as const,
      evidence: {
        origin: profile.origin,
        observedAt: new Date().toISOString(),
        inventorySource: profile.source!.href,
        // Preserve the observed order for the canonical collection assertion. Set membership came from the API.
        inventory: observed.map(item => inventory.find(row => `/posts/${row.id}` === item.path)!),
        example,
        ...(verifyLoadingRace ? { loadingRaceVerified: true as const } : {}),
      },
    }
  } catch {
    return { status: 'EVIDENCE_UNAVAILABLE' as const }
  } finally {
    await browser?.close()
  }
}

export function explorePreparationOperations(evidence: ExplorePreparationEvidence) {
  const { example, inventory } = evidence
  const expectVisible = (css: string) => ({ operation: visible, css })
  const expectTexts = (css: string, values: string[]) => ({ operation: orderedTexts, css, values })
  const waitFor = (css: string) =>
    evidence.loadingRaceVerified ? [{ operation: exploreWaitOperation, css, state: 'visible' }] : []
  const title = resultTitle(example.id)
  const filteredTitle =
    inventory.length > 1
      ? title.replace(
          '#explore-results',
          `#explore-results:not(:has(a[href^="/posts/"]:not([href="/posts/${example.id}"])))`,
        )
      : title
  const open = { operation: 'browser.navigation.goto', url: new URL(explorePath, evidence.origin).href }
  return {
    search: [
      [open],
      [...waitFor(input), expectVisible(input), expectVisible(submit)],
      [...waitFor(title), expectTexts(title, [example.title])],
      [
        { operation: 'browser.forms.fill', css: input, value: example.title },
        { operation: click, css: submit },
      ],
      [...waitFor(filteredTitle), expectTexts(title, [example.title])],
      [
        { operation: click, css: result(example.id) },
        ...waitFor(body),
        expectTexts(heading, [example.title]),
        expectVisible(body),
      ],
    ],
    inventory: [
      [open],
      [...waitFor(resultTitle(inventory[0]!.id)), expectVisible(resultTitle(inventory[0]!.id))],
      inventory.map(row => expectVisible(result(row.id))),
      [
        expectTexts(
          titles,
          inventory.map(row => row.title),
        ),
      ],
    ],
  }
}

export function explorePreparationScenario(intent: { requirementIds?: string[]; steps: unknown[] }) {
  const ids = [...(intent.requirementIds ?? [])].sort().join(',')
  if (intent.steps.length === 6 && ids === 'explore.article-search,explore.open-result,explore.search-results')
    return 'search'
  if (intent.steps.length === 4 && ids === 'explore.article-list') return 'inventory'
  return null
}
