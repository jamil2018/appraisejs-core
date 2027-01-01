import { expect, test } from '@playwright/test'
import { builtInStepDefinitions, computeStepReferenceHash } from '../packages/cucumber-runtime/src/step-definitions'
import prisma from '../src/config/db-config'
import { ROOT_MODULE_UUID } from '../src/constants/form-opts/module-form-opts'
import { createModule } from '../src/services/module/module-service'
import { ensureBuiltInStepDefinitionReadiness } from '../src/services/step-definition/built-in-readiness-service'
import { createTestCaseDraft } from '../src/services/test-case/test-case-service'
import { createTestSuiteFromInput } from '../src/services/test-suite/test-suite-service'
import { proposeTests } from './helpers/chat-test-proposal'
import { disconnectPrisma, seedEmptyProject, seededIds, selectFreshAuthoringProject } from './helpers/test-data'

test.afterAll(disconnectPrisma)

function checkPage(title: string, path: string) {
  return {
    title,
    steps: [
      { do: 'open', element: 'none', name: '', value: path },
      { do: 'path_is', element: 'none', name: '', value: path },
    ],
  }
}

const navigate = 'browser.navigation.goto'
const assertRoute = 'browser.navigation.assertion.assert.url.route.equals'
const signatures = [navigate + '(url: string)', assertRoute + '(route: string)']

function reference(id: string) {
  const definition = builtInStepDefinitions.find(item => item.identity.id === id && item.identity.version === '1')!
  return { id, version: '1', definitionHash: computeStepReferenceHash(definition) }
}

