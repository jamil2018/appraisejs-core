import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect, type Page, type TestInfo } from '@playwright/test'
import { workspace, fresh, plan, send, inspect, authorScenario, observe } from './helpers/project-memory'

async function lookup(page: Page, project: string, prompt: string, info: TestInfo, name: string) {
  await page.goto(fresh(project))
  await send(page, prompt, 'Boundary plan:')
  const answer = page.locator('li[data-role="APPRAISE"]').last()
  await expect(answer).toContainText('No execution verdict.')
  await answer.screenshot({ path: info.outputPath(name + '.png') })
  const text = await answer.innerText()
  await page.goto(plan(project))
  const panel = await inspect(page)
  const ids = await panel
    .locator('[data-memory-id]')
    .evaluateAll(rows => rows.map(r => r.getAttribute('data-memory-id')!))
  const quotes = panel.locator('[data-memory-id^="quote:"]')
  for (const item of await quotes.all()) {
    await expect(item).toHaveAttribute('data-memory-state', 'Established')
    await expect(item).toContainText('Reverify')
  }
  const cited = ids.filter(id => id.startsWith('quote:') || id.endsWith(':minimum') || id.startsWith('case:'))
  for (const id of cited) expect(text).toContain(id)
  console.log('Shared IDs', name, cited)
  await page.keyboard.press('Escape')
  return { text, cited }
}

test('ground a plan in an approved rule, then revisit staged quotes', async ({ page, baseURL }, info) => {
  test.setTimeout(2100000)
  let actual = 60
  let totals: number[] = []
  const visits: string[] = []
  const shop = createServer((req, res) => {
    const path = req.url
    if (!path || !['/policy', '/quotes', '/boundary'].includes(path) || req.method !== 'GET')
      return res.writeHead(404).end()
    visits.push(path)
    const carts = path === '/policy' ? [] : path === '/quotes' ? [actual - 1, actual] : totals
    const prices = carts.map(
      n => '<button>Cart ' + n + ' USD shipping ' + (n >= actual ? 'free' : 'paid') + '</button>',
    )
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end('<title>Shipping</title><main><h1>Explore</h1>' + prices.join('') + '</main>')
  })
  shop.listen(0, '127.0.0.1')
  await once(shop, 'listening')
  const origin = 'http://127.0.0.1:' + (shop.address() as AddressInfo).port
  const suffix = randomUUID().slice(0, 8)
  const north = await workspace('Northstar ' + suffix, origin)
  const other = await workspace('Acme ' + suffix, origin)
  console.log({ north, other })
  await page.context().addCookies([{ name: 'appraise-active-project', value: north, url: baseURL! }])
  const visit = async (id: string, path: string, request: string) => {
    const before = visits.length
    const review = path === '/policy' ? request : path === '/boundary' ? request.split('. ')[1] : undefined
    const result = await observe(page, id, origin, request + ' Verify the Explore heading at ' + origin + path, review)
    expect(visits.slice(before)).toContain(path)
    console.log('New target visits', visits.slice(before))
    return result
  }
  try {
    // Author before the first Journey. Case creation touches an existing suite,
    // which cannot be changed under this project's post-Journey coverage guard.
    const store = await page.context().newPage()
    await store.goto(origin + '/quotes')
    const label = await store.getByRole('button', { name: /shipping free/ }).innerText()
    await store.close()
    await authorScenario(page, north, label, '/quotes')
    await page.goto(fresh(north))
    await send(page, 'Compare the shipping evidence.', 'Test intent only')
    await expect(page.locator('li[data-role="APPRAISE"]').last()).not.toContainText(
      /Observed|Approved minimum|Boundary plan/,
    )
    await visit(north, '/policy', 'Free shipping starts at $75.')
    await visit(north, '/quotes', 'Inspect free shipping quotes.')
    const first = await lookup(page, north, 'Compare shipping evidence and propose checkpoints.', info, 'first')
    expect(first.text).toContain('Observed $60 free')
    expect(first.text).toContain('Observed $59 paid')
    expect(first.cited).toHaveLength(4)
    const ref = first.cited.find(id => id.startsWith('quote:') && first.text.includes('$60 free · Reverify · ' + id))!
    expect(ref).toBeTruthy()
    expect(first.text).toContain('matches ' + ref)
    await page.goto(fresh(north))
    await send(page, 'Delivery cost nothing at $60 per ' + ref, 'User amounts in order $60.')
    await page.goto(fresh(north))
    await send(page, 'Our free shipping threshold is $50.', 'User amounts in order $50.')
    await page.goto(fresh(north))
    await send(page, 'Update: the free shipping threshold is now $80.', 'User amounts in order $80.')
    const repeated = await lookup(
      page,
      north,
      'Which boundary would you test given what we observed about delivery?',
      info,
      'paraphrase',
    )
    expect(repeated.cited).toEqual(first.cited)
    expect(repeated.cited).toHaveLength(4)
    expect(repeated.text).not.toContain('$50')
    expect(repeated.text).toContain('User assertion $80 · Provisional · Reverify')
    const panel = await inspect(page)
    await expect(panel.locator('[data-memory-kind="User assertion"]')).toContainText('$80')
    await panel.getByRole('button', { name: 'Show history' }).click()
    await expect(panel.locator('[data-memory-state="Superseded"]')).toContainText('$50')
    const predecessor = await panel.locator('[data-memory-state="Superseded"]').getAttribute('data-memory-id')
    expect(repeated.text).toContain('replaces ' + predecessor)
    await page.keyboard.press('Escape')
    // The engineer copies only the actual tool output to a fresh Journey brief.
    const boundary = repeated.text.match(/Boundary plan: \$(\d+) paid, \$(\d+) free\./)!
    totals = boundary.slice(1).map(Number)
    expect(totals).toEqual([74, 75])
    await visit(north, '/boundary', 'Check free shipping. ' + boundary[0])
    const current = await lookup(page, north, 'Contrast freight evidence with the approved rule.', info, 'recheck')
    expect(current.text).toContain('Observed $74 free')
    expect(current.text).toContain('Observed $75 free')
    expect(current.text).toContain('Potential discrepancy at $74')
    expect(current.text).not.toContain('Potential discrepancy at $75')
    expect(current.cited).toHaveLength(6)
    await page.goto(fresh(north))
    await page.getByRole('link', { name: 'New chat in Acme ' + suffix, exact: true }).click()
    await expect(page).toHaveURL(fresh(other))
    await send(page, 'Compare the delivery evidence.', 'No matching evidence in this project.')
    actual = 35
    await visit(other, '/policy', 'Free shipping starts at $42.')
    await visit(other, '/quotes', 'Inspect free shipping quotes.')
    const isolated = await lookup(page, other, 'Compare delivery quotes and suggest a boundary.', info, 'other')
    expect(isolated.cited).toHaveLength(3)
    expect(isolated.text).toContain('Observed $35 free')
    expect(isolated.text).toContain('Boundary plan: $41 paid, $42 free.')
    expect(isolated.text).not.toMatch(/\$60|\$75|\$80/)
    for (const id of current.cited) expect(isolated.text).not.toContain(id)
  } catch (error) {
    console.log((await page.locator('body').innerText()).slice(-1800))
    await page.screenshot({ path: info.outputPath('failure.png') })
    throw error
  } finally {
    shop.close()
  }
})
