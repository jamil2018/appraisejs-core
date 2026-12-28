import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { selectTestSuites, selectStepDefinitionForFlow } from './forms'
import { ROOT_MODULE_UUID } from '../../src/constants/form-opts/module-form-opts'
import { createModuleInTransaction } from '../../src/services/module/module-service'
import { createTargetProjectFixture } from '../../src/test/migrated-test-database'

// Only the test worker creates projects. The app server uses its normal transaction limits.
const prisma = new PrismaClient({ transactionOptions: { timeout: 30_000 } })
test.afterAll(async () => {
  await prisma.$disconnect()
})

export async function workspace(displayName: string, baseUrl: string, moduleName = 'Free shipping') {
  const id = randomUUID()
  await createTargetProjectFixture(prisma, {
    id,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: 'knowledge:' + id,
    canonicalPath: join(tmpdir(), id),
    displayName,
    fingerprint: id,
  })
  await prisma.environment.create({ data: { targetProjectId: id, name: 'Public', baseUrl } })
  await prisma.$transaction(tx => createModuleInTransaction(tx, { name: moduleName, parentId: ROOT_MODULE_UUID }, id))
  return id
}

export async function send(page: Page, content: string, expected: string) {
  const answers = page.locator('li[data-role="APPRAISE"]')
  const index = await answers.count()
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await composer.fill(content)
  await composer.press('Enter')
  await expect(answers.nth(index)).toContainText(expected, { timeout: 120_000 })
  console.log(content, await answers.nth(index).innerText())
}

export const fresh = (id: string) => '/conversations/new?project=' + id
export const plan = (id: string) => '/quality-journeys/new?project=' + id

export async function authorScenario(
  page: Page,
  id: string,
  title = 'Free shipping at $62 on Grove mobile',
  route = '/explore',
  moduleName = 'Free shipping',
) {
  const suite = 'Mobile journeys'
  await page.goto('/test-suites/create?project=' + id)
  await page.getByPlaceholder('Enter name for your test suite').fill(suite)
  await page.getByRole('combobox', { name: 'Module', exact: true }).click()
  await page.getByRole('option', { name: moduleName, exact: true }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Actions for ' + suite })).toBeVisible()
  await page.goto('/test-cases/create?project=' + id)
  await page.getByRole('textbox', { name: 'Title' }).fill(title)
  await selectTestSuites(page, suite)
  await page.getByRole('button', { name: /Continue/ }).click()
  await selectStepDefinitionForFlow(page, 'Navigate to URL')
  await page.getByRole('textbox', { name: 'url' }).fill(route)
  await page.getByRole('button', { name: 'Save step' }).click()
  await expect(page.getByRole('button', { name: 'Remove Navigate to URL' })).toBeVisible()
  await page.getByRole('button', { name: 'Save test case' }).click()
  await expect.poll(() => new URL(page.url()).pathname, { timeout: 120_000 }).toBe('/test-cases')
  await expect(page.getByText(title, { exact: true }).filter({ visible: true }).first()).toBeVisible()
}

export async function inspect(page: Page) {
  await page.getByRole('button', { name: 'Project memory', exact: true }).click()
  const panel = page.getByRole('dialog', { name: 'Project memory' })
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Browse' })).toBeEnabled()
  await expect(panel.getByRole('alert')).toHaveCount(0)
  return panel
}

export async function observe(
  page: Page,
  id: string,
  origin: string,
  objective = 'Check free shipping. Verify the public Explore heading at ' + origin + '/explore',
  review?: string,
) {
  await page.goto(fresh(id))
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await composer.fill('Test free shipping')
  await composer.press('Enter')
  await page.getByRole('textbox', { name: 'What do you want to validate?' }).fill(objective)
  await page.getByRole('button', { name: 'Start journey', exact: true }).click()
  await expect(page).toHaveURL(/\/quality-journeys\/qjy_[^/?]+\?project=/, { timeout: 240_000 })
  const journeyId = new URL(page.url()).pathname.split('/').at(-1)!

  if (review) {
    const criteria = page.getByRole('region', { name: 'Requirements review' })
    await expect(criteria).toContainText(review, { timeout: 240_000 })
    console.log('Human review', await criteria.innerText())
  }
  await page.getByRole('button', { name: 'Approve criteria' }).click({ timeout: 240_000 })
  await expect(page.getByText(/Product knowledge and evidence/)).toBeVisible({ timeout: 240_000 })
  const verification = await prisma.journeyVerification.findFirstOrThrow({
    where: { targetProjectId: id, journeyId, status: 'VERIFIED' },
  })
  console.log('Owned browser verification', journeyId, verification.id)
  return { journeyId, id: verification.id }
}
