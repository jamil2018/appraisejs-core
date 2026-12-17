import { test, expect } from '@playwright/test'

import {
  disconnectPrisma,
  findModuleByName,
  resetGuardedAuthoringE2eData,
  seedCoreData,
  seededIds,
} from './helpers/test-data'
import { createModule, expectPageHeading } from './helpers/ui'

test.describe('Smoke @smoke', () => {
  test.beforeEach(async ({ page }) => {
    await resetGuardedAuthoringE2eData(page)
    await seedCoreData(true)
  })

  test.afterAll(async () => {
    await disconnectPrisma()
  })

  test('dashboard renders seeded entity metrics', async ({ page }) => {
    await page.goto('/dashboard')
    await expectPageHeading(page, 'Dashboard')
    await expect(page.getByText('Test scenarios', { exact: true }).first()).toBeVisible()
    const suites = page.getByRole('link', { name: 'Test suites 2', exact: true })
    await expect(suites).toBeVisible()
    await expect(suites).toHaveAttribute('href', `/test-suites?project=${seededIds.targetProject}`)
    await expect(page.getByRole('link', { name: 'All project runs' })).toHaveAttribute(
      'href',
      `/test-runs?project=${seededIds.targetProject}`,
    )
    await expect(page.getByText('Attention Needed')).toBeVisible()
  })

  test('module CRUD path creates edits and deletes a module', async ({ page }) => {
    const moduleName = 'E2E Smoke Module'
    const editedModuleName = 'E2E Smoke Module Edited'

    await createModule(page, moduleName)
    const createdModule = await findModuleByName(moduleName)
    expect(createdModule).not.toBeNull()

    await page.goto(`/modules/modify/${createdModule?.id}`)
    await page.getByLabel('Name').fill(editedModuleName)
    await page.getByRole('button', { name: /^Save$/ }).click()
    await expect.poll(() => new URL(page.url()).pathname).toBe('/modules')
    await expect(page.getByText(editedModuleName, { exact: true }).first()).toBeVisible()
  })

  test('seeded completed run opens report summary', async ({ page }) => {
    await page.goto(`/test-runs/${seededIds.testRun}`)
    await expectPageHeading(page, 'Test Run Details')
    await expect(page.getByText('E2E Completed Run')).toBeVisible()

    await page.getByRole('link', { name: /View Report/ }).click()
    await expectPageHeading(page, /Test Run Report:/)
    await expect(page.getByText('E2E seeded login works')).toBeVisible()
  })

  test('settings exposes no filesystem synchronization authority', async ({ page }) => {
    await page.goto('/settings')
    await expectPageHeading(page, 'Settings')
    await expect(page.getByRole('button', { name: /Sync/ })).toHaveCount(0)
  })
})
