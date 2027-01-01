import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { expect, test } from '@playwright/test'

import { builtInStepDefinitions, computeStepReferenceHash } from '../packages/cucumber-runtime/src/step-definitions'
import prisma from '../src/config/db-config'
import { hashQualityJourneyExecutionValue as hash } from '../src/lib/quality-journey'
import { createQualityJourney } from '../src/services/coordinator/quality-journey-service'
import { StepDefinitionRegistryService } from '../src/services/step-definition/step-definition-registry-service'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'

test('Create run offers and runs suites that a Journey has locked', async ({ page, context, baseURL }) => {
  test.setTimeout(120_000)
  const site = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html')
    response.end('<title>Store</title><h1>Welcome</h1>')
  })
  site.listen(0, '127.0.0.1')
  await once(site, 'listening')
  try {
    const address = site.address()
    if (!address || typeof address === 'string') throw new Error('Missing local test site')
    const targetProjectId = randomUUID()
    await createTargetProjectFixture(prisma, {
      id: targetProjectId,
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: `e2e:${targetProjectId}`,
      displayName: 'Locked suites',
      fingerprint: hash(targetProjectId),
    })
    await prisma.environment.create({
      data: { name: 'Store site', baseUrl: `http://127.0.0.1:${address.port}`, targetProjectId },
    })
    await createQualityJourney({
      targetProjectId,
      idempotencyKey: randomUUID(),
      requirement: { objective: 'Browse the store.' },
    })
    // A Journey saves its suites and scenarios without identifier tags.
    const goto = builtInStepDefinitions.find(item => item.identity.id === 'browser.navigation.goto')!
    await new StepDefinitionRegistryService(prisma).registerBuiltIn(goto, 'e2e-locked-suites')
    const invocation = {
      step: { id: goto.identity.id, version: goto.identity.version, definitionHash: computeStepReferenceHash(goto) },
      inputs: { url: '/' },
    }
    const suite = await prisma.testSuite.create({
      data: {
        name: 'Browse the store',
        targetProject: { connect: { id: targetProjectId } },
        module: { create: { name: 'Store', targetProjectId } },
      },
    })
    await prisma.testCase.create({
      data: {
        title: 'Home page opens',
        description: '',
        targetProjectId,
        TestSuite: { connect: { id: suite.id } },
        steps: {
          create: {
            order: 1,
            label: 'Open the home page',
            gherkinStep: 'Given the user opens the home page',
            icon: 'NAVIGATION',
            invocationJson: JSON.stringify(invocation),
          },
        },
      },
    })

    await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
    await page.goto(`/test-suites?project=${targetProjectId}`)
    // Runs work without an identifier tag, so the list reads like that of any suite without filter tags.
    const suiteRow = page.getByRole('row', { name: 'Browse the store' })
    await expect(suiteRow.getByRole('cell', { name: '-', exact: true })).toBeVisible()

    await page.goto(`/test-runs/create?project=${targetProjectId}`)
    await page.getByLabel('Name', { exact: true }).fill('Locked suite run')
    await page.getByRole('radio', { name: 'By Test Suites' }).click()
    await page.getByRole('button', { name: 'Select test suite(s)' }).click()
    const dialog = page.getByRole('dialog', { name: 'Select Test Suites' })
    // The picker grows as it opens, so a click aimed too early can land beside the box.
    const box = dialog.getByRole('checkbox', { name: 'Select suite Browse the store', exact: true })
    await expect(() => box.check({ timeout: 2_000 })).toPass({ timeout: 15_000 })
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByLabel('Environment', { exact: true }).click()
    await page.getByRole('option', { name: 'Store site', exact: true }).click()
    await page.getByRole('button', { name: 'Start', exact: true }).click()
    await expect(page).toHaveURL(/\/test-runs\/(?!create)[^/]+/)
    await expect
      .poll(async () => (await prisma.testRun.findFirst({ where: { targetProjectId } }))?.result, { timeout: 60_000 })
      .toBe('PASSED')
    expect(await prisma.testSuite.findUniqueOrThrow({ where: { id: suite.id }, include: { tags: true } })).toEqual({
      ...suite,
      tags: [],
    })
  } finally {
    site.close()
  }
})
