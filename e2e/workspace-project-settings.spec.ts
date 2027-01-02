import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import prisma from '../src/config/db-config'
import { ROOT_MODULE_UUID } from '../src/constants/form-opts/module-form-opts'
import { createModule } from '../src/services/module/module-service'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'
import { disconnectPrisma, resetGuardedAuthoringE2eData, seedCoreData, seededIds } from './helpers/test-data'

test.afterAll(disconnectPrisma)

test('opens scoped environments and changes to the Dashboard for the selected project', async ({ page }) => {
  await resetGuardedAuthoringE2eData(page)
  await seedCoreData(true)
  const projectA = seededIds.targetProject
  const projectB = randomUUID()
  await createTargetProjectFixture(prisma, {
    id: projectB,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: 'e2e-workspace-settings:' + projectB,
    fingerprint: projectB,
    displayName: 'Other settings project',
  })
  await prisma.environment.create({
    data: { targetProjectId: projectB, name: 'Second project only', baseUrl: 'http://127.0.0.1:9' },
  })
  const temporaryModule = await createModule({ name: 'Temporary module', parentId: ROOT_MODULE_UUID }, projectA)

  await page.goto('/conversations/new?project=' + projectA)
  await page.getByRole('link', { name: 'Workspace', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Start a Quality Journey' })).toHaveAttribute(
    'href',
    '/quality-journeys/new?project=' + projectA,
  )
  await page.getByRole('button', { name: 'Temporary module', exact: true }).focus()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'New submodule under Temporary module' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Edit module Temporary module' })).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  const confirm = page.getByRole('dialog', { name: 'Delete module' })
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(confirm).toBeHidden()
  await expect(page.getByRole('button', { name: 'Temporary module', exact: true })).toHaveCount(0)
  await expect.poll(() => prisma.module.findFirst({ where: { id: temporaryModule.id, archivedAt: null } })).toBeNull()

  const moduleScope = '?module=' + seededIds.module + '&project=' + projectA
  await page.goto('/reports' + moduleScope)
  const reportRow = page.getByRole('row').filter({ hasText: 'E2E Completed Run' })
  await reportRow.getByRole('link', { name: 'View', exact: true }).click()
  await expect(page).toHaveURL('/reports/' + seededIds.report + moduleScope)
  await expect(page.getByRole('heading', { name: 'Test Run Report: E2E Completed Run' })).toBeVisible()
  const configuration = page.locator('summary').filter({ hasText: /^Run configuration$/ })
  await expect(page.getByText('Environment Base URL', { exact: true })).toBeHidden()
  await configuration.press('Enter')
  await expect(page.getByText('Environment Base URL', { exact: true })).toBeVisible()
  await configuration.press('Enter')
  await expect(page.getByText('Environment Base URL', { exact: true })).toBeHidden()
  await page.getByRole('link', { name: 'View run diagnostics' }).click()
  await expect(page).toHaveURL('/test-runs/' + seededIds.testRun + moduleScope)
  await page.getByRole('link', { name: 'Back to module runs' }).click()
  await expect(page).toHaveURL('/test-runs' + moduleScope)
  await page.goto('/dashboard?project=' + projectA)

  await page.getByRole('button', { name: /^Active project: .+/ }).click()
  await page.getByRole('button', { name: 'Project settings for Other settings project' }).click()
  const inactiveSettings = page.getByRole('dialog', { name: 'Settings for Other settings project' })
  await inactiveSettings.getByLabel('Description (optional)').fill('Edited without switching projects')
  await inactiveSettings.getByRole('button', { name: 'Save changes' }).click()
  await expect(page).toHaveURL('/dashboard?project=' + projectA)
  await expect
    .poll(async () => (await prisma.targetProject.findUniqueOrThrow({ where: { id: projectB } })).description)
    .toBe('Edited without switching projects')

  await page.getByRole('button', { name: /^Active project: .+/ }).click()
  await page.getByRole('option', { name: 'Other settings project', exact: true }).click()
  await expect(page).toHaveURL('/dashboard?project=' + projectB)
  await page.reload()
  await expect(page.getByText('Review recent execution and quality work for Other settings project.')).toBeVisible()
  await page.getByRole('button', { name: /^Active project:/ }).click()
  await page.getByRole('button', { name: 'Project settings for Other settings project' }).click()
  const settings = page.getByRole('dialog', { name: 'Settings for Other settings project' })
  await settings.getByRole('link', { name: 'Environments', exact: true }).click()
  await expect(page).toHaveURL('/environments?project=' + projectB)
  await expect(page.getByText('Second project only', { exact: true })).toBeVisible()

  const sections = page.getByRole('navigation', { name: 'Section navigation' })
  await expect(sections.getByRole('link', { name: 'Environments' })).toHaveAttribute('aria-current', 'page')
  await page.goto('/settings/environments?project=' + projectA)
  await expect(page).toHaveURL('/environments?project=' + projectA)
  await expect(page.getByText('Second project only', { exact: true })).toHaveCount(0)
  const search = page.getByRole('searchbox', { name: 'Search environments' })
  await search.fill('E2E Local')
  await page.getByRole('checkbox', { name: 'Select E2E Local', exact: true }).check()
  const bulkDelete = page.getByRole('button', { name: 'Delete selected environments' })
  await expect(bulkDelete).toBeVisible()
  await page.getByRole('button', { name: /^Active project:/ }).click()
  await page.getByRole('menuitem', { name: 'Other settings project', exact: true }).click()
  await expect(page).toHaveURL('/environments?project=' + projectB)
  await expect(page.getByText('Second project only', { exact: true })).toBeVisible()
  await expect(search).toHaveValue('')
  await expect(bulkDelete).toHaveCount(0)

  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/authoring?project=' + projectA + '&create=scenario')
  const scenarioForm = page.getByRole('region', { name: 'New scenario', exact: true })
  const suitePicker = scenarioForm.getByRole('combobox', { name: 'Suite', exact: true })
  await expect(suitePicker).toHaveAttribute('data-slot', 'select-trigger')
  await suitePicker.press('Enter')
  await page.getByRole('option', { name: 'Create a suite', exact: true }).click()
  const modulePicker = scenarioForm.getByRole('combobox', { name: 'Module for the new suite' })
  await expect(modulePicker).toHaveAttribute('data-slot', 'select-trigger')
  await modulePicker.press('Enter')
  const seededModule = await prisma.module.findUniqueOrThrow({ where: { id: seededIds.module } })
  await expect(page.getByRole('option', { name: seededModule.name, exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(modulePicker).toBeFocused()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

  await page.goto('/collaboration/export-ci/setup?project=' + projectA)
  await page.getByRole('button', { name: 'Open navigation menu' }).click()
  const navigation = page.getByRole('dialog', { name: 'Navigation menu' })
  await navigation.getByRole('button', { name: /^Active project: .+/ }).click()
  await page.getByRole('option', { name: 'Other settings project', exact: true }).click()
  await expect(page).toHaveURL('/collaboration/export-ci?project=' + projectB)

  const returnTo = '/quality-journeys/new?project=' + projectB
  const legacy = await page.request.get(
    '/projects?' + new URLSearchParams({ agentSetup: 'codex', project: projectB, returnTo }),
    { maxRedirects: 0 },
  )
  expect(legacy.status()).toBe(307)
  const destination = new URL(legacy.headers().location, page.url())
  expect(destination.pathname).toBe('/settings/agent-setup')
  expect(destination.searchParams.get('provider')).toBe('CHATGPT')
  expect(destination.searchParams.get('project')).toBe(projectB)
  expect(destination.searchParams.get('returnTo')).toBe(returnTo)
})