test('Chat reviews grouped tests and reopens exact saved Actions through the scenario workspace', async ({ page }) => {
  test.setTimeout(150_000)
  await selectFreshAuthoringProject(page)
  await seedEmptyProject(true)
  await ensureBuiltInStepDefinitionReadiness(prisma)
  const targetProjectId = seededIds.targetProject
  const where = { targetProjectId }
  const checkout = await createModule({ name: 'Checkout', parentId: ROOT_MODULE_UUID }, targetProjectId)
  const smoke = await createTestSuiteFromInput({ moduleId: checkout.id, name: 'Smoke' }, targetProjectId)
  const basket = checkPage('Open a basket', '/basket')
  const delivery = checkPage('Open delivery options', '/delivery')
  const orders = checkPage('Read previous orders', '/orders')
  // Even a search for the exact title matches more than one page of scenarios.
  for (let index = 1; index <= 21; index++) {
    await createTestCaseDraft(
      {
        title: 'Earlier checkout ' + String(index).padStart(2, '0'),
        description: delivery.title + ' before checking the basket.',
        moduleId: checkout.id,
        suite: { kind: 'existing', id: smoke.id },
      },
      targetProjectId,
    )
  }
  const readScenarios = () =>
    prisma.testCase.findMany({
      where,
      orderBy: { title: 'asc' },
      include: { TestSuite: { include: { module: true } }, steps: { orderBy: { order: 'asc' } } },
    })
  const prior = await readScenarios()
  expect(prior).toHaveLength(21)

  await proposeTests(page, targetProjectId, [
    { module: 'Checkout', suite: 'Smoke', tests: [basket, delivery] },
    { module: 'History', suite: 'Smoke', tests: [orders] },
  ])
  const chat = page.url()
  const review = page.getByRole('region', { name: 'Review drafted tests' })
  await expect(review).toContainText('Checkout / Smoke')
  await expect(review).toContainText('Existing module · Existing suite')
  await expect(review).toContainText('History / Smoke')
  await expect(review).toContainText('New module · New suite')
  const proposed = review.getByRole('region', { name: 'Action function' })
  await expect(proposed.locator(':scope > code')).toHaveText([...signatures, ...signatures, ...signatures])
  await expect(proposed.getByText('Proposed Action · version 1', { exact: true })).toHaveCount(6)
  await expect(proposed.locator('dd')).toHaveText([
    '/basket',
    '/basket',
    '/delivery',
    '/delivery',
    '/orders',
    '/orders',
  ])
  await page.reload()
  await expect(review).toContainText(orders.title)
  expect(await prisma.module.count({ where })).toBe(1)
  expect(await prisma.testSuite.count({ where })).toBe(1)
  expect(await readScenarios()).toEqual(prior)

  await review.getByRole('button', { name: 'Save tests' }).click()
  const previews = page.getByRole('region', { name: 'Test preview' })
  await expect(previews).toHaveCount(3)
  await page.reload()
  await expect(previews).toHaveCount(3)
  const saved = await readScenarios()
  expect(saved).toHaveLength(prior.length + 3)
  expect(saved.slice(0, prior.length).map(row => [row.id, row.TestSuite.map(suite => suite.id)])).toEqual(
    prior.map(row => [row.id, [smoke.id]]),
  )
  expect(await prisma.module.count({ where })).toBe(2)
  expect(await prisma.testSuite.count({ where })).toBe(2)
  for (const draft of [basket, delivery, orders]) {
    const row = saved.find(item => item.title === draft.title)!
    const path = draft.steps[0].value
    expect(row.TestSuite).toHaveLength(1)
    expect(row.TestSuite[0].name).toBe('Smoke')
    if (draft === orders) expect(row.TestSuite[0].module.name).toBe('History')
    else expect(row.TestSuite[0].id).toBe(smoke.id)
    expect(row.steps.map(step => JSON.parse(step.invocationJson))).toMatchObject([
      { step: reference(navigate), inputs: { url: path } },
      { step: reference(assertRoute), inputs: { route: path } },
    ])
    const preview = previews.filter({ hasText: path })
    await expect(preview).toContainText(row.TestSuite[0].module.name + ' / Smoke')
    await expect(preview.getByText('Saved Action · version 1', { exact: true })).toHaveCount(2)
    await expect(preview.getByRole('region', { name: 'Action function' }).locator(':scope > code')).toHaveText(
      signatures,
    )
    await expect(preview.getByRole('link', { name: 'Open scenario' })).toHaveAttribute(
      'href',
      new RegExp('^/test-cases/' + row.id + '\\?project=' + targetProjectId),
    )
  }

  const selected = saved.find(item => item.title === delivery.title)!
  const preview = previews.filter({ hasText: '/delivery' })
  await preview.getByRole('link', { name: 'View flow' }).click()
  const graph = page.getByRole('region', { name: 'Saved scenario graph' })
  await expect(graph).toContainText(navigate)
  await expect(graph).toContainText(assertRoute)
  await page.reload()
  await graph.getByRole('button', { name: /^2\./ }).click()
  const step = page.getByRole('region', { name: 'Selected saved step' })
  await expect(step).toContainText(signatures[1])
  await expect(step.locator('dd')).toHaveText('/delivery')
  await step.getByText('Action binding', { exact: true }).click()
  await expect(step.getByText(reference(assertRoute).definitionHash, { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'View steps' }).click()
  const list = page.getByRole('list', { name: 'Saved test steps' })
  await expect(list.getByRole('region', { name: 'Action function' }).locator(':scope > code')).toHaveText(signatures)
  await expect(list.locator('dd')).toHaveText(['/delivery', '/delivery'])

  await page.goto(
    '/authoring?' + new URLSearchParams({ project: targetProjectId, module: checkout.id, suite: smoke.id }),
  )
  const main = page.getByRole('main')
  await expect(main.getByText('Page 1 of 2')).toBeVisible()
  await expect(main.getByRole('link', { name: delivery.title, exact: true })).toHaveCount(0)
  await main.getByRole('link', { name: 'Next', exact: true }).click()
  await expect(main.getByText('Page 2 of 2')).toBeVisible()
  await expect(main.getByRole('link', { name: delivery.title, exact: true })).toBeVisible()

  await page.goto(chat)
  await preview.getByRole('link', { name: 'Open in workspace' }).click()
  const sidebar = page.getByRole('complementary', { name: 'Scenario preview' })
  await expect(sidebar.getByRole('heading', { name: delivery.title })).toBeVisible()
  await expect(main.getByText('Page 2 of 2')).toBeVisible()
  const scope = new URL(page.url()).searchParams
  expect(Object.fromEntries(scope)).toMatchObject({
    project: targetProjectId,
    module: checkout.id,
    suite: smoke.id,
    preview: selected.id,
    q: delivery.title,
  })
  const filtered = new URL(page.url())
  filtered.searchParams.set('outcome', 'not-run')
  await page.goto(filtered.href)
  await expect(main.getByText('Page 2 of 2')).toBeVisible()
  await expect(sidebar.getByRole('heading', { name: delivery.title })).toBeVisible()
  const otherSuite = new URL(page.url())
  otherSuite.searchParams.delete('outcome')
  otherSuite.searchParams.delete('q')
  otherSuite.searchParams.set('preview', saved.find(item => item.title === orders.title)!.id)
  await page.goto(otherSuite.href)
  await expect(main.getByText('Page 1 of 2')).toBeVisible()
  await expect(sidebar).toHaveCount(0)
  await page.goto('/authoring?' + scope)
  await expect(sidebar.getByRole('heading', { name: delivery.title })).toBeVisible()
  await sidebar.getByRole('link', { name: 'Open scenario' }).click()
  await expect(list).toContainText(signatures[0])
  await page.getByRole('link', { name: 'Edit test scenario' }).click()
  await page.getByRole('button', { name: /Continue/ }).click()
  for (const view of ['Graph', 'Linear']) {
    await page.getByRole('tab', { name: view }).click()
    const editor = page.getByLabel(view + ' step editor')
    await expect(editor.getByRole('region', { name: 'Action function' }).locator(':scope > code')).toHaveText(
      signatures,
    )
    await expect(editor.locator('dd')).toHaveText(['/delivery', '/delivery'])
  }

  await page.goto(chat)
  const invoice = checkPage('Read recent invoices', '/invoices')
  const marker = 'synthetic-draft-password'
  invoice.steps.splice(1, 0, { do: 'fill', element: 'password field', name: 'Password', value: marker })
  await proposeTests(page, targetProjectId, [{ module: 'Billing', suite: 'Invoices', tests: [invoice] }])
  await expect(review).toContainText('Read recent invoices')
  await expect(review).toContainText('browser.forms.fill.configured.credential')
  await expect(review).toContainText('Hidden value')
  await expect(review).not.toContainText(marker)
  expect(
    await prisma.projectConversationMessage.count({
      where: { conversation: { targetProjectId }, recordsJson: { contains: marker } },
    }),
  ).toBe(0)
  await page.reload()
  await expect(review.getByRole('button', { name: 'Save tests' })).toBeVisible()
  expect(await readScenarios()).toEqual(saved)
  expect(await prisma.module.count({ where })).toBe(2)
  expect(await prisma.testSuite.count({ where })).toBe(2)
  expect(await prisma.testRun.count({ where })).toBe(0)
})
