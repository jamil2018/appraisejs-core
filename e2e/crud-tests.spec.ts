import { test, expect } from '@playwright/test'

import {
  disconnectPrisma,
  findModuleByName,
  resetGuardedAuthoringE2eData,
  seedCoreData,
  seededIds,
} from './helpers/test-data'
import { createTestCaseWithSeededStep, createTestSuite } from './helpers/forms'
import { expectPageHeading, saveForm } from './helpers/ui'
import { deleteRowByName, editRowByName, expectRowHidden } from './helpers/table'
import { selectFilterTags, selectTestSuites } from './helpers/forms'

test.describe('Test hierarchy CRUD @crud', () => {
  test.beforeEach(async ({ page }) => {
    await resetGuardedAuthoringE2eData(page)
    await seedCoreData(true)
  })

  test.afterAll(async () => {
    await disconnectPrisma()
  })

  test('test suite create edit and delete assign seeded cases', async ({ page }) => {
    const suiteName = 'E2E UI Suite'
    const editedSuiteName = 'E2E UI Suite Edited'

    await createTestSuite(page, suiteName, 'E2E Auth', 'E2E seeded login works')

    await editRowByName(page, suiteName, 'Search test suites')
    await page.getByPlaceholder('Enter name for your test suite').fill(editedSuiteName)
    await saveForm(page)
    await expect(page.getByRole('row', { name: new RegExp(editedSuiteName) })).toBeVisible()

    await deleteRowByName(page, editedSuiteName, 'Search test suites')
    await page.reload()
    await expectRowHidden(page, editedSuiteName, 'Search test suites')
  })

  test('test case create modify preview and delete', async ({ page }) => {
    const caseTitle = 'E2E UI Auth Case'

    await createTestCaseWithSeededStep(page, caseTitle)

    await page.goto(`/test-cases/modify/${seededIds.testCase}`)
    await expectPageHeading(page, 'Modify Test Scenario')
    await page.getByRole('textbox', { name: 'Title' }).fill('E2E seeded login works updated')
    await page.getByRole('button', { name: /Continue/ }).click()
    await page.getByRole('button', { name: 'Show test scenario preview' }).click()
    await expect(page.getByText('Test Scenario(Preview)')).toBeVisible()

    await page.goto('/test-cases')
    await deleteRowByName(page, caseTitle, 'Search test scenarios')
    await page.reload()
    await expectRowHidden(page, caseTitle, 'Search test scenarios')
  })

  test('create test case from template lands on modify with prefilled flow', async ({ page }) => {
    await page.goto('/test-cases/create-from-template')
    await expectPageHeading(page, 'Create Test Scenario From Template')
    await page.getByLabel('Scenario Template').click()
    await page.getByRole('option', { name: 'E2E Login Template' }).click()
    await page.getByRole('button', { name: /Continue/ }).click()
    await page.getByRole('textbox', { name: 'Title' }).fill('E2E From Template Case')
    await selectTestSuites(page, 'E2E Auth Suite')
    await selectFilterTags(page, 'E2E Smoke')
    await page.getByRole('button', { name: /Continue/ }).click()
    await expect(page.getByText('Test Scenario Flow', { exact: true }).first()).toBeVisible()
    await page.getByRole('button', { name: 'Save test scenario' }).click()
    await expect.poll(() => new URL(page.url()).pathname).toBe('/test-cases')
    await expect(page.getByText('E2E From Template Case', { exact: true }).first()).toBeVisible()
  })

  test('secondary module suite seed is visible for assignment coverage', async ({ page }) => {
    await page.goto('/test-suites')
    await expect(page.getByRole('row', { name: /E2E Secondary Suite/ })).toBeVisible()

    const secondModule = await findModuleByName('E2E Secondary')
    expect(secondModule).not.toBeNull()
  })
})
