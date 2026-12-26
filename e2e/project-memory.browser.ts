import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect } from '@playwright/test'
import { workspace, fresh, plan, send, inspect, authorScenario, observe } from './helpers/project-memory'

test('one scoped set of sources across Chat, authoring and Journey', async ({ page, baseURL }, info) => {
  test.setTimeout(1_500_000)
  const server = createServer((req, res) => {
    if (req.url !== '/explore' || req.method !== 'GET') return res.writeHead(404).end()
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end('<title>Store</title><main><h1>Explore</h1><h2>Shipping charge waived at 90 dollars</h2></main>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const context = page.context()
  const capture = async (name: string) => {
    const dialog = page.getByRole('dialog', { name: 'Project memory' })
    console.log(name, await dialog.innerText())
    const path = info.outputPath(name + '.png')
    await dialog.screenshot({ path })
    await info.attach(name, { path, contentType: 'image/png' })
  }
  try {
    const suffix = randomUUID().slice(0, 8)
    const id = await workspace('Northstar ' + suffix, origin)
    const other = await workspace('Acme ' + suffix, origin)
    console.log({ id, other })
    await context.addCookies([{ name: 'appraise-active-project', value: id, url: baseURL! }])
    await page.goto(fresh(id))
    await send(page, 'Our free shipping threshold is $50.', 'User amounts in order $50.')
    await page.close()
    page = await context.newPage()
    await page.goto(plan(id))
    let panel = await inspect(page)
    const assertion = '[data-memory-kind="User assertion"]'
    await expect(panel.locator(assertion)).toContainText('$50')
    await expect(panel.locator(assertion)).toContainText('Reverify')
    await capture('initial-journey')
    await page.keyboard.press('Escape')
    await authorScenario(page, id)
    panel = await inspect(page)
    await expect(panel.locator('[data-memory-kind="Test intent"]')).toContainText('Grove')
    await expect(panel.locator(assertion)).toContainText('$50')
    await capture('authoring')
    await page.keyboard.press('Escape')
    const { id: verification } = await observe(page, id, origin)
    await page.goto(fresh(id))
    await send(page, 'Correction, free shipping starts at $75.', 'User amounts in order $75.')
    const snapshots: string[][] = []
    for (const [name, href] of [
      ['chat', fresh(id)],
      ['journey', plan(id)],
    ]) {
      await page.goto(href)
      panel = await inspect(page)
      await expect(panel.locator('[data-memory-id]')).toHaveCount(4)
      await expect(panel.getByText('Free shipping', { exact: true })).toHaveCount(4)
      await expect(panel.locator(assertion)).toHaveCount(1)
      await expect(panel.locator(assertion)).toContainText('$75')
      await expect(panel.locator(assertion)).toHaveAttribute('data-memory-state', 'Provisional')
      await expect(panel.locator('[data-memory-kind="Test intent"]')).toContainText('$62')
      await expect(panel.locator('[data-memory-kind="Approved requirement"]')).toContainText('Explore')
      await expect(panel.locator('[data-memory-kind="Observation"]')).toHaveAttribute(
        'data-memory-id',
        'check:' + verification,
      )
      await expect(panel.locator('[data-memory-kind="Observation"]')).toContainText('Reverify')
      await expect(panel).not.toContainText('$50')
      await expect(panel).not.toContainText('90 dollars')
      await capture(name)
      snapshots.push(
        await panel
          .locator('[data-memory-id]')
          .evaluateAll(rows => rows.map(row => row.getAttribute('data-memory-id')!)),
      )
      await panel.getByRole('button', { name: 'Show history' }).click()
      await expect(panel.locator('[data-memory-state="Superseded"]')).toContainText('$50')
      await panel.locator('[data-memory-state="Superseded"]').scrollIntoViewIfNeeded()
      await capture(name + '-history')
      await page.keyboard.press('Escape')
    }
    expect(snapshots[1]).toEqual(snapshots[0])
    console.log('Same current references', snapshots[0])
    await page.goto(fresh(id))
    await page.getByRole('link', { name: 'New chat in Acme ' + suffix, exact: true }).click()
    await expect(page).toHaveURL(fresh(other))
    await send(page, 'Free shipping threshold is $30.', 'User amounts in order $30.')
    await page.goto(plan(other))
    panel = await inspect(page)
    await expect(panel.locator('[data-memory-id]')).toHaveCount(1)
    await expect(panel.locator(assertion)).toContainText('$30')
    await expect(panel).not.toContainText(/Grove|Explore|\$50|\$75/)
    await capture('acme')
  } catch (error) {
    console.log((await page.locator('body').innerText()).slice(-1300))
    throw error
  } finally {
    server.close()
  }
})
