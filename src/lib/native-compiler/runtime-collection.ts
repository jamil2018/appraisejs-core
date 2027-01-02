import { publicCollectionPath } from '@/lib/quality-journey/repository-test-data'
export { publicCollectionPath }
import type { NativePlan } from './compiler'
import { journeyOperation as op } from './journey-steps'

type Step = NativePlan['steps'][number]
type Listing = { route: string; reference: string; root: string; prefix: string; heading: string }
type Binding = Listing & { kind: 'inventory' | 'search' }
const exact = (values: unknown, expected: unknown) => JSON.stringify(values) === JSON.stringify(expected)
const card = /^css=(#[A-Za-z][\w-]*) a\[href="(\/(?:[\w-]+\/)+)([\w-]+)"\] article (h[1-6])$/

// Only generalize a whole, recognizable collection assertion. Individual
// literal checks and interactions unrelated to this listing remain literal.
export function collectionBinding(steps: Step[], path: string): Binding | undefined {
  const reference = publicCollectionPath.parse(path)
  const route = steps[0]?.inputs.url
  if (
    typeof route !== 'string' ||
    !publicCollectionPath.safeParse(route).success ||
    route === reference ||
    steps[0].operationId !== op.goto ||
    steps.some(s => s.locatorMode !== 'journey' || s.version !== '1')
  )
    return
  const search = steps.some(s => s.operationId === op.fill)
  const sample = steps[search ? 4 : 1]
  if (sample?.operationId !== op.wait || sample.inputs.state !== 'visible') return
  const match = card.exec(String(sample.inputs.elementName))
  if (!match) return
  const [, root, prefix, id, heading] = match
  const listing = { route, reference, root, prefix, heading }
  const link = (key: string) => root + ' a[href="' + prefix + key + '"]'
  const first = link(id) + ' article ' + heading
  const target = (index: number) => steps[index]?.inputs.target
  if (!search) {
    const last = steps.at(-1)!
    const rows = steps.slice(3, -1)
    const titles = last.inputs.expectedTexts
    if (
      steps[2]?.operationId !== op.visible ||
      target(2) !== 'css=' + first ||
      last.operationId !== op.orderedTexts ||
      last.inputs.target !== 'css=' + root + ' a[href^="' + prefix + '"] article ' + heading ||
      !Array.isArray(titles) ||
      titles.length !== rows.length ||
      rows.length < 2
    )
      return
    const links = new Set(rows.map(s => s.inputs.target))
    if (
      links.size !== rows.length ||
      rows[0].inputs.target !== 'css=' + link(id) ||
      !rows.every(row => {
        const value = String(row.inputs.target)
        return (
          row.operationId === op.visible &&
          value.startsWith('css=' + root + ' a[href="' + prefix) &&
          /^[\w-]+"\]$/.test(value.slice(('css=' + root + ' a[href="' + prefix).length))
        )
      })
    )
      return
    return { ...listing, kind: 'inventory' }
  }
  const expected = [
    op.goto,
    op.wait,
    op.visible,
    op.visible,
    op.wait,
    op.orderedTexts,
    op.fill,
    op.click,
    op.wait,
    op.orderedTexts,
    op.click,
    op.wait,
    op.orderedTexts,
    op.visible,
  ]
  if (
    !exact(
      steps.map(s => s.operationId),
      expected,
    )
  )
    return
  const value = steps[6].inputs.value
  const only =
    root + ':not(:has(a[href^="' + prefix + '"]:not([href="' + prefix + id + '"])))' + first.slice(root.length)
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    ![1, 4, 8, 11].every(i => steps[i].inputs.state === 'visible') ||
    steps[1].inputs.elementName !== target(2) ||
    target(2) !== target(6) ||
    target(3) !== target(7) ||
    !/^css=input\[aria-label="[^"]*search[^"]*"\]$/i.test(String(target(2))) ||
    target(3) !== 'css=form:has(' + String(target(2)).slice(4) + ') button[type=submit]' ||
    steps[8].inputs.elementName !== 'css=' + only ||
    target(5) !== 'css=' + first ||
    target(9) !== target(5) ||
    target(10) !== 'css=' + link(id) ||
    ![5, 9, 12].every(i => exact(steps[i].inputs.expectedTexts, [value])) ||
    target(12) !== 'css=article header h1' ||
    steps[11].inputs.elementName !== target(13)
  )
    return
  return { ...listing, kind: 'search' }
}

export const inventoryDescriptions = [
  'Given the public reference listing is available on this deployment',
  'When I collect the public links and titles across its pages',
  'And I collect the visible results across all unfiltered listing pages',
  'Then the ordered identities and titles match without missing, extra or duplicate results',
]

