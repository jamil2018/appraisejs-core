import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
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

async function startFromBlank(page: Page) {
  await page.goto('/actions/create')
  const blank = page.getByRole('button', { name: 'Start with a blank function' })
  const name = page.getByLabel('Function name')
  await expect(blank.or(name)).toBeVisible()
  if (await blank.isVisible()) await blank.click()
  await expect(name).toBeVisible()
}

async function writeCode(page: Page, source: string) {
  const implementation = page.getByRole('button', { name: 'Implementation', exact: true })
  if ((await implementation.getAttribute('aria-expanded')) === 'false') await implementation.click()
  // Select the short fixture by line. The browser can emulate a different OS than the host.
  const lines = page.locator('.view-lines .view-line')
  await lines.first().click({ position: { x: 1, y: 5 } })
  const count = await lines.count()
  for (let index = 0; index < count; index++) await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+End')
  await page.keyboard.press('Backspace')
  await expect(page.locator('.view-lines')).toHaveText('')
  await page.keyboard.insertText(source)
}

test('generated unit test runs user code, rejects a wrong number and restores saved cases', async ({ page }) => {
  test.setTimeout(90_000)
  await startFromBlank(page)
  const choose = async (name: string, option: string) => {
    await page.getByRole('combobox', { name, exact: true }).click()
    await page.getByRole('option', { name: option, exact: true }).click()
    await expect(page.getByRole('listbox')).toHaveCount(0)
  }
  await page.getByLabel('Function name').fill('total')
  for (const [index, name] of ['a', 'b'].entries()) {
    await page.getByRole('button', { name: 'Add parameter' }).click()
    await page.getByLabel('Parameter ' + (index + 1) + ' name').fill(name)
    await choose('Type of ' + name, 'number')
  }
  await choose('Return type', 'number')
  await choose('Runs in', 'Node.js')
  await expect(page.getByLabel('Page to open first')).toHaveCount(0)
  const row = page.getByRole('group', { name: 'Test case 1', exact: true })
  await row.getByRole('spinbutton', { name: 'a', exact: true }).fill('2')
  await row.getByRole('spinbutton', { name: 'b', exact: true }).fill('3')
  const expected = row.getByRole('spinbutton', { name: 'Expected result' })
  const attempt = page.getByRole('button', { name: 'Try it', exact: true })
  await writeCode(
    page,
    "import type { ActionHandler } from './contract.js'\nexport const handler: ActionHandler = async ({ a, b }) => ({ result: a + b })\n",
  )
  await expect(page.getByText('Contract types only')).toBeVisible()
  const toggle = page.getByRole('button', { name: 'Implementation', exact: true })
  await toggle.click()
  await expect(page.locator('.view-lines')).toBeHidden()
  await expect(row).toBeVisible()
  await toggle.click()
  await expect(page.locator('.view-lines')).toContainText('a + b')
  await expect(attempt).toBeDisabled()
  await expected.fill('6')
  await attempt.click()
  const result = page.getByRole('region', { name: 'Result of Test case 1' })
  await expect(result.getByText('Test case 1 failed')).toBeVisible({ timeout: 30_000 })
  await expect(result.getByText('6', { exact: true })).toBeVisible()
  await expect(result.getByText('5', { exact: true })).toBeVisible()
  const review = page.getByRole('button', { name: 'Review and publish' })
  await expect(review).toBeDisabled()
  await expected.fill('5')
  await expect(result).toHaveCount(0)
  await attempt.click()
  await expect(result.getByText('Test case 1 passed')).toBeVisible({ timeout: 30_000 })
  await expect(review).toBeEnabled()
  await page.reload()
  await expect(expected).toHaveValue('5')
  await expect(row.getByRole('spinbutton', { name: 'a', exact: true })).toHaveValue('2')
  const stale = await page.context().newPage()
  await stale.goto(page.url())
  await expect(stale.getByLabel('Expected result')).toHaveValue('5')
  const edit = async (tab: Page, expression: string) => {
    await writeCode(
      tab,
      "import type { ActionHandler } from './contract.js'\nexport const handler: ActionHandler = async ({ a, b }) => ({ result: " +
        expression +
        ' })\n',
    )
    await tab.getByRole('button', { name: 'Save draft', exact: true }).click()
  }
  await edit(page, 'b + a')
  await expect(page.getByText('Draft saved', { exact: true }).first()).toBeVisible()
  await edit(stale, 'a - b')
  await expect(stale.getByText(/(?:Draft|Code) not saved/).first()).toBeVisible()
  await stale.close()
  await page.reload()
  await toggle.click()
  await expect(page.locator('.view-lines')).toContainText('b + a')
  await expect(expected).toHaveValue('5')
  await expected.fill('0')
  await expect(review).toBeDisabled()
})

