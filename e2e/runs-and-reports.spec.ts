import { test, expect } from '@playwright/test'
import prisma from '../src/config/db-config'
import { createTestCaseDraft, renameTestCaseTitleInTransaction } from '../src/services/test-case/test-case-service'

import {
  disconnectPrisma,
  findTestRunById,
  resetGuardedAuthoringE2eData,
  seedCoreData,
  seededIds,
} from './helpers/test-data'
import { expectPageHeading } from './helpers/ui'

test.describe('Runs and reports @runs', () => {
  test.beforeEach(async ({ page }) => {
    await resetGuardedAuthoringE2eData(page)
    await seedCoreData(true)
  })

  test.afterAll(async () => {
    await disconnectPrisma()
  })

  test('test runs list shows seeded variants and recent failed filter', async ({ page }) => {
    await page.goto('/test-runs')
    await expectPageHeading(page, 'Test Runs')
    await expect(page.getByText('E2E Completed Run', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('E2E Failed Run', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('E2E Queued Run', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('E2E Running Run', { exact: true }).first()).toBeVisible()

    const runningRow = page.getByRole('row').filter({ hasText: 'E2E Running Run' })
    for (const width of [390, 844, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      const statusInName = runningRow
        .getByRole('cell', { name: /E2E Running Run/ })
        .getByText('Running', { exact: true })
      const statusColumn = runningRow.getByRole('cell', { name: 'Running', exact: true })
      // Phones scroll the Status column out of view, so the name cell repeats it there.
      await expect(statusInName).toBeVisible({ visible: width === 390 })
      if (width !== 390) await expect(statusColumn).toBeInViewport({ ratio: 1 })
    }

    await page.goto('/test-runs?filter=recentFailed')
    await expect(page.getByText('E2E Failed Run', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('E2E Completed Run', { exact: true }).first()).toBeHidden()
  })

  test('test run detail shows status and report navigation', async ({ page }) => {
    await page.context().clearCookies({ name: 'appraise-active-project' })
    await page.goto(`/test-runs?project=${seededIds.targetProject}`)
    const actions = page.getByRole('button', { name: 'Actions for E2E Completed Run' })
    await actions.press('Enter')
    await expect(page.getByRole('menuitem', { name: 'View' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(actions).toBeFocused()
    await actions.press('Enter')
    await page.getByRole('menuitem', { name: 'View' }).press('Enter')
    await expect(page).toHaveURL(`/test-runs/${seededIds.testRun}?project=${seededIds.targetProject}`)
    await expectPageHeading(page, 'Test Run Details')
    await expect(page.getByText('E2E Completed Run').first()).toBeVisible()
    await expect(page.getByText('Environment record · E2E Local', { exact: true })).toBeVisible()
    await expect(page.getByText('No recorded attempt', { exact: true })).toBeVisible()
    const cockpit = page.getByRole('region', { name: 'Run cockpit' })
    await expect(cockpit.getByText('1 of 1 tests finished')).toBeVisible()
    await expect(cockpit.getByText('E2E seeded login works').first()).toBeVisible()

    await page.getByRole('link', { name: /View Report/ }).press('Enter')
    await expectPageHeading(page, /Test Run Report:/)
    await expect(page.getByText('Total Tests')).toBeVisible()
    const result = page.getByRole('row', { name: /E2E seeded login works/ })
    await expect(result.getByRole('cell', { name: '1 ms', exact: true })).toBeVisible()
  })

  test('keeps the log heading clear of Close on narrow screens', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await page.goto(`/reports/${seededIds.report}?project=${seededIds.targetProject}`)
    const trigger = page.getByRole('button', { name: 'View Logs', exact: true })
    await trigger.click()
    const dialog = page.getByRole('dialog')
    const title = dialog.getByRole('heading', { name: /E2E seeded login works/ })
    const close = dialog.getByRole('button', { name: 'Close', exact: true })
    await expect(title).toBeVisible()
    await expect(close).toBeInViewport()
    await expect
      .poll(async () => {
        const [heading, button] = await Promise.all([title.boundingBox(), close.boundingBox()])
        return heading && button ? button.x - (heading.x + heading.width) : -1
      })
      .toBeGreaterThanOrEqual(4)
    await close.click()
    await expect(trigger).toBeFocused()
  })

  test('create test run form loads selections without starting execution', async ({ page }) => {
    await page.goto('/test-runs/create')
    await expectPageHeading(page, 'Create run')
    await page.getByLabel('Name').fill('E2E Draft Run')
    await page.getByLabel('Environment').click()
    await page.getByRole('option', { name: 'E2E Local' }).click()
    await page.getByRole('combobox', { name: 'Test tags' }).click()
    await page.getByRole('option', { name: 'E2E Smoke' }).click()
    await expect(page.getByRole('button', { name: 'Start' })).toBeVisible()
  })

  test('reports list and metric drill-down pages render seeded data', async ({ page }) => {
    await page.goto('/reports')
    await expectPageHeading(page, 'Reports')
    await expect(page.getByText('E2E Completed Run', { exact: true }).first()).toBeVisible()

    await page.goto('/reports/test-cases?filter=repeatedlyFailing')
    await expectPageHeading(page, 'Failing Test Scenarios Report')
    await expect(page.getByText('E2E seeded login works', { exact: true }).first()).toBeVisible()

    await page.goto('/reports/test-cases?filter=flaky')
    await expect(page.getByText('E2E seeded login works', { exact: true }).first()).toBeVisible()

    await page.goto('/reports/test-suites?filter=notExecutedRecently')
    await expectPageHeading(page, 'Test Suites Report')
    await expect(page.getByText('E2E Auth Suite', { exact: true }).first()).toBeVisible()
  })

  for (const kind of ['case', 'suite'] as const) {
    test(`bulk deletion from metrics removes only the selected test ${kind} after reload`, async ({ page }) => {
      const isCase = kind === 'case'
      if (isCase) {
        await prisma.testCaseMetrics.create({
          data: { targetProjectId: seededIds.targetProject, testCaseId: seededIds.secondTestCase, isFlaky: true },
        })
      }
      const report = isCase ? 'test-cases?filter=flaky' : 'test-suites?filter=notExecutedRecently'
      const selected = isCase ? 'E2E secondary case' : 'E2E Secondary Suite'
      const survivor = isCase ? 'E2E seeded login works' : 'E2E Auth Suite'
      await page.goto(`/reports/${report}&project=${seededIds.targetProject}`)
      const checkbox = page.getByRole('checkbox', { name: `Select ${selected}` })
      await checkbox.check()
      await page.getByRole('button', { name: 'Delete selected item(s)' }).click()
      const dialog = page.getByRole('dialog', { name: 'Delete Item', exact: true })
      await expect(dialog).toContainText(`Delete the selected test ${isCase ? 'scenario' : kind}s from this project?`)
      await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
      await expect(dialog).toBeHidden()
      const deleted = isCase
        ? await prisma.testCase.findUnique({ where: { id: seededIds.secondTestCase } })
        : await prisma.testSuite.findUnique({ where: { id: seededIds.secondTestSuite } })
      expect(deleted).toBeNull()
      await page.reload()
      await expect(page.getByRole('checkbox', { name: `Select ${survivor}` })).toBeVisible()
      await expect(checkbox).toHaveCount(0)
    })
  }

  test('a stale bulk selection leaves the other environment intact after reload', async ({ page, context }) => {
    const targetProjectId = seededIds.targetProject
    const destination = '/settings/environments?project=' + targetProjectId
    for (const name of ['Alpine', 'Coast']) {
      await prisma.environment.create({ data: { targetProjectId, name, baseUrl: 'http://127.0.0.1:44670' } })
    }
    const second = await context.newPage()
    await page.goto(destination)
    await page.getByRole('checkbox', { name: 'Select Alpine', exact: true }).check()
    await page.getByRole('checkbox', { name: 'Select Coast', exact: true }).check()
    await page.getByRole('button', { name: 'Delete selected environments' }).click()
    await second.goto(destination)
    await second.getByRole('checkbox', { name: 'Select Coast', exact: true }).check()
    await second.getByRole('button', { name: 'Delete selected environments' }).click()
    await second.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(second.getByRole('checkbox', { name: 'Select Coast', exact: true })).toHaveCount(0)
    await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(page.getByText(/The environment selection has changed/).first()).toBeVisible()
    await page.reload()
    await expect(page.getByRole('checkbox', { name: 'Select Alpine', exact: true })).toBeVisible()
    await expect(page.getByRole('checkbox', { name: 'Select Coast', exact: true })).toHaveCount(0)
  })

  test('interrupted logs show reconnecting and resume after reopening', async ({ page }) => {
    const runId = seededIds.runningTestRunRunId
    let streams = 0
    await page.route(`**/api/test-runs/${runId}/logs**`, async route => {
      if (route.request().headers().accept !== 'text/event-stream') return route.continue()
      expect(new URL(route.request().url()).searchParams.get('targetProjectId')).toBe(seededIds.targetProject)
      streams++
      await route.fulfill({
        contentType: 'text/event-stream',
        body: `retry: 2000\nevent: log\ndata: {"type":"stdout","message":"Segment ${streams}"}\n\n`,
      })
    })
    await page.goto(`/test-runs/${seededIds.runningTestRun}?project=${seededIds.targetProject}`)
    const panel = page.locator('#test-run-logs')
    await expect(panel.getByText('Segment 1')).toBeVisible()
    await expect(panel.getByText('Reconnecting...', { exact: true })).toBeVisible()
    await expect(panel.getByText('Segment 2')).toBeVisible()
    await expect(panel.getByText('Segment 1')).toBeVisible()
    await expect(panel.getByText('Log stream ended')).toHaveCount(0)
    const toggle = panel.getByText('Technical logs')
    await toggle.click()
    await expect(panel.getByText('Run logs')).toBeHidden()
    const next = streams + 1
    await toggle.click()
    await expect(panel.getByText(`Segment ${next}`, { exact: true })).toBeVisible()
  })

  test('cancel run updates seeded running run status', async ({ page }) => {
    await page.goto(`/test-runs/${seededIds.runningTestRun}`)
    await expectPageHeading(page, 'Test Run Details')
    await page.getByRole('button', { name: /Cancel Run/i }).click()

    await expect
      .poll(async () => {
        const run = await findTestRunById(seededIds.runningTestRun)
        return run?.status
      })
      .toMatch(/CANCELLED|CANCELLING/)
  })

  test('a changed case cannot be deleted from an old chat review and can be kept', async ({ page }) => {
    const projectId = seededIds.targetProject
    const title = 'Reviewed keyboard case'
    const changedTitle = 'Renamed keyboard case'
    const scenario = await createTestCaseDraft(
      { title, description: '', suite: { kind: 'existing', id: seededIds.testSuite } },
      projectId,
    )
    const priorRunCount = await prisma.testRun.count({ where: { targetProjectId: projectId } })
    await page.goto(`/conversations/new?project=${projectId}`)
    const message = page.getByRole('textbox', { name: 'Message the assistant' })
    await message.fill(`Delete test case "${title}"`)
    await message.press('Enter')
    const review = page.getByRole('region', { name: 'Test scenario deletion review' })
    await expect(review).toContainText(title)
    await prisma.$transaction(tx =>
      renameTestCaseTitleInTransaction(tx, {
        targetProjectId: projectId,
        testCaseId: scenario.id,
        expectedTitle: title,
        nextTitle: changedTitle,
      }),
    )
    const remove = review.getByRole('button', { name: 'Delete these test scenarios' })
    const keep = review.getByRole('button', { name: 'Keep these test scenarios' })
    await remove.press('Enter')
    await expect(review.getByRole('alert')).toContainText('The reviewed test scenarios changed')
    expect((await prisma.testCase.findUniqueOrThrow({ where: { id: scenario.id } })).title).toBe(changedTitle)
    expect(await prisma.testRun.count({ where: { targetProjectId: projectId } })).toBe(priorRunCount)
    await expect(remove).toBeDisabled()
    await expect(keep).toBeEnabled()
    await keep.press('Enter')
    await expect(review.getByRole('status')).toHaveText('These test scenarios were kept.')
    await page.reload()
    await expect(review.getByRole('status')).toHaveText('These test scenarios were kept.')
    const scenarioUrl = `/test-cases/${scenario.id}?project=${projectId}`
    await page.goto(`/authoring?project=${projectId}`)
    const link = page.getByRole('link', { name: changedTitle, exact: true })
    await expect(link).toHaveAttribute('href', expect.stringContaining(scenarioUrl))
    await link.press('Enter')
    await expect(page.getByRole('main').getByText(changedTitle).first()).toBeVisible()
  })
})