export function collectionRuntime(binding: Binding) {
  return String.raw`
  const listing = ${JSON.stringify(binding)}
  let inventory, results, example, initialCount
  const links = 'a[href^="' + listing.prefix + '"]'
  const titleSelector = links + ' ' + listing.heading
  const resultLinks = listing.root + ' ' + links
  const issue = observed => ({ status: 'FAILED', expected: 'A complete, visible ordered list of public items', observed })
  async function openListing(route, number) {
    const url = new URL(route, baseUrl)
    if (number > 1) url.searchParams.set('page', String(number))
    const response = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: timeoutMs })
    if (!response?.ok() || page.url() !== url.href) throw new Error('Unexpected listing response')
    await settle()
    if (page.url() !== url.href) throw new Error('Unexpected listing redirect')
  }
  async function readListing(reference) {
    const items = new Map()
    let total = 1
    for (let n = 1; n <= total; n++) {
      if (n > 1) await openListing(reference ? listing.reference : listing.route, n)
      const root = await single(page.locator(reference ? 'main' : listing.root))
      await root.locator(reference ? titleSelector : links + ' article ' + listing.heading).first().waitFor({ state: 'visible', timeout: timeoutMs })
      const paging = await root.getByText(/^Page\s+\d+\s+of\s+\d+$/i).allTextContents()
      const numbers = paging[0]?.match(/\d+/g)?.map(Number) || [1,1]
      if (paging.length > 1 || numbers[0] !== n || numbers[1] < n || numbers[1] > 20 ||
          (n > 1 && numbers[1] !== total) || (!paging.length && await root.getByRole('button', {name:'Next',exact:true}).count()))
        throw new Error('Incomplete pagination')
      total = numbers[1]
      const cards = reference ? root.locator(links).filter({has:page.locator(listing.heading)}) : root.locator(links)
      const count = await cards.count()
      if (!count || count > 200) throw new Error('Invalid listing size')
      for (let i = 0; i < count; i++) {
        const card = cards.nth(i)
        const href = await card.getAttribute('href')
        const heading = await single(card.locator(reference ? listing.heading : 'article ' + listing.heading))
        const title = (await heading.innerText()).trim()
        if (!href?.startsWith(listing.prefix) || !/^[a-zA-Z0-9_-]{1,160}$/.test(href.slice(listing.prefix.length)) ||
            !title || title.length > 500 || !await heading.isVisible() || !await card.isVisible())
          throw new Error('Invalid public item')
        // Featured items may also appear in the reference archive.
        if (items.has(href) && (!reference || items.get(href) !== title)) throw new Error('Duplicate or conflicting item')
        items.set(href, title)
      }
      if (items.size > 500) throw new Error('Listing too large')
    }
    return Array.from(items, ([href,title]) => ({href,title}))
  }
  async function readReference() {
    try {
      await openListing(listing.reference, 1)
      inventory = await readListing(true)
    } catch { return issue('The public reference listing was unavailable, empty or inconsistent.') }
  }
`
}

export function collectionSteps(binding: Binding, original: string[], steps: Step[]) {
  const wrap = (i: number, code: string) => `  await step(${i}, async () => {
    ${code}
  })`
  if (binding.kind === 'inventory')
    return [
      wrap(
        0,
        `try { await openListing(listing.reference, 1) }
    catch { return issue('The reference page could not be opened.') }`,
      ),
      wrap(
        1,
        `try { inventory = await readListing(true) }
    catch { return issue('The reference listing was empty, unavailable or inconsistent.') }`,
      ),
      wrap(
        2,
        `await openListing(listing.route, 1)
    try { results = await readListing(false) }
    catch { return issue('Results were unavailable, empty, hidden, duplicated or incomplete.') }`,
      ),
      wrap(
        3,
        `const mismatch = inventory.findIndex((item,i) => item.href !== results[i]?.href || item.title !== results[i]?.title)
    const matched = mismatch === -1 && inventory.length === results.length
    return { status: matched ? 'PASSED' : 'FAILED', expected: inventory.length + ' ordered public items',
      observed: results.length + ' visible items' + (matched ? ' matched' : ', first difference at position ' + ((mismatch < 0 ? inventory.length : mismatch) + 1)) }`,
      ),
    ]
  const code = original.slice()
  code[0] = wrap(
    0,
    `const failure = await readReference()
    if (failure) return failure
    await openListing(listing.route, 1)`,
  )
  const item = `page.locator(listing.root + ' a[href="' + example.href + '"]')`
  const title = item + `.locator('article ' + listing.heading)`
  code[4] = wrap(
    4,
    `await page.locator(resultLinks + ' article ' + listing.heading).first().waitFor({state:'visible',timeout:timeoutMs})
    const visibleLinks = await page.locator(resultLinks + ':visible').evaluateAll(cards => cards.map(card => card.getAttribute('href')))
    example = inventory.find(item => visibleLinks.includes(item.href) && inventory.filter(other => other.title === item.title).length === 1)
    if (!example) return issue('No unique public title was available on the first results page.')
    await ${title}.waitFor({state:'visible',timeout:timeoutMs})`,
  )
  for (const index of [5, 9])
    code[index] = wrap(
      index,
      `return verify('The current public title', 'The result', async () => await ${title}.count() === 1 && await ${title}.isVisible() && (await ${title}.innerText()).trim() === example.title)`,
    )
  code[6] = wrap(
    6,
    `initialCount = await page.locator(resultLinks).count()
    await page.locator(${JSON.stringify(steps[6].inputs.target)}).fill(example.title,{timeout:timeoutMs})
    await settle()`,
  )
  code[8] = wrap(
    8,
    `return verify('Only the selected item after search', 'The search', async () =>
      await page.locator(resultLinks).count() === 1 && await ${title}.isVisible() &&
      (initialCount > 1 || Array.from(new URL(page.url()).searchParams.values()).includes(example.title)))`,
  )
  code[10] = wrap(
    10,
    `await ${item}.click({timeout:timeoutMs})
    await settle()
    if (new URL(page.url()).pathname !== example.href) return issue('The selected public item did not open.')`,
  )
  code[12] = wrap(
    12,
    `return verify('The current public title','The detail heading',async () => (await (await single(page.locator('article header h1'))).innerText()).trim() === example.title)`,
  )
  return code
}
