import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test, type Page } from '@playwright/test'

import prisma from '../src/config/db-config'
import {
  addStepDefinitionToFlow,
  fillTestCaseDetails,
  saveTestCase,
  selectStepDefinitionForFlow,
} from './helpers/forms'
import { disconnectPrisma, resetGuardedAuthoringE2eData, seedCoreData, seededIds } from './helpers/test-data'

// Writes an action in the app, tries it on a page this spec serves, publishes it and runs it in a saved test.
let shop: Server

test.beforeEach(async ({ page }) => {
  await resetGuardedAuthoringE2eData(page)
  await seedCoreData(true)
  shop = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8')
    response.end(
      '<title>Shop</title><h1>Products</h1><ul><li>Desk lamp <b>$42</b></li><li>Notebook <b>$18</b></li></ul>',
    )
  })
  await new Promise<void>(resolve => shop.listen(0, '127.0.0.1', resolve))
  await prisma.targetProject.update({
    where: { id: seededIds.targetProject },
    data: { fingerprint: `sha256:${createHash('sha256').update(seededIds.targetProject).digest('hex')}` },
  })
  await prisma.environment.update({
    where: { id: seededIds.environment },
    data: {
      baseUrl: `http://127.0.0.1:${(shop.address() as AddressInfo).port}`,
      username: null,
      passwordEnvironmentVariable: null,
      credentialState: 'NONE',
    },
  })
})
test.afterEach(() => shop.close())
test.afterAll(disconnectPrisma)

const handler = (amount: string) => `import { expect } from '@playwright/test'
import type { ActionHandler } from './contract.js'

export const handler: ActionHandler = async ({ product, price }, { page }) => {
  const card = page.getByRole('listitem').filter({ hasText: product })
  const shown = await card.locator('b').innerText()
  expect(Number(${amount})).toBe(price)
  return {}
}
`

async function writeCode(page: Page, source: string) {
  await page.getByRole('button', { name: 'Use plain text editor' }).click()
  await page.getByRole('textbox', { name: 'User-owned handler source' }).fill(source)
}

test('a custom action is tried on a real page, published and used in a test run', async ({ page }) => {
  test.setTimeout(150_000)
  page.setDefaultTimeout(20_000)
  // The code editor loads from the internet. Without it, the test is the same on every machine.
  await page.route('https://cdn.jsdelivr.net/**', route => route.abort())
  await page.goto('/step-definitions/create')
  await page.getByLabel('Title').fill('Check a product price')
  await page.getByLabel('Purpose').fill('Checks the price shown for a product.')
  await page.getByLabel('Readable Gherkin sentence').fill('the price of {product} should be {price}')
  await page.getByLabel('Description', { exact: true }).nth(0).fill('Name of the product.')
  await page.getByLabel('Description', { exact: true }).nth(1).fill('Expected price.')
  await page.getByRole('combobox', { name: 'Type for price' }).click()
  await page.getByRole('option', { name: 'number' }).click()
  await page.getByRole('button', { name: 'Save and continue' }).click()

  await writeCode(page, handler('shown'))
  await page.getByRole('button', { name: 'Save and continue' }).click()
  await page.getByLabel('Example product').fill('Desk lamp')
  await page.getByLabel('Example price').fill('42')
  await page.getByLabel('Page to open first').fill('/products')
  await page.getByRole('button', { name: 'Try it', exact: true }).click()

  const result = page.getByRole('region', { name: 'Result of Happy path' })
  await expect(result.getByRole('heading')).toHaveText('Happy path failed on line 7', { timeout: 30_000 })
  await expect(result).toContainText('Expected: 42')
  await expect(result.getByRole('img', { name: 'The page after Happy path' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save and continue' })).toBeDisabled()

  await page.getByRole('button', { name: /Connect implementation/ }).click()
  await writeCode(page, handler("shown.replace('$', '')"))
  await page.getByRole('button', { name: 'Save and continue' }).click()
  await page.getByRole('button', { name: 'Try it', exact: true }).click()
  await expect(result.getByRole('heading')).toHaveText('Happy path passed', { timeout: 30_000 })

  await page.getByRole('button', { name: 'Save and continue' }).click()
  await page.getByRole('button', { name: 'Review exact publication preview' }).click()
  await page.getByRole('button', { name: 'Publish immutable version' }).click()
  await expect(page).toHaveURL(/\/published\?/)

  await page.goto('/test-cases/create')
  await fillTestCaseDetails(page, 'Lamp price')
  await addStepDefinitionToFlow(page)
  await selectStepDefinitionForFlow(page, 'Check a product price')
  await page.getByRole('textbox', { name: 'product' }).fill('Desk lamp')
  await page.getByLabel('price', { exact: true }).fill('42')
  await page.getByRole('button', { name: 'Save step' }).dispatchEvent('click')
  await expect(page.getByRole('button', { name: 'Remove Check a product price' })).toBeVisible()
  await saveTestCase(page)
  const saved = await prisma.testCase.findFirstOrThrow({
    where: { title: 'Lamp price', targetProjectId: seededIds.targetProject },
  })
  await prisma.tag.create({
    data: {
      name: 'Price check',
      tagExpression: '@price-check',
      targetProjectId: seededIds.targetProject,
      testCases: { connect: { id: saved.id } },
    },
  })

  await page.goto('/test-runs/create')
  await page.getByLabel('Name').fill('Price run')
  await page.getByLabel('Environment').click()
  await page.getByRole('option', { name: 'E2E Local' }).click()
  await page.getByRole('combobox', { name: 'Test tags' }).click()
  await page.getByRole('option', { name: 'Price check' }).click()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Start' }).click()
  const findRun = () =>
    prisma.testRun.findFirst({
      where: { name: 'Price run', targetProjectId: seededIds.targetProject },
      include: { testCases: true },
    })
  await expect.poll(async () => (await findRun())?.status, { timeout: 60_000 }).toBe('COMPLETED')
  const run = (await findRun())!
  const log = await prisma.testRunLog.findFirst({ where: { testRunId: run.runId } })
  expect(
    run.testCases.map(item => item.result),
    log?.logs,
  ).toEqual(['PASSED'])
})
