import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { StepIcon, StepParameterType } from '@prisma/client'
import prisma from '../src/config/db-config'
import { builtInStepDefinitions, computeStepReferenceHash } from '../packages/cucumber-runtime/src/step-definitions'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'
import { ROOT_MODULE_UUID } from '../src/constants/form-opts/module-form-opts'
import { createModule, updateModule } from '../src/services/module/module-service'
import { createTestSuiteFromInput, updateTestSuiteFromInput } from '../src/services/test-suite/test-suite-service'
import { createTestCaseDraft, updateTestCaseFromInput } from '../src/services/test-case/test-case-service'
import { disconnectPrisma, selectFreshAuthoringProject, seedCoreData, seededIds } from './helpers/test-data'
import { addStepDefinitionToFlow, selectTestSuites } from './helpers/forms'

test.afterAll(disconnectPrisma)

test('module-first browsing keeps shared case identity, scoped creation and return paths', async ({ page }) => {
  test.setTimeout(240_000)
  page.setDefaultTimeout(35_000)
  const duplicateKeys: string[] = []
  page.on('console', message => {
    if (message.text().includes('Encountered two children with the same key')) duplicateKeys.push(message.text())
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  // Other Journeys in the same disposable database retain immutable run evidence.
  await selectFreshAuthoringProject(page)
  await seedCoreData(true)
  const projectId = seededIds.targetProject
  const checkout = seededIds.module
  const orders = seededIds.secondModule
  // Keep the existing passing report newer than the independent failure fixture.
  await prisma.testRun.update({
    where: { id: seededIds.testRun },
    data: { startedAt: new Date('2026-11-30T12:00:00Z'), completedAt: new Date() },
  })
  const caseId = seededIds.testCase
  const title = 'Receipt heading is visible'
  const checkoutSmoke = seededIds.testSuite
  const ordersSmoke = seededIds.secondTestSuite
  await updateModule(checkout, { name: 'Checkout' }, projectId)
  await updateModule(orders, { name: 'Orders' }, projectId)
  await updateTestSuiteFromInput({ name: 'Smoke', moduleId: checkout, testCases: [caseId] }, checkoutSmoke, projectId)
  await updateTestSuiteFromInput({ name: 'Smoke', moduleId: orders, testCases: [caseId] }, ordersSmoke, projectId)
  const guest = await createTestSuiteFromInput(
    { name: 'Guest checkout', moduleId: checkout, testCases: [caseId] },
    projectId,
  )

  const definition = builtInStepDefinitions.find(
    item => /visible/i.test(item.identity.id) && item.inputs.length === 1 && item.inputs[0].type === 'locator',
  )
  if (!definition) throw new Error('Missing the built-in one-locator visibility definition.')
  const field = definition.inputs[0].name
  await updateTestCaseFromInput(
    {
      title,
      description: 'Check the shared locator.',
      tagIds: [seededIds.tag],
      testSuiteIds: [checkoutSmoke, guest.id, ordersSmoke],
      steps: [
        {
          order: 0,
          gherkinStep: 'Then the receipt heading is visible',
          label: 'Visible',
          icon: StepIcon.VALIDATION,
          parameters: [{ name: field, value: seededIds.locator, type: StepParameterType.LOCATOR, order: 0 }],
          invocation: {
            step: {
              id: definition.identity.id,
              version: definition.identity.version,
              definitionHash: computeStepReferenceHash(definition),
            },
            inputs: { [field]: seededIds.locator },
            presentation: { keyword: 'Then', description: 'the receipt heading is visible' },
          },
        },
      ],
    },
    caseId,
    projectId,
  )

  for (let index = 1; index <= 20; index++) {
    await createTestCaseDraft(
      {
        title: 'Receipt ' + String(index).padStart(2, '0'),
        description: 'Pagination fixture.',
        moduleId: checkout,
        suite: { kind: 'existing', id: checkoutSmoke },
      },
      projectId,
    )
  }
  const otherId = randomUUID()
  await createTargetProjectFixture(prisma, {
    id: otherId,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: 'e2e-module-first:' + otherId,
    displayName: 'Other authoring project',
    description: 'A separate disposable target.',
    fingerprint: otherId,
  })

  const otherOrders = await createModule({ name: 'Orders', parentId: ROOT_MODULE_UUID }, otherId)
  const otherSmoke = await createTestSuiteFromInput({ name: 'Smoke', moduleId: otherOrders.id }, otherId)

  await page.goto('/dashboard?project=' + projectId, { waitUntil: 'domcontentloaded' })
  await page.getByRole('link', { name: 'All scenarios', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'All scenarios' })).toBeVisible()
  const main = page.getByRole('main')
  const tree = page.getByRole('region', { name: 'Authoring', exact: true })
  const workspace = page.getByRole('navigation', { name: 'Section navigation' })
  await expect(workspace.getByRole('link', { name: 'Dashboard', exact: true })).toBeVisible()
  await expect(workspace.getByRole('link', { name: 'Understandings', exact: true })).toBeVisible()
  await expect(tree.getByRole('button', { name: 'Checkout', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await expect(tree.getByRole('button', { name: 'Orders', exact: true })).toHaveAttribute('aria-expanded', 'false')
  const checkoutTree = tree.getByRole('list', { name: 'Checkout', exact: true })
  await expect(checkoutTree.getByRole('link')).toHaveCount(5)
  for (const [label, path] of [
    ['Runs', '/test-runs'],
    ['Reports', '/reports'],
  ] as const) {
    const link = checkoutTree.getByRole('link', { name: label, exact: true })
    await expect(link).toHaveAttribute('href', path + '?module=' + checkout + '&project=' + projectId)
  }
  await expect(checkoutTree.getByRole('link', { name: 'Test scenarios 21' })).toBeVisible()
  await main.getByLabel('Search scenarios').fill('Receipt')
  await main.getByRole('button', { name: 'Apply filters' }).click()
  await expect(main.getByText('21 scenarios', { exact: true })).toBeVisible()
  await main.getByRole('link', { name: 'Next', exact: true }).click()
  await expect(main.getByText('Page 2 of 2')).toBeVisible()
  await expect(main.getByRole('link', { name: title, exact: true })).toHaveCount(1)
  await main.getByRole('link', { name: 'Preview ' + title }).press('Enter')
  const preview = main.getByRole('complementary', { name: 'Scenario preview' })
  await expect(preview).toBeFocused()
  await expect(preview.getByRole('heading', { name: title })).toBeVisible()
  if (process.env.AUTHORING_REVIEW_SCREENSHOT)
    await page.screenshot({ path: process.env.AUTHORING_REVIEW_SCREENSHOT, animations: 'disabled' })
  await preview.getByRole('link', { name: 'Open scenario' }).press('Enter')
  await expect(page).toHaveURL(new RegExp('/test-cases/' + caseId + '\\?'))
  const copyPage = await page.context().newPage()
  await copyPage.goto((await main.getByRole('link', { name: 'Duplicate as draft' }).getAttribute('href'))!)
  await expect(copyPage.getByRole('heading', { name: 'Copy of ' + title })).toBeVisible()
  await expect(copyPage.getByText('Draft · Not runnable', { exact: true })).toBeVisible()
  await selectTestSuites(copyPage, 'Checkout / Smoke')
  await copyPage.getByRole('button', { name: /Continue/ }).click()
  await expect(copyPage.getByRole('button', { name: 'Save test scenario' })).toHaveCount(0)
  await copyPage.getByRole('button', { name: 'Save draft' }).click()
  const copyEntry = copyPage
    .getByRole('region', { name: 'Scenario drafts' })
    .getByRole('link', { name: 'Copy of ' + title, exact: true })
  await expect(copyEntry).toBeVisible()
  const copyId = (await copyEntry.getAttribute('href'))!.split('?')[0].split('/').at(-1)
  const storedCopy = await prisma.authoringScenarioDraft.findFirstOrThrow({
    where: { id: copyId, targetProjectId: projectId },
  })
  const original = await prisma.testCase.findUniqueOrThrow({ where: { id: caseId }, include: { steps: true } })
  expect(original.title).toBe(title)
  expect(storedCopy.suiteId).toBe(checkoutSmoke)
  expect(JSON.parse(storedCopy.contentJson).steps[0].invocation).toEqual(JSON.parse(original.steps[0].invocationJson))
  expect(JSON.parse(storedCopy.contentJson).steps[0].invocation.inputs[field]).toBe(seededIds.locator)
  await copyPage.close()
  await main.getByRole('link', { name: 'Back to Authoring' }).press('Enter')
  await expect(main.getByText('Page 2 of 2')).toBeVisible()
  await expect(main.getByLabel('Search scenarios')).toHaveValue('Receipt')
  await expect(page).toHaveURL(/#scenario-/)
  await preview.getByRole('link', { name: 'Report · Passed', exact: true }).press('Enter')
  await expect(main.getByRole('heading', { name: /Test Run Report/ })).toBeVisible()
  await main.getByRole('link', { name: 'Back to Authoring' }).press('Enter')
  await expect(main.getByText('Page 2 of 2')).toBeVisible()
  await expect(main.getByLabel('Search scenarios')).toHaveValue('Receipt')

  const treeSearch = tree.getByRole('searchbox', { name: 'Find a module or suite' })
  await treeSearch.fill('smoke')
  await expect(tree.getByRole('link', { name: 'Checkout / Smoke', exact: true })).toBeVisible()
  await tree.getByRole('link', { name: 'Orders / Smoke', exact: true }).click()
  await expect(main.getByRole('link', { name: title, exact: true })).toHaveCount(1)
  await expect.poll(() => new URL(page.url()).searchParams.get('suite')).toBe(ordersSmoke)
  await expect(main.getByRole('link', { name: title, exact: true })).toHaveAttribute(
    'href',
    new RegExp('/test-cases/' + caseId),
  )
  await treeSearch.fill('')
  await tree
    .getByRole('list', { name: 'Orders', exact: true })
    .getByRole('link', { name: 'Locators', exact: true })
    .click()
  await expect(main.getByRole('link', { name: 'E2E Sign In Button', exact: true })).toHaveCount(1)
  await expect(main.getByRole('link', { name: title, exact: true })).toHaveCount(1)

  await tree.getByRole('button', { name: 'Checkout', exact: true }).click()
  await checkoutTree.getByRole('link', { name: 'Test scenarios 21' }).click()
  await main.getByRole('combobox', { name: 'Suite', exact: true }).click()
  await page.getByRole('option', { name: 'Guest checkout', exact: true }).click()
  await main.getByRole('button', { name: 'Apply filters' }).click()
  await expect.poll(() => new URL(page.url()).searchParams.get('suite')).toBe(guest.id)
  await expect(main.getByRole('link', { name: title, exact: true })).toHaveCount(1)
  await expect(main.getByRole('link', { name: title, exact: true })).toHaveAttribute(
    'href',
    new RegExp('/test-cases/' + caseId),
  )
  await main.getByRole('combobox', { name: 'Suite', exact: true }).click()
  await page.getByRole('option', { name: 'Smoke', exact: true }).first().click()
  await main.getByLabel('Search scenarios').fill(title)
  await main.getByRole('button', { name: 'Apply filters' }).click()
  await expect.poll(() => new URL(page.url()).searchParams.get('suite')).toBe(checkoutSmoke)
  await expect(main.getByRole('link', { name: title, exact: true })).toHaveCount(1)

  await checkoutTree.getByRole('link', { name: 'Test suites', exact: true }).click()
  await main.getByRole('button', { name: 'Actions for Guest checkout' }).click()
  await page.getByRole('menuitem', { name: 'Add scenario to Guest checkout' }).click()
  await main.getByLabel('Scenario name').fill('One scoped guest scenario')
  await main.getByRole('button', { name: 'Save draft' }).click()
  await expect(main.getByRole('heading', { name: 'One scoped guest scenario' })).toBeVisible()
  const draft = await prisma.authoringScenarioDraft.findFirstOrThrow({
    where: { targetProjectId: projectId, suiteId: guest.id },
  })
  expect(JSON.parse(draft.contentJson).steps).toEqual([])
  expect(
    await prisma.testCase.count({ where: { title: 'One scoped guest scenario', targetProjectId: projectId } }),
  ).toBe(0)

  await page.getByRole('link', { name: 'Back to suite' }).click()
  await expect(main.getByRole('heading', { name: 'Guest checkout', exact: true })).toBeVisible()
  await checkoutTree.getByRole('link', { name: /^Test scenarios/ }).click()
  await expect(main.getByRole('heading', { name: 'Test scenarios', exact: true })).toBeVisible()
  await main.getByRole('link', { name: 'New scenario' }).click()
  const newScenario = main.getByRole('region', { name: 'New scenario', exact: true })
  await newScenario.getByRole('combobox', { name: 'Suite', exact: true }).press('Enter')
  await page.getByRole('option', { name: 'Create a suite', exact: true }).click()
  await main.getByLabel('New suite name').fill('Receipt variants')
  await main.getByLabel('Scenario name').fill('Receipt variant draft')
  await main.getByRole('button', { name: 'Save draft' }).click()
  await expect(main.getByRole('heading', { name: 'Receipt variant draft' })).toBeVisible()
  expect(
    await prisma.testSuite.count({
      where: {
        targetProjectId: projectId,
        moduleId: checkout,
        name: 'Receipt variants',
      },
    }),
  ).toBe(1)

  // Open the same canonical case and exercise the retained inline step editor.
  await main.getByRole('link', { name: 'Back to suite' }).click()
  await checkoutTree.getByRole('link', { name: /^Test scenarios/ }).click()
  await expect(main.getByRole('heading', { name: 'Test scenarios', exact: true })).toBeVisible()
  await main.getByLabel('Search scenarios').fill(title)
  await main.getByRole('button', { name: 'Apply filters' }).click()
  await main.getByRole('link', { name: title, exact: true }).click()
  await main.getByRole('link', { name: 'Edit test scenario' }).click()
  await main.getByRole('button', { name: /Continue/ }).click()
  await main.getByRole('tab', { name: 'Linear', exact: true }).click()
  const editorUrl = page.url()
  await main
    .getByRole('region', { name: 'Linear step editor' })
    .getByRole('button', { name: 'Edit', exact: true })
    .click()
  const stepEditor = page.getByRole('dialog', { name: 'Configure step parameters' })
  await expect(stepEditor.getByText('E2E Sign In Button', { exact: true })).toBeVisible()
  await stepEditor.getByRole('button', { name: 'Open locator picker' }).click()
  const inline = page.getByRole('dialog', { name: 'Create New Selector' })
  await inline.getByLabel('Locator Name').fill('Shared replacement receipt heading')
  await inline.getByLabel('Selector', { exact: true }).fill('css=#receipt')
  await inline.getByRole('radio', { name: 'Use existing group' }).click()
  await inline.getByRole('combobox', { name: 'Locator Group' }).click()
  await page.getByRole('option', { name: 'E2E Login Page', exact: true }).click()
  await inline.getByRole('button', { name: 'Save Locator' }).click()
  await expect(inline).toHaveCount(0)
  await expect(page).toHaveURL(editorUrl)
  await expect(stepEditor.getByText('Using created locator: Shared replacement receipt heading')).toBeVisible()
  await stepEditor.getByRole('button', { name: 'Save step' }).click()
  await main.getByRole('button', { name: 'Save test scenario' }).click()
  await expect(main.getByRole('heading', { name: 'Test scenarios' })).toBeVisible()
  const storedLocator = await prisma.locator.findFirstOrThrow({
    where: { targetProjectId: projectId, name: 'Shared replacement receipt heading' },
  })
  const currentStep = await prisma.testCaseStep.findFirstOrThrow({ where: { testCaseId: caseId } })
  expect(JSON.parse(currentStep.invocationJson).inputs[field]).toBe(storedLocator.id)

  await main.getByRole('link', { name: title, exact: true }).click()
  await main.getByRole('link', { name: 'Edit test scenario' }).click()
  await main.getByRole('button', { name: /Continue/ }).click()
  await main.getByRole('tab', { name: 'Linear', exact: true }).click()
  await main
    .getByRole('region', { name: 'Linear step editor' })
    .getByRole('button', { name: 'Edit', exact: true })
    .click()
  await stepEditor.getByRole('combobox', { name: 'Locator', exact: true }).click()
  await page.getByRole('option', { name: 'E2E Sign In Button', exact: true }).click()
  await stepEditor.getByRole('button', { name: 'Save step' }).click()
  await main.getByRole('button', { name: 'Save test scenario' }).click()
  await expect(main.getByRole('heading', { name: 'Test scenarios' })).toBeVisible()
  const reboundStep = await prisma.testCaseStep.findFirstOrThrow({ where: { testCaseId: caseId } })
  expect(JSON.parse(reboundStep.invocationJson).inputs[field]).toBe(seededIds.locator)

  await page.getByRole('button', { name: /^Active project:/ }).click()
  await page
    .locator('[role=option][aria-current=true]')
    .getByRole('button', { name: 'Project settings for E2E AppraiseJS' })
    .click()
  await expect(
    page.getByRole('dialog', { name: 'Settings for E2E AppraiseJS' }).getByLabel('Display name'),
  ).toHaveValue('E2E AppraiseJS')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('link', { name: 'Workspace', exact: true }).click()
  await page.getByRole('link', { name: 'All scenarios', exact: true }).click()
  const selector = page.getByRole('button', { name: /^Active project:/ })
  await selector.click()
  const registerProject = page.getByRole('button', { name: 'New project', exact: true })
  await registerProject.press('Enter')
  await expect(page.getByRole('dialog', { name: 'Register project' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Register project' })).toBeHidden()
  await expect(selector).toBeFocused()
  await page.getByRole('button', { name: /^Active project: .+/ }).click()
  await expect(page.getByRole('option', { name: 'Other authoring project' })).toContainText(
    'A separate disposable target.',
  )
  await expect(page.getByRole('button', { name: 'Project settings for Other authoring project' })).toBeVisible()
  await page.getByRole('button', { name: 'New project', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Register project' })).toBeVisible()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()

  await tree.getByRole('button', { name: 'Orders', exact: true }).click()
  await tree
    .getByRole('list', { name: 'Orders', exact: true })
    .getByRole('link', { name: /^Test scenarios/ })
    .click()
  await page.getByRole('button', { name: /^Active project: .+/ }).press('Enter')
  await page.getByRole('option', { name: 'Other authoring project' }).click()
  await expect(page).toHaveURL('/authoring?project=' + otherId)
  await expect(main.getByRole('heading', { name: 'All scenarios' })).toBeVisible()
  await expect(main.getByText(title)).toHaveCount(0)
  await page.goto('/authoring?project=' + otherId + '&module=' + checkout)
  await expect(main.getByRole('link', { name: title, exact: true })).toHaveCount(0)

  const search = tree.getByRole('searchbox', { name: 'Find a module or suite' })
  await page.goto('/authoring?project=' + otherId)
  await search.fill('Smoke')
  await expect(tree.getByRole('link', { name: 'Orders / Smoke', exact: true })).toHaveAttribute(
    'href',
    '/authoring?project=' + otherId + '&module=' + otherOrders.id + '&suite=' + otherSmoke.id,
  )
  await expect(tree.getByRole('link', { name: 'Checkout / Smoke', exact: true })).toHaveCount(0)

  await page.goto('/reports/' + seededIds.report + '?project=' + projectId)
  await expect(main.getByRole('heading', { name: /Test Run Report/ })).toBeVisible()
  await page.getByRole('button', { name: /^Active project: .+/ }).press('Enter')
  await page.getByRole('option', { name: 'Other authoring project' }).click()
  await expect(page).toHaveURL('/authoring?project=' + otherId)
  await expect(main.getByRole('heading', { name: 'All scenarios' })).toBeVisible()
  await page.getByRole('button', { name: /^Active project:/ }).click()
  await page.getByRole('button', { name: 'Project settings for Other authoring project' }).click()
  await expect(
    page.getByRole('dialog', { name: 'Settings for Other authoring project' }).getByLabel('Display name'),
  ).toHaveValue('Other authoring project')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/authoring?project=' + projectId)
  await page.getByRole('button', { name: 'Open navigation menu' }).click()
  const drawer = page.getByRole('dialog', { name: 'Navigation menu' })
  await drawer.getByRole('button', { name: 'Orders', exact: true }).click()
  await drawer
    .getByRole('list', { name: 'Orders', exact: true })
    .getByRole('link', { name: /^Test scenarios/ })
    .click()
  await expect(drawer).toHaveCount(0)
  await expect(main.getByRole('link', { name: title, exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  await page.setViewportSize({ width: 320, height: 760 })
  const navigationTrigger = page.getByRole('button', { name: 'Open navigation menu', exact: true })
  await navigationTrigger.press('Enter')
  await expect(drawer.getByRole('link', { name: 'Reports', exact: true })).toHaveCount(1)
  await expect(drawer.getByRole('link', { name: 'New chat', exact: true })).toHaveCount(0)
  await drawer.getByRole('button', { name: /^Active project:/ }).click()
  await expect(
    page
      .locator('[role=option][aria-current=true]')
      .getByRole('button', { name: 'Project settings for E2E AppraiseJS' }),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'New project', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(drawer.getByRole('link', { name: 'Test scenario library', exact: true })).toBeHidden()
  if (process.env.AUTHORING_MOBILE_SCREENSHOT) {
    await page.screenshot({ path: process.env.AUTHORING_MOBILE_SCREENSHOT, animations: 'disabled' })
  }
  await page.keyboard.press('Escape')
  await expect(navigationTrigger).toBeFocused()
  await main.getByLabel('Search scenarios').fill(title)
  await main.getByRole('button', { name: 'Apply filters' }).press('Enter')
  await expect(page).toHaveURL(url => url.searchParams.get('q') === title && !url.searchParams.has('preview'))
  await main.getByRole('link', { name: 'Preview ' + title }).press('Enter')
  await expect(page.getByRole('complementary', { name: 'Scenario preview' })).toBeFocused()
  await expect(page).toHaveURL(/#scenario-preview$/)
  await page.getByRole('link', { name: 'Close preview' }).press('Enter')
  await expect(page).toHaveURL(url => url.hash === '#scenario-' + caseId && !url.searchParams.has('preview'))
  await expect(page.getByRole('complementary', { name: 'Scenario preview' })).toHaveCount(0)
  await expect(main.getByRole('link', { name: 'Preview ' + title })).toBeFocused()
  await expect(main.getByLabel('Search scenarios')).toHaveValue(title)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/authoring?project=' + otherId)
  await tree.getByRole('button', { name: 'New module', exact: true }).click()
  const createPopup = page.getByRole('dialog', { name: 'New module' })
  await createPopup.getByLabel('Name', { exact: true }).fill('Catalog')
  await createPopup.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(main.getByRole('heading', { name: 'All scenarios' })).toBeVisible()
  await tree.getByRole('list', { name: 'Catalog', exact: true }).getByRole('link', { name: 'Test suites' }).click()
  await main.getByRole('link', { name: 'New suite', exact: true }).first().click()
  await expect(main.getByRole('combobox', { name: 'Module' })).toHaveText('Catalog')
  await main.getByPlaceholder('Enter name for your test suite').fill('Smoke')
  await main.getByRole('button', { name: 'Save', exact: true }).click()
  await main.getByRole('button', { name: 'Actions for Smoke', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Add scenario to Smoke', exact: true }).click()
  const intendedSuite = await prisma.testSuite.findFirstOrThrow({
    where: { targetProjectId: otherId, name: 'Smoke', module: { name: 'Catalog' } },
  })
  const sameNameModule = await createModule({ name: 'Warehouse' }, otherId)
  const sameNameSuite = await createTestSuiteFromInput({ name: 'Smoke', moduleId: sameNameModule.id }, otherId)
  await main.getByLabel('Scenario name').fill('Catalog row draft')
  const submitted = page.waitForRequest(
    request => request.method() === 'POST' && Boolean(request.headers()['next-action']),
  )
  await main.getByRole('button', { name: 'Save draft' }).click()
  const writeRequest = await submitted
  await expect(main.getByRole('heading', { name: 'Catalog row draft' })).toBeVisible()
  const oneOffUrl = page.url()
  const headers = writeRequest.headers()
  const replay = await page.request.post(writeRequest.url(), {
    headers: Object.fromEntries(
      Object.entries(headers).filter(([name]) =>
        ['content-type', 'accept', 'next-action', 'next-router-state-tree', 'origin'].includes(name),
      ),
    ),
    data: writeRequest.postDataBuffer()!,
  })
  expect(replay.ok()).toBe(true)
  const oneOff = await prisma.authoringScenarioDraft.findFirstOrThrow({ where: { targetProjectId: otherId } })
  expect(await replay.text()).toContain(oneOff.id)
  expect(oneOff.suiteId).toBe(intendedSuite.id)
  expect(await prisma.authoringScenarioDraft.count({ where: { targetProjectId: otherId } })).toBe(1)
  await page.reload()
  await expect(main.getByRole('textbox', { name: 'Title' })).toHaveValue('Catalog row draft')
  await expect(main.getByText('Draft · Not runnable', { exact: true })).toBeVisible()
  await expect(main.getByRole('button', { name: /save test scenario|publish|approve|export|start/i })).toHaveCount(0)
  const staleTab = await page.context().newPage()
  await staleTab.goto(oneOffUrl)
  await expect(staleTab.getByRole('textbox', { name: 'Title' })).toHaveValue('Catalog row draft')
  await main.getByRole('textbox', { name: 'Title' }).fill('Catalog row edited')
  await main.getByRole('button', { name: 'Save draft' }).click()
  const draftList = main.getByRole('region', { name: 'Scenario drafts' })
  await expect(draftList.getByRole('link', { name: 'Catalog row edited' })).toBeVisible()
  await staleTab.getByRole('textbox', { name: 'Title' }).fill('Stale overwrite')
  await staleTab.getByRole('button', { name: 'Save draft' }).press('Enter')
  await expect(staleTab.getByRole('main').getByRole('alert')).toContainText('This draft changed')
  expect(await prisma.authoringScenarioDraft.findUniqueOrThrow({ where: { id: oneOff.id } })).toMatchObject({
    version: 2,
  })
  await staleTab.close()
  await draftList.getByRole('link', { name: 'Catalog row edited' }).click()
  await expect(page).toHaveURL(oneOffUrl)
  await expect(main.getByRole('textbox', { name: 'Title' })).toHaveValue('Catalog row edited')
  await page.goto('/authoring?project=' + otherId + '&suite=' + sameNameSuite.id)
  await expect(main.getByRole('link', { name: 'Catalog row edited' })).toHaveCount(0)
  await page.goto('/authoring/drafts/' + oneOff.id + '?project=' + projectId)
  await expect(main.getByRole('textbox', { name: 'Title' })).toHaveCount(0)

  await page.goto('/test-cases/create?project=' + otherId)
  await expect(main.getByRole('link', { name: 'New guided draft' })).toBeVisible()
  await page.goto('/authoring?project=' + otherId + '&module=' + intendedSuite.moduleId)
  await main.getByRole('link', { name: 'New guided draft' }).click()
  await expect(main.getByRole('link', { name: 'Back to Authoring' })).toHaveAttribute(
    'href',
    '/authoring?project=' + otherId + '&module=' + intendedSuite.moduleId,
  )
  await main.getByRole('combobox', { name: 'Test Suites', exact: true }).click()
  await expect(page.getByRole('option', { name: 'Catalog / Smoke', exact: true })).toBeVisible()
  await expect(page.getByRole('option', { name: 'Warehouse / Smoke', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await selectTestSuites(page, 'Catalog / Smoke')
  await main.getByRole('textbox', { name: 'Title' }).fill('Guided catalog draft')
  await main.getByRole('button', { name: /Continue/ }).click()
  await addStepDefinitionToFlow(page)
  await expect(main.getByRole('button', { name: 'Save test scenario' })).toHaveCount(0)
  await main.getByRole('button', { name: 'Save draft' }).click()
  await draftList.getByRole('link', { name: 'Guided catalog draft' }).click()
  await expect(main.getByRole('heading', { name: 'Guided catalog draft' })).toBeVisible()
  await page.reload()
  await expect(main.getByRole('textbox', { name: 'Title' })).toHaveValue('Guided catalog draft')
  await main.getByRole('button', { name: /Continue/ }).click()
  await expect(main.getByRole('button', { name: 'Remove Navigate to URL' })).toBeVisible()
  const freshDrafts = await prisma.authoringScenarioDraft.findMany({ where: { targetProjectId: otherId } })
  expect(freshDrafts).toHaveLength(2)
  expect(freshDrafts.every(row => row.suiteId === intendedSuite.id)).toBe(true)
  expect(freshDrafts.find(row => row.id === oneOff.id)?.version).toBe(2)

  await prisma.environment.create({
    data: { name: 'Disposable catalog', baseUrl: 'http://127.0.0.1:9', targetProjectId: otherId },
  })
  await page.goto('/test-runs/create?project=' + otherId)
  await main.getByRole('radio', { name: 'By Test Suites' }).click()
  await main.getByRole('button', { name: 'Select test suite(s)' }).click()
  const runPicker = page.getByRole('dialog', { name: 'Select Test Suites' })
  const emptySuites = runPicker.getByRole('checkbox', { name: 'Select suite Smoke', exact: true })
  await expect(emptySuites).toHaveCount(3)
  for (const checkbox of await emptySuites.all()) await expect(checkbox).toBeDisabled()
  await page.keyboard.press('Escape')
  await main.getByLabel('Name', { exact: true }).fill('Blocked catalog run')
  await main.getByLabel('Environment', { exact: true }).click()
  await page.getByRole('option', { name: 'Disposable catalog' }).click()
  await expect(main.getByRole('button', { name: 'Start', exact: true })).toBeDisabled()

  expect(await prisma.testCase.count({ where: { targetProjectId: otherId } })).toBe(0)
  expect(await prisma.testRun.count({ where: { targetProjectId: otherId } })).toBe(0)
  expect(await prisma.qualityJourneyExecutionConsent.count({ where: { targetProjectId: otherId } })).toBe(0)
  expect(duplicateKeys).toEqual([])
})
