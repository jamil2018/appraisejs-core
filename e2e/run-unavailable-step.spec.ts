import { expect, test } from '@playwright/test'
import { once } from 'node:events'
import { createServer } from 'node:http'
import prisma from '../src/config/db-config'
import { disconnectPrisma, seedCoreData, seededIds, selectFreshAuthoringProject } from './helpers/test-data'

test.afterAll(disconnectPrisma)

test('Start identifies the unavailable step and leaves the saved scenario unexecuted', async ({ page }) => {
  await selectFreshAuthoringProject(page)
  await seedCoreData(true)
  const targetProjectId = seededIds.targetProject
  let visits = 0
  const site = createServer((_request, response) => {
    visits++
    response.end('Welcome')
  })
  site.listen(0, '127.0.0.1')
  await once(site, 'listening')
  try {
    const address = site.address()
    if (!address || typeof address === 'string') throw new Error('Missing local test site')
    await prisma.environment.update({
      where: { id: seededIds.environment },
      data: { baseUrl: 'http://127.0.0.1:' + address.port },
    })
    const where = { id: seededIds.testCaseStep }
    const saved = await prisma.testCaseStep.findUniqueOrThrow({ where })
    const invocation = JSON.parse(saved.invocationJson)
    invocation.step.id = 'custom.legacy'
    await prisma.testCaseStep.update({ where, data: { invocationJson: JSON.stringify(invocation) } })
    const runCount = () => prisma.testRun.count({ where: { targetProjectId } })
    const before = await runCount()
    await page.goto('/test-runs/create?project=' + targetProjectId)
    await page.getByLabel('Name', { exact: true }).fill('Legacy readiness')
    await page.getByRole('radio', { name: 'By Test Suites' }).click()
    await page.getByRole('button', { name: 'Select test suite(s)' }).click()
    const dialog = page.getByRole('dialog', { name: 'Select Test Suites' })
    await dialog.getByRole('checkbox', { name: 'Select suite E2E Auth Suite', exact: true }).click()
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByLabel('Environment', { exact: true }).click()
    await page.getByRole('option', { name: 'E2E Local', exact: true }).click()
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    await expect(
      page
        .getByText(
          'Step 1 in “E2E seeded login works” is no longer available. Replace the step and save the scenario, or exclude this scenario from the run.',
          { exact: true },
        )
        .first(),
    ).toBeVisible()
    await page.reload()
    expect(await runCount()).toBe(before)
    expect(visits).toBe(0)
  } finally {
    site.close()
  }
})
