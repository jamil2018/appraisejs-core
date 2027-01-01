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

async function writeCode(page: Page, source: string) {
  await page.getByRole('tab', { name: 'Code' }).click()
  await page.locator('.view-lines').click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.insertText(source)
}

// The server finds a stand-in for VS Code (e2e/fixtures/editors), and this test saves the file as VS Code would.
test('code saved in VS Code comes back to the draft and has to pass again', async ({ page }) => {
  test.skip(process.platform === 'win32', 'The stand-in is a shell script.')
  test.setTimeout(90_000)
  await page.goto('/actions/create')
  await page.getByRole('button', { name: 'Code', exact: true }).click()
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
  await page.goto('/settings?project=' + seededIds.targetProject)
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
  await page.goto('/actions/create')
  await page.getByRole('button', { name: 'Code', exact: true }).click()
  await page.getByLabel('Action name').fill('Check a product price')
  await page.getByRole('tab', { name: 'Sentence and inputs' }).click()
  await page.getByLabel('How it reads in a test').fill('the price of {product} should be {price}')
  await page.getByRole('combobox', { name: 'Type of price' }).click()
  await page.getByRole('option', { name: 'Number' }).click()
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
