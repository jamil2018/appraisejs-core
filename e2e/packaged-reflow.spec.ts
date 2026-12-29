import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, expect, test as base, type Page } from '@playwright/test'
import prisma from '../src/config/db-config'
import { persistScenarioDraft } from '../src/services/authoring/scenario-draft-service'
import { createTestCaseDraft, renameTestCaseTitleInTransaction } from '../src/services/test-case/test-case-service'
import { disconnectPrisma, resetGuardedAuthoringE2eData, seedCoreData, seededIds } from './helpers/test-data'

const zoom = process.env.APPRAISE_MATRIX_LAYOUT === 'zoom'
let projectId: string
const test = base.extend<{ page: Page }>({
  page: async ({ baseURL }, fulfill) => {
    if (!baseURL) throw new Error('Set the disposable app base URL.')
    const fixture = await mkdtemp(join(tmpdir(), 'appraise-reflow-'))
    const context = await (async () => {
      const chrome = {
        executablePath: process.env.CHROME_BIN,
        chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX !== '1',
      }
      if (!zoom) {
        const browser = await chromium.launch(chrome)
        return browser.newContext({ viewport: { width: 390, height: 844 } })
      }
      return chromium.launchPersistentContext(fixture, {
        channel: 'chromium',
        chromiumSandbox: chrome.chromiumSandbox,
        viewport: null,
        args: ['--window-size=800,950'],
      })
    })()
    try {
      const page = context.pages()[0] ?? (await context.newPage())
      await page.goto(baseURL + '/')
      if (zoom) {
        const before = await page.evaluate(() => ({ width: innerWidth, ratio: devicePixelRatio }))
        await page.goto('chrome://settings/appearance')
        const setting = page.getByRole('combobox', { name: 'Page zoom' })
        await setting.selectOption({ label: '200%' })
        await expect(setting).toHaveValue('2')
        await page.goto(baseURL + '/')
        await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBe(before.ratio * 2)
        await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(before.width * 0.55)
      }
      await test.info().attach('layout', {
        contentType: 'application/json',
        body: JSON.stringify(
          await page.evaluate(() => ({ width: innerWidth, height: innerHeight, ratio: devicePixelRatio })),
        ),
      })
      await fulfill(page)
    } finally {
      await context.close()
      if (!zoom) await context.browser()?.close()
      await rm(fixture, { recursive: true, force: true })
    }
  },
})

test.beforeEach(async ({ page }) => {
  await resetGuardedAuthoringE2eData(page)
  await seedCoreData(true)
  projectId = seededIds.targetProject
})
test.afterAll(disconnectPrisma)

async function withinWidth(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
}

test('keyboard keeps a stale chat deletion and retains the exact renamed case', async ({ page }) => {
  const title = 'Receipt case for narrow review'
  const renamed = 'Renamed receipt case for narrow review'
  const scenario = await createTestCaseDraft(
    { title, description: '', suite: { kind: 'existing', id: seededIds.testSuite } },
    projectId,
  )
  const runCount = await prisma.testRun.count()
  await page.goto(`/conversations/new?project=${projectId}`)
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await composer.fill(`Delete test case "${title}"`)
  await composer.press('Enter')
  const review = page.getByRole('region', { name: 'Test scenario deletion review' })
  await expect(review).toContainText(title)
  await withinWidth(page)
  await prisma.$transaction(tx =>
    renameTestCaseTitleInTransaction(tx, {
      targetProjectId: projectId,
      testCaseId: scenario.id,
      expectedTitle: title,
      nextTitle: renamed,
    }),
  )
  const remove = review.getByRole('button', { name: 'Delete these test scenarios' })
  const keep = review.getByRole('button', { name: 'Keep these test scenarios' })
  await remove.press('Enter')
  await expect(review.getByRole('alert')).toContainText('The reviewed test scenarios changed')
  await expect(remove).toBeDisabled()
  await expect(keep).toBeEnabled()
  await page.keyboard.press('Tab')
  await expect(keep).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(review.getByRole('status')).toHaveText('These test scenarios were kept.')
  await page.reload()
  await expect(review.getByRole('status')).toHaveText('These test scenarios were kept.')
  expect((await prisma.testCase.findUniqueOrThrow({ where: { id: scenario.id } })).title).toBe(renamed)
  expect(await prisma.testRun.count()).toBe(runCount)
})

test('a stale draft editor keeps the newer title and exact suite', async ({ page, baseURL }) => {
  const draft = await persistScenarioDraft({
    kind: 'create',
    projectId,
    requestId: crypto.randomUUID(),
    suite: { kind: 'existing', id: seededIds.testSuite },
    content: { title: 'Original reflow draft', description: '' },
  })
  const edit = `${baseURL}/authoring/drafts/${draft.id}?project=${projectId}`
  await page.goto(edit)
  const title = page.getByRole('textbox', { name: 'Title' })
  await expect(title).toHaveValue('Original reflow draft')
  await withinWidth(page)
  // Commit the competing edit using the same save service as the other editor.
  await persistScenarioDraft({
    kind: 'update',
    projectId,
    draftId: draft.id,
    version: 1,
    content: { title: 'Newer saved reflow draft', description: '' },
  })
  await title.fill('Stale reflow overwrite')
  await page.getByRole('button', { name: 'Save draft' }).press('Enter')
  await expect(page.getByRole('main').getByRole('alert')).toContainText('This draft changed')
  await expect(title).toHaveValue('Stale reflow overwrite')
  const latest = await prisma.authoringScenarioDraft.findUniqueOrThrow({ where: { id: draft.id } })
  expect(latest).toMatchObject({ version: 2, suiteId: seededIds.testSuite })
  expect(JSON.parse(latest.contentJson).title).toBe('Newer saved reflow draft')
  await page.reload()
  await expect(title).toHaveValue('Newer saved reflow draft')
})

test('keyboard returns from the exact scenario and report to the same Authoring filter', async ({ page }) => {
  // The fixed date on the seeded passing result precedes the separate recent failure fixture.
  await prisma.testRun.update({ where: { id: seededIds.testRun }, data: { completedAt: new Date() } })
  await page.goto(`/authoring?project=${projectId}&q=seeded`)
  const main = page.getByRole('main')
  const preview = main.getByRole('complementary', { name: 'Scenario preview' })
  const openPreview = main.getByRole('link', { name: 'Preview E2E seeded login works' })
  await withinWidth(page)
  await openPreview.press('Enter')
  await expect(preview).toBeVisible()
  await preview.getByRole('link', { name: 'Open scenario' }).press('Enter')
  await expect(page).toHaveURL(new RegExp(`/test-cases/${seededIds.testCase}\\?`))
  await main.getByRole('link', { name: 'Back to Authoring' }).press('Enter')
  await expect(main.getByLabel('Search scenarios')).toHaveValue('seeded')
  await expect(preview).toBeVisible()
  const report = preview.getByRole('link', { name: 'Report · Passed', exact: true })
  await expect(report).toBeVisible()
  await report.press('Enter')
  await expect(page).toHaveURL(new RegExp(`/reports/${seededIds.report}\\?`))
  await main.getByRole('link', { name: 'Back to Authoring' }).press('Enter')
  await expect(main.getByLabel('Search scenarios')).toHaveValue('seeded')
  await withinWidth(page)
})
