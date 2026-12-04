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

  test('create test run form loads selections without starting execution', async ({ page }) => {
    await page.goto('/test-runs/create')
    await expectPageHeading(page, 'Create Test Run')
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
    await expectPageHeading(page, 'Failing Test Cases Report')
    await expect(page.getByText('E2E seeded login works', { exact: true }).first()).toBeVisible()

    await page.goto('/reports/test-cases?filter=flaky')
    await expect(page.getByText('E2E seeded login works', { exact: true }).first()).toBeVisible()

    await page.goto('/reports/test-suites?filter=notExecutedRecently')
    await expectPageHeading(page, 'Test Suites Report')
    await expect(page.getByText('E2E Auth Suite', { exact: true }).first()).toBeVisible()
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
    const review = page.getByRole('region', { name: 'Case deletion review' })
    await expect(review).toContainText(title)
    await prisma.$transaction(tx =>
      renameTestCaseTitleInTransaction(tx, {
        targetProjectId: projectId,
        testCaseId: scenario.id,
        expectedTitle: title,
        nextTitle: changedTitle,
      }),
    )
    const remove = review.getByRole('button', { name: 'Delete these cases' })
    const keep = review.getByRole('button', { name: 'Keep these cases' })
    await remove.press('Enter')
    await expect(review.getByRole('alert')).toContainText('The reviewed test cases changed')
    expect((await prisma.testCase.findUniqueOrThrow({ where: { id: scenario.id } })).title).toBe(changedTitle)
    expect(await prisma.testRun.count({ where: { targetProjectId: projectId } })).toBe(priorRunCount)
    await expect(remove).toBeDisabled()
    await expect(keep).toBeEnabled()
    await keep.press('Enter')
    await expect(review.getByRole('status')).toHaveText('These cases were kept.')
    await page.reload()
    await expect(review.getByRole('status')).toHaveText('These cases were kept.')
    const scenarioUrl = `/test-cases/${scenario.id}?project=${projectId}`
    await page.goto(`/authoring?project=${projectId}`)
    const link = page.getByRole('link', { name: changedTitle, exact: true })
    await expect(link).toHaveAttribute('href', expect.stringContaining(scenarioUrl))
    await link.press('Enter')
    await expect(page.getByRole('main').getByText(changedTitle).first()).toBeVisible()
  })
})
