import { test, expect } from '@playwright/test'

import {
  disconnectPrisma,
  findEnvironmentByName,
  findModuleByName,
  findTagByName,
  resetGuardedAuthoringE2eData,
  seedCoreData,
  seededIds,
} from './helpers/test-data'
import { createLocator, createLocatorGroup, createTemplateTestCase, editEnvironment, editTag } from './helpers/forms'
import { createEnvironment, createModule, createTag, saveForm } from './helpers/ui'
import { confirmDeleteDialog, deleteRowByName, expectRowHidden } from './helpers/table'

test.describe('Configuration CRUD @crud', () => {
  test.beforeEach(async ({ page }) => {
    await resetGuardedAuthoringE2eData(page)
    await seedCoreData(true)
  })

  test.afterAll(async () => {
    await disconnectPrisma()
  })

  test('tag saves trim both fields and reject a duplicate display name', async ({ page }) => {
    const name = 'Release smoke'
    await page.goto('/tags/create')
    await page.getByLabel('Name', { exact: true }).fill('  Release smoke  ')
    await page.getByLabel('Tag Expression', { exact: true }).fill(' @release-smoke ')
    await saveForm(page)
    await expect.poll(() => new URL(page.url()).pathname).toBe('/tags')
    expect(await findTagByName(name)).toMatchObject({ name, tagExpression: '@release-smoke' })

    await page.goto('/tags/create')
    await page.getByLabel('Name', { exact: true }).fill(' Release smoke ')
    await page.getByLabel('Tag Expression', { exact: true }).fill('@different')
    await saveForm(page)
    await expect(page.getByText(/A tag with this name already exists/).first()).toBeVisible()
    await expect(page.getByLabel('Tag Expression', { exact: true })).toHaveValue('@different')
  })

  test('legacy authoring links preserve the explicit project and template', async ({ page }) => {
    const project = seededIds.targetProject
    await page.goto('/template-steps?project=' + project)
    expect(new URL(page.url()).pathname).toBe('/step-definitions')
    expect(new URL(page.url()).searchParams.get('project')).toBe(project)
    await page.goto('/test-cases/create-from-template/generate/' + seededIds.templateTestCase + '?project=' + project)
    const destination = new URL(page.url())
    expect(destination.pathname).toBe('/test-cases/create-from-template')
    expect(destination.searchParams.get('project')).toBe(project)
    expect(destination.searchParams.get('templateTestCaseId')).toBe(seededIds.templateTestCase)
    await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('E2E Login Template')
  })

  test('environment tag and locator entities support create edit and delete', async ({ page }) => {
    const environmentName = 'E2E Config Environment'
    const editedEnvironmentName = 'E2E Config Environment Edited'
    const tagName = 'E2E Config Tag'
    const editedTagName = 'E2E Config Tag Edited'
    const locatorGroupName = 'E2E Config Locator Group'
    const locatorName = 'E2E Config Locator'

    await createEnvironment(page, environmentName)
    const createdEnvironment = await findEnvironmentByName(environmentName)
    expect(createdEnvironment).not.toBeNull()
    await editEnvironment(page, createdEnvironment!.id, editedEnvironmentName)
    await expect(page.getByText(editedEnvironmentName, { exact: true }).first()).toBeVisible()

    await createTag(page, tagName, '@e2e-config')
    const createdTag = await findTagByName(tagName)
    expect(createdTag).not.toBeNull()
    await editTag(page, createdTag!.id, editedTagName, '@e2e-config-edited')
    await expect(page.getByText(editedTagName, { exact: true }).first()).toBeVisible()

    await createLocatorGroup(page, locatorGroupName, 'E2E Auth', '/config-login')
    await createLocator(page, locatorName, 'text=Config button', locatorGroupName)

    await page.goto(`/locators/modify/${seededIds.locator}`)
    await expect(page.getByRole('button', { name: 'Update Locator' })).toBeVisible()
    await page.getByLabel('Locator Name').fill('E2E Sign In Button Edited')
    await page.getByRole('button', { name: 'Update Locator' }).click()
    await expect.poll(() => new URL(page.url()).pathname).toBe('/locators')
    await expect(page.getByText('E2E Sign In Button Edited', { exact: true }).first()).toBeVisible()

    await deleteRowByName(page, locatorName, 'Search locators')
    await page.reload()
    await expectRowHidden(page, locatorName, 'Search locators')

    await page.goto('/locator-groups')
    await deleteRowByName(page, locatorGroupName, 'Search locator groups')
    await page.reload()
    await expectRowHidden(page, locatorGroupName, 'Search locator groups')

    await page.goto('/tags')
    await deleteRowByName(page, editedTagName, 'Search tags')
    await page.reload()
    await expectRowHidden(page, editedTagName, 'Search tags')

    await page.goto('/settings/environments')
    await page.getByRole('searchbox', { name: 'Search environments' }).fill(editedEnvironmentName)
    await page
      .getByRole('article')
      .filter({ has: page.getByRole('heading', { name: editedEnvironmentName, exact: true }) })
      .getByRole('button', { name: `Actions for ${editedEnvironmentName}`, exact: true })
      .click()
    await confirmDeleteDialog(page)
    await page.reload()
    await page.getByRole('searchbox', { name: 'Search environments' }).fill(editedEnvironmentName)
    await expect(page.getByText(editedEnvironmentName, { exact: true })).toHaveCount(0)
  })

  test('template test cases support create and delete', async ({ page }) => {
    const templateCaseName = 'E2E Config Template Case'

    await createTemplateTestCase(page, templateCaseName)

    await page.goto('/template-test-cases')
    await deleteRowByName(page, templateCaseName, 'Search scenario templates')
    await page.reload()
    await expectRowHidden(page, templateCaseName, 'Search scenario templates')
  })

  test('module create edit delete remains available for configuration flows', async ({ page }) => {
    const moduleName = 'E2E Config Module'
    const editedModuleName = 'E2E Config Module Edited'

    await createModule(page, moduleName)
    const createdModule = await findModuleByName(moduleName)
    expect(createdModule).not.toBeNull()

    await page.goto(`/modules/modify/${createdModule?.id}`)
    await page.getByLabel('Name').fill(editedModuleName)
    await saveForm(page)
    await expect(page.getByText(editedModuleName, { exact: true }).first()).toBeVisible()

    await deleteRowByName(page, editedModuleName, 'Search modules')
    await page.reload()
    await expectRowHidden(page, editedModuleName, 'Search modules')
  })
})
