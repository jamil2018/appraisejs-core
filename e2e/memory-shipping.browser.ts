import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { workspace, inspect, plan, fresh, observe } from './helpers/project-memory'

const question = 'Which boundary checks should we design for delivery?'
async function request(page: Page, info: TestInfo, name: string, rule: boolean, observed: string[]) {
  const panel = await inspect(page)
  await panel.getByRole('button', { name: 'Ask', exact: true }).click()
  await panel.getByRole('combobox', { name: 'Environment' }).click()
  await page.getByRole('option', { name: 'Public', exact: true }).click()
  await panel.getByRole('textbox', { name: 'Route' }).fill('/shipping')
  await panel.getByRole('textbox', { name: 'Question' }).fill(question)
  const fields = panel.locator('li[data-memory-id]')
  const citations = []
  for (const label of observed) {
    const item = fields.filter({ hasText: label }).first()
    await item.getByRole('checkbox').click()
    citations.push(await item.getAttribute('data-memory-id'))
  }
  if (rule) {
    const minimum = fields.filter({ hasText: 'Free shipping starts at' })
    await expect(minimum).toContainText('ESTABLISHED')
    await expect(minimum).toContainText('DIRECT')
    await minimum.getByRole('checkbox').click()
    citations.push(await minimum.getAttribute('data-memory-id'))
  }
  await panel.getByRole('button', { name: 'Authorize once' }).click()
  await panel.getByRole('button', { name: 'Send', exact: true }).click()
  const advice = panel.getByRole('region', { name: 'Design advice' })
  await expect(advice).toBeVisible()
  const text = await advice.innerText()
  for (const id of citations) expect(text).toContain(id)
  console.log('Shipping lookup', JSON.stringify({ name, citations, text }))
  await advice.screenshot({ path: info.outputPath(name + '.png') })
  await page.keyboard.press('Escape')
  return { text, citations }
}

test('hold the quotes constant, change approval, recheck the proposed carts', async ({ page, baseURL }, info) => {
  test.setTimeout(1_500_000)
  let totals = [59, 60]
  const visits: number[][] = []
  const shop = createServer((req, res) => {
    if (req.url !== '/shipping' || req.method !== 'GET') return res.writeHead(404).end()
    visits.push(totals.slice())
    const buttons = totals.map(n => '<button>Cart ' + n + ' USD shipping ' + (n >= 60 ? 'free' : 'paid') + '</button>')
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end('<title>Delivery</title><main><h1>Explore</h1>' + buttons.join('') + '</main>')
  })
  shop.listen(0, '127.0.0.1')
  await once(shop, 'listening')
  const origin = 'http://127.0.0.1:' + (shop.address() as AddressInfo).port
  const id = await workspace('Northstar ' + randomUUID().slice(0, 8), origin)
  console.log('Shipping project', id)
  await page.context().addCookies([{ name: 'appraise-active-project', value: id, url: baseURL! }])
  const visit = async (brief: string, review?: string) => {
    const before = visits.length
    const result = await observe(
      page,
      id,
      origin,
      brief + ' Verify the Explore heading at ' + origin + '/shipping',
      review,
    )
    expect(visits.slice(before)).toContainEqual(totals)
    return result
  }
  try {
    const original = await visit('Inspect free shipping quotes.')
    const quotes = ['Cart 59 USD shipping paid', 'Cart 60 USD shipping free']
    await page.goto(fresh(id))
    const held = await request(page, info, 'no-rule', false, quotes)
    expect(held.text).toContain('Clarify')
    expect(held.text).not.toMatch(/Suggested checks|\$74|\$75/)
    totals = []
    const statement = 'Free shipping starts at $75.'
    await visit(statement, statement)
    await page.goto(fresh(id))
    const approved = await request(page, info, 'approved', true, quotes)
    expect(approved.citations.slice(0, 2)).toEqual(held.citations)
    expect(approved.text).toContain('Expect paid shipping at $74')
    expect(approved.text).toContain('Expect free shipping at $75')
    await page.goto(plan(id))
    const repeat = await request(page, info, 'plan', true, quotes)
    expect(repeat).toEqual(approved)
    const checks = repeat.text.split('\n').filter(line => line.startsWith('Expect '))
    totals = checks.map(line => Number(line.split('$')[1]))
    expect(totals).toEqual([74, 75])
    const brief = checks.join(' and ') + '.'
    const revisited = await visit(brief, brief)
    expect(revisited.journeyId).not.toEqual(original.journeyId)
    await page.goto(fresh(id))
    const current = await request(page, info, 'recheck', true, ['Cart 74 USD', 'Cart 75 USD'])
    const results = totals.map((n, index) => {
      const expected = checks[index].split(' ')[1]
      const actual = current.text.match(new RegExp('Cart ' + n + ' USD shipping (paid|free)'))?.[1]
      expect(actual).toBeDefined()
      return {
        cart: n,
        expected,
        actual,
        result: actual === expected ? 'MATCH' : 'FAIL',
        citation: current.citations[index],
      }
    })
    console.log('Independent browser assertions', JSON.stringify(results))
    expect(results.map(r => r.result)).toEqual(['FAIL', 'MATCH'])
  } catch (error) {
    console.log('Failed URL', page.url(), (await page.locator('body').innerText()).slice(-1400))
    await page.screenshot({ path: info.outputPath('failure.png') })
    throw error
  } finally {
    shop.close()
  }
})