// The server finds a stand-in for VS Code (e2e/fixtures/editors), and this test saves the file as VS Code would.
test('code saved in VS Code comes back to the draft and has to pass again', async ({ page }) => {
  test.skip(process.platform === 'win32', 'The stand-in is a shell script.')
  test.setTimeout(90_000)
  await startFromBlank(page)
  const implementation = page.getByRole('button', { name: 'Implementation', exact: true })
  if ((await implementation.getAttribute('aria-expanded')) === 'false') await implementation.click()
  await page.getByRole('button', { name: 'Check a value on the page' }).click()
  const attempt = page.getByRole('button', { name: 'Try it', exact: true })
  await attempt.click()
  await expect(page.getByText('Tried and passed')).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Open in VS Code' }).click()
  await expect(page.getByText('When you save there, your changes show up here.')).toBeVisible()
  const review = page.getByRole('button', { name: 'Review and publish' })
  await expect(review).toBeEnabled()

  const draft = await prisma.stepDefinitionDraft.findFirstOrThrow({ orderBy: { createdAt: 'desc' } })
  const file = path.resolve('.appraise/step-definitions/drafts', draft.id, 'handler.ts')
  await writeFile(file, handler("shown.replace('$', '')"))
  await expect(page.getByText('Your last save there is shown here.')).toBeVisible()
  await expect(page.locator('.view-lines')).toContainText("shown.replace('$', '')")
  await expect(review).toBeDisabled()

  await page.reload()
  await attempt.click()
  await expect(page.getByText('Tried and passed')).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Edit here instead' }).click()
  await expect(page.getByRole('button', { name: 'Open in VS Code' })).toBeVisible()
  await expect(review).toBeEnabled()
})

async function changeRunPreferences(page: Page, browser: 'WEBKIT' | 'FIREFOX', environmentId: string) {
  await page.goto('/settings/project?project=' + seededIds.targetProject)
  const project = page.getByRole('form', { name: 'Defaults for E2E AppraiseJS' })
  await project.locator('summary').filter({ hasText: 'Execution' }).first().click()
  await project.getByLabel('Browser').selectOption(browser)
  await project.getByLabel('Run naming convention').fill('Scheduled {project}')
  await project.getByLabel('Test selection').selectOption('testSuites')
  await project.locator('summary').filter({ hasText: 'Project environments' }).click()
  await project.getByLabel('Default environment').selectOption(environmentId)
  await project.getByRole('button', { name: 'Save project defaults' }).click()
  await expect(project.getByRole('status')).toHaveText('Defaults saved.')
}

