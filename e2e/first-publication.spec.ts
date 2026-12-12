import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import prisma from '../src/config/db-config'

test.afterAll(() => prisma.$disconnect())

test('fresh project saves a suite draft and refuses publication without qualified coverage', async ({
  page,
  context,
  baseURL,
}) => {
  const origin = new URL(baseURL!)
  expect(origin.protocol).toBe('http:')
  expect(origin.hostname).toBe('127.0.0.1')
  const workspace = await mkdtemp(join(tmpdir(), 'appraise-fresh-authoring-'))
  const name = 'Fresh publication review'
  try {
    await context.clearCookies()
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === origin.origin ? route.continue() : route.abort(),
    )
    await page.goto('/projects')
    await page.getByRole('button', { name: 'Register project', exact: true }).click()
    const register = page.getByRole('dialog', { name: 'Register project' })
    await register.getByLabel('Absolute workspace path', { exact: true }).fill(workspace)
    await register.getByLabel('Display name', { exact: true }).fill(name)
    await register.getByRole('button', { name: 'Register project', exact: true }).press('Enter')
    await expect(register).toBeHidden()

    const project = await prisma.targetProject.findFirstOrThrow({ where: { canonicalPath: workspace } })
    const targetProjectId = project.id
    const domains = await prisma.qualityJourneySharedResourceCoverage.findMany({ where: { targetProjectId } })
    expect(domains).toHaveLength(5)
    expect(new Set(domains.map(domain => domain.state))).toEqual(new Set(['UNKNOWN']))

    const authoring = `/authoring?project=${targetProjectId}`
    await page.goto(authoring)
    const main = page.getByRole('main')
    await page.getByRole('button', { name: 'New module', exact: true }).click()
    const createPopup = page.getByRole('dialog', { name: 'New module' })
    await createPopup.getByLabel('Name', { exact: true }).fill('Catalog')
    await createPopup.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('list', { name: 'Catalog', exact: true }).getByRole('link', { name: 'Test suites' }).click()
    await main.getByRole('link', { name: 'New suite' }).click()
    await main.getByPlaceholder('Enter name for your test suite').fill('Smoke')
    await main.getByRole('button', { name: 'Save', exact: true }).click()
    await main.getByRole('link', { name: 'Add scenario to Smoke', exact: true }).click()
    await main.getByLabel('Scenario name').fill('Catalog receipt is visible')
    await main.getByRole('button', { name: 'Save draft', exact: true }).click()
    await expect(main.getByRole('heading', { name: 'Catalog receipt is visible', exact: true })).toBeVisible()
    await page.reload()
    await expect(main.getByText('Draft / Not runnable', { exact: true })).toBeVisible()
    await expect(main.getByRole('button', { name: /save test case|publish|approve|export/i })).toHaveCount(0)

    const suite = await prisma.testSuite.findFirstOrThrow({ where: { targetProjectId, name: 'Smoke' } })
    const drafts = await prisma.authoringScenarioDraft.findMany({ where: { targetProjectId } })
    expect(drafts).toHaveLength(1)
    expect(drafts[0]?.suiteId).toBe(suite.id)
    await page.goto(`/test-runs/create?project=${targetProjectId}`)
    await main.getByRole('radio', { name: 'By Test Suites' }).click()
    await main.getByRole('button', { name: 'Select test suite(s)' }).click()
    const picker = page.getByRole('dialog', { name: 'Select Test Suites' })
    await expect(picker.getByRole('checkbox', { name: 'Select suite Smoke', exact: true })).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(main.getByRole('button', { name: 'Start', exact: true })).toBeDisabled()
    expect(await prisma.testCase.count({ where: { targetProjectId } })).toBe(0)
    expect(await prisma.qualityJourneyExecutionConsent.count({ where: { targetProjectId } })).toBe(0)
    expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(0)
    expect(await prisma.report.count({ where: { targetProjectId } })).toBe(0)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})
