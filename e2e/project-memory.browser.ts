import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { selectTestSuites, selectStepDefinitionForFlow } from './helpers/forms'
import { ROOT_MODULE_UUID } from '../src/constants/form-opts/module-form-opts'
import { createModuleInTransaction } from '../src/services/module/module-service'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'

// Only the test worker creates projects. The app server uses its normal transaction limits.
const prisma = new PrismaClient({ transactionOptions: { timeout: 30_000 } })
test.afterAll(async () => {
  await prisma.$disconnect()
})

async function workspace(displayName: string, baseUrl: string) {
  const id = randomUUID()
  await createTargetProjectFixture(prisma, {
    id,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: 'knowledge:' + id,
    canonicalPath: join(tmpdir(), id),
    displayName,
    fingerprint: id,
  })
  await prisma.environment.create({ data: { targetProjectId: id, name: 'Public', baseUrl } })
  await prisma.$transaction(tx =>
    createModuleInTransaction(tx, { name: 'Free shipping', parentId: ROOT_MODULE_UUID }, id),
  )
  return id
}

async function send(page: Page, content: string, expected: string) {
  const answers = page.locator('li[data-role="APPRAISE"]')
  const index = await answers.count()
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await composer.fill(content)
  await composer.press('Enter')
  await expect(answers.nth(index)).toContainText(expected, { timeout: 120_000 })
  console.log(content, await answers.nth(index).innerText())
}

const fresh = (id: string) => '/conversations/new?project=' + id
const plan = (id: string) => '/quality-journeys/new?project=' + id

async function authorScenario(page: Page, id: string) {
  const suite = 'Mobile journeys'
  const title = 'Free shipping at $62 on Grove mobile'
  await page.goto('/test-suites/create?project=' + id)
  await page.getByPlaceholder('Enter name for your test suite').fill(suite)
  await page.getByRole('combobox', { name: 'Module', exact: true }).click()
  await page.getByRole('option', { name: 'Free shipping', exact: true }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Actions for ' + suite })).toBeVisible()
  await page.goto('/test-cases/create?project=' + id)
  await page.getByRole('textbox', { name: 'Title' }).fill(title)
  await selectTestSuites(page, suite)
  await page.getByRole('button', { name: /Continue/ }).click()
  await selectStepDefinitionForFlow(page, 'Navigate to URL')
  await page.getByRole('textbox', { name: 'url' }).fill('/explore')
  await page.getByRole('button', { name: 'Save step' }).click()
  await expect(page.getByRole('button', { name: 'Remove Navigate to URL' })).toBeVisible()
  await page.getByRole('button', { name: 'Save test case' }).click()
  await expect.poll(() => new URL(page.url()).pathname, { timeout: 120_000 }).toBe('/test-cases')
  await expect(page.getByText(title, { exact: true }).filter({ visible: true }).first()).toBeVisible()
}

async function inspect(page: Page) {
  await page.getByRole('button', { name: 'Project memory', exact: true }).click()
  const panel = page.getByRole('dialog', { name: 'Project memory' })
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Refresh' })).toBeEnabled()
  await expect(panel.getByRole('alert')).toHaveCount(0)
  return panel
}

async function observe(page: Page, id: string, origin: string) {
  await page.goto(fresh(id))
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await composer.fill('Test free shipping')
  await composer.press('Enter')
  const objective = 'Check free shipping. Verify the public Explore heading at ' + origin + '/explore'
  await page.getByRole('textbox', { name: 'What do you want to validate?' }).fill(objective)
  await page.getByRole('button', { name: 'Start journey', exact: true }).click()
  await expect(page).toHaveURL(/\/quality-journeys\/qjy_[^/?]+\?project=/)
  const journeyId = new URL(page.url()).pathname.split('/').at(-1)!

  await page.getByRole('button', { name: 'Approve criteria' }).click({ timeout: 240_000 })
  await expect(page.getByText(/Product knowledge and evidence/)).toBeVisible({ timeout: 240_000 })
  const verification = await prisma.journeyVerification.findFirstOrThrow({
    where: { targetProjectId: id, journeyId, status: 'VERIFIED' },
  })
  console.log('Owned browser verification', journeyId, verification.id)
  return verification.id
}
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
    const verification = await observe(page, id, origin)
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
