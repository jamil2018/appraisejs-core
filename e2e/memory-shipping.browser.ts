import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { workspace, plan, fresh, observe, inspect } from './helpers/project-memory'

const question = 'Which boundary checks should we design for delivery?'
async function request(page: Page, info: TestInfo, name: string, rule: boolean, observed: string[]) {
  await page.getByRole('button', { name: 'Use project evidence' }).click()
  const panel = page.getByRole('region', { name: 'Plan with project evidence' })
  if (name !== 'plan') {
    await panel.getByRole('combobox', { name: 'Environment' }).click()
    await page.getByRole('option', { name: 'Public', exact: true }).click()
    await panel.getByRole('textbox', { name: 'Route' }).fill('/shipping')
  }
  const fields = panel.locator('li[data-memory-id]')
  const citations = []
  for (const label of observed) {
    const item = fields.filter({ hasText: label }).first()
    await item.getByRole('checkbox').click()
    citations.push(await item.getAttribute('data-memory-id'))
  }
  const control = fields.filter({ hasText: 'Manage delivery' })
  await expect(control).toHaveCount(1)
  await expect(control).toContainText(rule ? 'Visible and disabled' : 'Visible and enabled')
  if (rule) {
    const minimum = fields.filter({ hasText: 'Free shipping starts at' })
    await expect(minimum).toContainText('ESTABLISHED')
    await expect(minimum).toContainText('DIRECT')
    await minimum.getByRole('checkbox').click()
    citations.push(await minimum.getAttribute('data-memory-id'))
  }
  await panel.getByRole('button', { name: 'Authorize once' }).click()
  await panel.getByRole('button', { name: 'Send', exact: true }).click()
  const advice = panel.getByRole('region', { name: 'Planning advice' })
  await expect(advice).toBeVisible()
  const text = await advice.innerText()
  for (const id of citations) expect(text).toContain(id)
  console.log('Shipping lookup', JSON.stringify({ name, citations, text }))
  await advice.screenshot({ path: info.outputPath(name + '.png') })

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
    const delivery = '<button' + (totals.length ? '' : ' disabled') + '>Manage delivery</button>'
    res.end('<title>Delivery</title><main><h1>Explore</h1>' + buttons.join('') + delivery + '</main>')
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
    // Wait for source publication to finish before binding the next request.
    // Do not approve the generated scenarios or retry a declined grant.
    await expect(page.getByRole('button', { name: 'Approve pending scenarios' })).toBeVisible({ timeout: 240000 })
    expect(visits.slice(before)).toContainEqual(totals)
    return result
  }
  try {
    const original = await visit('Inspect free shipping quotes.')
    const quotes = ['Cart 59 USD shipping paid', 'Cart 60 USD shipping free']
    await page.goto(fresh(id))
    await page.getByRole('textbox', { name: 'Message the assistant' }).fill(question)
    const held = await request(page, info, 'no-rule', false, quotes)
    expect(held.text).toContain('Clarify')
    expect(held.text).not.toMatch(/Suggested checks|\$74|\$75/)
    totals = []
    const statement = 'Free shipping starts at $75.'
    await visit(statement, statement)
    await page.goto(fresh(id))
    await page.getByRole('textbox', { name: 'Message the assistant' }).fill(question)
    const memory = await inspect(page)
    await memory.getByRole('searchbox', { name: 'Filter memory' }).fill('Manage delivery')
    const current = memory.getByRole('list', { name: 'Current project memory' })
    await expect(current).toContainText('Visible and disabled')
    await expect(current).not.toContainText('Visible and enabled')
    await memory.getByText(/History \(/).click()
    const past = memory.getByRole('list', { name: 'Project memory history' })
    await expect(past).toContainText('Observed evidence changed')
    await expect(past).toContainText('Visible and enabled')
    await memory.screenshot({ path: info.outputPath('drift.png') })
    await page.keyboard.press('Escape')
    const approved = await request(page, info, 'approved', true, quotes)
    expect(approved.citations.slice(0, 2)).toEqual(held.citations)
    expect(approved.text).toContain('Expect paid shipping at $74')
    expect(approved.text).toContain('Expect free shipping at $75')
    await page.goto(plan(id))
    const objective = question + ' Check ' + origin + '/shipping'
    await page.getByRole('textbox', { name: 'What do you want to validate?' }).fill(objective)
    const repeat = await request(page, info, 'plan', true, quotes)
    expect(repeat.citations).toEqual(approved.citations)
    const checks = repeat.text.split('\n').filter(line => line.startsWith('Expect '))
    totals = checks.map(line => Number(line.split('$')[1]))
    expect(totals).toEqual([74, 75])
    await page.getByRole('button', { name: 'Add checks to brief' }).click()
    await expect(page.getByRole('textbox', { name: 'What do you want to validate?' })).toHaveValue(objective)
    await page.screenshot({ path: info.outputPath('reviewed.png') })
    await page.getByRole('button', { name: 'Start journey', exact: true }).click()
    await expect(page).toHaveURL(/\/quality-journeys\/qjy_[^/?]+\?project=/, { timeout: 240_000 })
    const journeyId = new URL(page.url()).pathname.split('/').at(-1)!
    expect(journeyId).not.toEqual(original.journeyId)
    const review = page.getByRole('region', { name: 'Requirements review' })
    for (const check of checks) await expect(review).toContainText(check, { timeout: 240000 })
    await review.screenshot({ path: info.outputPath('analysis.png') })
    const db = new PrismaClient()
    try {
      const artifact = await db.qualityJourneyArtifact.findFirstOrThrow({
        where: { targetProjectId: id, journeyId, kind: 'ANALYSIS_CHARTER_REVISION' },
      })
      const charter = JSON.parse(artifact.artifactJson)
      console.log(
        'Saved analysis',
        JSON.stringify({
          journeyId,
          id: artifact.id,
          hash: artifact.contentHash,
          requirements: charter.requirements,
          obligations: charter.obligations,
        }),
      )
      for (const [i, check] of checks.entries()) {
        const ref = 'memory.' + approved.citations[2] + '.' + i
        const req = charter.requirements.find((row: { sourceRefs: string[] }) => row.sourceRefs.includes(ref))
        expect(req.statement).toContain(check)
        expect(charter.obligations).toContainEqual(
          expect.objectContaining({ requirementId: req.requirementId, statement: expect.stringContaining(check) }),
        )
      }
      expect(artifact.artifactJson).not.toContain(quotes[1])
    } finally {
      await db.$disconnect()
    }
    // Stop at review. This independent browser comparison is not an Appraise execution.
    const target = await page.context().newPage()
    await target.goto(origin + '/shipping')
    const results = await Promise.all(
      totals.map(async (n, index) => {
        const expected = checks[index].split(' ')[1]
        const signal = await target.getByRole('button', { name: new RegExp('Cart ' + n + ' USD') }).innerText()
        const actual = signal.split(' ').at(-1)
        return { cart: n, expected, actual, result: actual === expected ? 'MATCH' : 'FAIL', signal }
      }),
    )
    await target.close()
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