// Keep this one last: a run it leaves behind can't be cleared before another test.
test('a custom action is tried on a real page, published and used in a test run', async ({ page }) => {
  test.setTimeout(150_000)
  page.setDefaultTimeout(20_000)
  await startFromBlank(page)
  await page.getByLabel('Function name').fill('checkProductPrice')
  await page.getByLabel('Description', { exact: true }).fill('Check a product price.')
  await page.getByRole('button', { name: 'Add parameter' }).click()
  await page.getByLabel('Parameter 1 name').fill('product')
  await page.getByRole('button', { name: 'Add parameter' }).click()
  await page.getByLabel('Parameter 2 name').fill('price')
  await page.getByRole('combobox', { name: 'Type of price' }).click()
  await page.getByRole('option', { name: 'number', exact: true }).click()
  await expect(page.getByText('checkProductPrice(input: { product: string, price: number }): void')).toBeVisible()
  await writeCode(page, handler('shown'))
  const example = page.getByRole('group', { name: 'Example 1' })
  await example.getByLabel('product').fill('Desk lamp')
  await example.getByLabel('price').fill('42')
  await page.getByLabel('Page to open first').fill('/products')
  await page.getByRole('button', { name: 'Try it', exact: true }).click()

  const result = page.getByRole('region', { name: 'Result of Example 1' })
  await expect(result.getByRole('heading')).toHaveText('Example 1 failed on line 7', { timeout: 30_000 })
  await expect(result).toContainText('Expected: 42')
  await expect(result.getByRole('img', { name: 'The page after Example 1' })).toBeVisible()
  const review = page.getByRole('button', { name: 'Review and publish' })
  await expect(review).toBeDisabled()

  await writeCode(page, handler("shown.replace('$', '')"))
  await page.getByRole('button', { name: 'Try it', exact: true }).click()
  await expect(page.getByText('Tried and passed')).toBeVisible({ timeout: 30_000 })

  await review.click()
  await page.getByRole('checkbox', { name: 'I’ve read the code' }).click()
  await page.getByRole('button', { name: 'Publish', exact: true }).click()
  await expect(page).toHaveURL(/\/published\?/)

  await page.goto('/test-cases/create')
  await fillTestCaseDetails(page, 'Lamp price')
  await addStepDefinitionToFlow(page)
  await selectStepDefinitionForFlow(page, 'checkProductPrice')
  await page.getByRole('textbox', { name: 'product' }).fill('Desk lamp')
  await page.getByLabel('price', { exact: true }).fill('42')
  await page.getByRole('button', { name: 'Save step' }).dispatchEvent('click')
  await expect(page.getByRole('button', { name: 'Remove checkProductPrice' })).toBeVisible()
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

  const staging = await prisma.environment.create({
    data: { targetProjectId: seededIds.targetProject, name: 'Staging', baseUrl: 'http://127.0.0.1:9120' },
  })
  await changeRunPreferences(page, 'WEBKIT', staging.id)
  await page.goto('/test-runs/create')
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Scheduled E2E AppraiseJS')
  await expect(page.getByLabel('Browser Engine')).toHaveText('WebKit')
  await expect(page.getByLabel('Environment', { exact: true })).toHaveText('Staging')
  await expect(page.getByRole('radio', { name: 'By Test Suites' })).toBeChecked()
  await page.getByRole('radio', { name: 'By Tags' }).click()
  await page.getByLabel('Browser Engine').click()
  await page.getByRole('option', { name: 'Chromium' }).click()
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
      include: { testCases: true, tags: true },
    })
  await expect.poll(async () => (await findRun())?.status, { timeout: 60_000 }).toBe('COMPLETED')
  const run = (await findRun())!
  expect(run).toMatchObject({
    name: 'Price run',
    environmentId: seededIds.environment,
    browserEngine: 'CHROMIUM',
    testWorkersCount: 1,
    tags: [{ name: 'Price check' }],
  })
  await changeRunPreferences(page, 'FIREFOX', staging.id)
  expect(await findRun()).toEqual(run)
  expect(
    await prisma.qualityJourneyExecutionConsent.count({ where: { targetProjectId: seededIds.targetProject } }),
  ).toBe(0)
  const log = await prisma.testRunLog.findFirst({ where: { testRunId: run.runId } })
  expect(
    run.testCases.map(item => item.result),
    log?.logs,
  ).toEqual(['PASSED'])
})
