import { expect, type Locator, type Page, test } from '@playwright/test'
import { createServer } from 'node:http'
import prisma from '../src/config/db-config'
import { advancedMetricSchema } from '../src/lib/engine-native/advanced-artifact-bundle'
import type { NativeArtifact } from '../src/lib/engine-native/artifact'
import { ensureBuiltInStepDefinitionReadiness } from '../src/services/step-definition/built-in-readiness-service'
import { proposeTests } from './helpers/chat-test-proposal'
import { disposableFlowProject, flowAction, replayReviewedFlow } from './helpers/native-flow-replay'

type Engine = 'PLAYWRIGHT' | 'SELENIUM'
const title = 'Place an order'
const button = 'Place order'
const control = '“Place order” button'
const confirmation = 'Order confirmed'
const open = 'browser.navigation.goto'
const click = 'browser.mouse.click'
const assertTitle = 'browser.browser.assertion.assert.page.title'
const signatures = [open + '(url: string)', click + '(target: locator)', assertTitle + '(expected: string)']
const authoredPath = '/checkout'
const reviewedPath = '/checkout/reviewed'
const actions = (selectorId: string, url: string) => [
  flowAction(open, { url }),
  flowAction(click, { target: selectorId }),
  flowAction(assertTitle, { expected: confirmation }),
]

async function openGroup(form: Locator, title: string) {
  await expect(form).toBeVisible()
  const collapsed = form.locator('details:not([open]) > summary').filter({ hasText: title })
  if (await collapsed.count()) await collapsed.click()
}

async function save(form: Locator) {
  await form.getByRole('button', { name: /^Save (personal|project) defaults$/ }).click()
  await expect(form.getByRole('status')).toHaveText('Defaults saved.')
}

async function register(page: Page, engine: Engine, origin: string) {
  const inherited = engine === 'PLAYWRIGHT' ? 'SELENIUM' : 'PLAYWRIGHT'
  await page.goto('/settings')
  const personal = page.getByRole('form', { name: 'Personal defaults' })
  await openGroup(personal, 'Workspace & authoring')
  await personal.getByLabel('New project engine').selectOption(inherited)
  await personal.getByLabel('Scenario editor').selectOption('linear')
  await openGroup(personal, 'Execution')
  await personal.getByLabel('Run naming convention').fill('Review {project}')
  await save(personal)

  await page.goto('/projects')
  await page.getByRole('button', { name: 'Register project', exact: true }).click()
  const register = page.getByRole('dialog', { name: 'Register project' })
  const framework = register.getByLabel('Automation framework')
  await expect(framework).toHaveValue(inherited)
  await framework.selectOption(engine)
  const displayName = 'Shop ' + engine
  await register.getByRole('button', { name: 'Remote app' }).click()
  await register.getByLabel('Remote app URL').fill(origin)
  await register.getByLabel('Project name').fill(displayName)
  await register.getByRole('button', { name: 'Register project' }).click()
  await expect(register).toBeHidden()
  const project = await prisma.targetProject.findFirstOrThrow({
    where: { displayName, normalizedRemoteOrigin: origin },
  })
  expect(project.automationFramework).toBe(engine)
  const environment = await prisma.environment.findFirstOrThrow({
    where: { targetProjectId: project.id, baseUrl: origin },
  })
  await page.goto('/settings?project=' + project.id)
  await openGroup(personal, 'Workspace & authoring')
  await expect(personal.getByLabel('New project engine')).toHaveValue(inherited)
  await page.goto('/settings/project?project=' + project.id)
  const projectEngine = page.getByRole('heading', { name: 'Automation engine for ' + displayName })
  await expect(projectEngine.locator('..')).toContainText(engine === 'SELENIUM' ? 'Selenium WebDriver' : 'Playwright')
  const defaults = page.getByRole('form', { name: 'Defaults for ' + displayName })
  await openGroup(defaults, 'Execution')
  await expect(defaults.getByLabel('Browser', { exact: true })).toHaveCount(0)
  await defaults.getByLabel('Test selection').selectOption('testSuites')
  await openGroup(defaults, 'Project environments')
  await defaults.getByLabel('Default environment').selectOption(environment.id)
  await save(defaults)
  return environment
}

async function inspectActions(scope: Locator, url: string) {
  const bindings = scope.getByRole('region', { name: 'Action function' })
  await expect(bindings.locator(':scope > code')).toHaveText(signatures)
  await expect(bindings.locator('dd')).toHaveText([url, control, confirmation])
  for (const [index, invocation] of actions(control, url).entries()) {
    await expect(bindings.nth(index)).toContainText(invocation.step.definitionHash)
  }
}

function readScenario(targetProjectId: string) {
  return prisma.testCase.findFirstOrThrow({
    where: { targetProjectId, title },
    include: { TestSuite: { include: { module: true } }, steps: { orderBy: { order: 'asc' } } },
  })
}

async function draft(page: Page, targetProjectId: string, engine: Engine) {
  const where = { targetProjectId }
  await proposeTests(page, targetProjectId, [
    {
      module: 'Checkout',
      suite: 'Purchase',
      tests: [
        {
          title,
          steps: [
            { do: 'open', element: 'none', name: '', value: authoredPath },
            { do: 'click', element: 'button', name: button, value: '' },
            { do: 'title_is', element: 'none', name: '', value: confirmation },
          ],
        },
      ],
    },
    {
      module: 'History',
      suite: 'Orders',
      tests: [
        {
          title: 'Read previous orders',
          steps: [
            { do: 'open', element: 'none', name: '', value: '/history' },
            { do: 'path_is', element: 'none', name: '', value: '/history' },
          ],
        },
      ],
    },
  ])
  const review = page.getByRole('region', { name: 'Review drafted tests' })
  await expect(review).toContainText('Checkout / Purchase')
  await expect(review).toContainText('History / Orders')
  await page.reload()
  await expect(review.getByRole('region', { name: 'Action function' }).locator(':scope > code')).toHaveText([
    ...signatures,
    signatures[0],
    'browser.navigation.assertion.assert.url.route.equals(route: string)',
  ])
  await expect(review.getByRole('region', { name: 'Action function' }).locator('dd')).toHaveText([
    authoredPath,
    control,
    confirmation,
    '/history',
    '/history',
  ])
  expect(await prisma.engineNativeArtifact.count({ where })).toBe(0)
  expect(await prisma.testRun.count({ where })).toBe(0)
  expect(await prisma.testCase.count({ where })).toBe(0)
  expect(await prisma.testSuite.count({ where })).toBe(0)
  expect(await prisma.module.count({ where })).toBe(0)
  expect(await prisma.locator.count({ where })).toBe(0)
  await review.getByRole('button', { name: 'Save tests' }).click()
  const preview = page.getByRole('region', { name: 'Test preview' }).filter({ hasText: authoredPath })
  await inspectActions(preview, authoredPath)
  await page.reload()
  await expect(preview).toContainText('Checkout / Purchase')
  expect(await prisma.testCase.count({ where })).toBe(2)
  const saved = await readScenario(targetProjectId)
  expect(saved.TestSuite).toMatchObject([
    { name: 'Purchase', targetProjectId, module: { name: 'Checkout', targetProjectId } },
  ])
  const [suite] = saved.TestSuite
  const locator = await prisma.locator.findFirstOrThrow({ where: { ...where, name: control } })
  expect(locator.value).toBe(
    engine === 'SELENIUM' ? 'button[aria-label="Place order"]' : 'role=button[name="Place order"i]',
  )
  expect(saved.steps.map(step => JSON.parse(step.invocationJson))).toMatchObject(actions(locator.id, authoredPath))
  await preview.getByRole('link', { name: 'Open in workspace' }).click()
  const sidebar = page.getByRole('complementary', { name: 'Scenario preview' })
  await expect(sidebar.getByRole('heading', { name: title })).toBeVisible()
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toMatchObject({
    project: targetProjectId,
    module: suite.moduleId,
    suite: suite.id,
    preview: saved.id,
  })
  await page.reload()
  await sidebar.getByRole('link', { name: 'Open scenario' }).click()
  await inspectActions(page.getByRole('list', { name: 'Saved test steps' }), authoredPath)
  await page.getByRole('link', { name: 'View flow' }).click()
  const graph = page.getByRole('region', { name: 'Saved scenario graph' })
  await expect(graph).toContainText(click)
  const second = graph.getByRole('button', { name: /^2\./ })
  await expect(second).toBeVisible()
  await page.reload()
  await second.click()
  const selected = page.getByRole('region', { name: 'Selected saved step' })
  await expect(selected).toContainText(signatures[1])
  await expect(selected.locator('dd')).toHaveText(control)
  await selected.getByText('Action binding', { exact: true }).click()
  await expect(selected.getByText(actions(locator.id, authoredPath)[1].step.definitionHash)).toBeVisible()
  // A wrapping Selenium label changes the measured height. Selection must not hide the graph.
  await expect(second).toHaveAttribute('aria-pressed', 'true')
  await expect(graph.getByRole('button', { name: /^[1-3]\./ })).toHaveCount(3)
  await page.getByRole('link', { name: 'View steps' }).click()
  await inspectActions(page.getByRole('list', { name: 'Saved test steps' }), authoredPath)
  expect(await readScenario(targetProjectId)).toEqual(saved)
  expect(await prisma.engineNativeArtifact.count({ where })).toBe(0)
  expect(await prisma.testRun.count({ where })).toBe(0)
  return { saved, locator }
}

async function edit(page: Page, targetProjectId: string, engine: Engine) {
  const { saved, locator } = await draft(page, targetProjectId, engine)
  const stale = await page.context().newPage()
  try {
    await stale.goto(page.url())
    const prepare = stale.getByRole('button', { name: 'Prepare native source', exact: true })
    await expect(prepare).toBeEnabled()
    await page.getByRole('link', { name: 'Edit test scenario' }).click()
    await page.getByRole('button', { name: /Continue/ }).click()
    await expect(page.getByRole('tab', { name: 'Linear', selected: true })).toBeVisible()
    const editor = page.getByLabel('Linear step editor')
    await inspectActions(editor, authoredPath)
    await editor.getByRole('button', { name: 'Edit', exact: true }).first().click()
    await page.getByRole('textbox', { name: 'url' }).fill(reviewedPath)
    await page.getByRole('button', { name: 'Save step' }).click()
    await inspectActions(editor, reviewedPath)
    await page.getByRole('tab', { name: 'Graph' }).click()
    await inspectActions(page.getByLabel('Graph step editor'), reviewedPath)
    expect(await readScenario(targetProjectId)).toEqual(saved)
    await page.getByRole('button', { name: 'Save test scenario' }).click()
    await expect
      .poll(async () => (await readScenario(targetProjectId)).updatedAt.getTime())
      .toBeGreaterThan(saved.updatedAt.getTime())
    await prepare.click()
    await expect(stale.locator('main [role="alert"]')).toContainText('The saved scenario changed.')
    expect(await prisma.engineNativeArtifact.count({ where: { targetProjectId } })).toBe(0)
  } finally {
    await stale.close()
  }
  const edited = await readScenario(targetProjectId)
  expect(edited.id).toBe(saved.id)
  expect(edited.TestSuite.map(row => row.id)).toEqual([saved.TestSuite[0].id])
  expect(edited.steps.map(step => JSON.parse(step.invocationJson))).toMatchObject(actions(locator.id, reviewedPath))
  await page.goto('/test-cases/' + edited.id + '?project=' + targetProjectId)
  await inspectActions(page.getByRole('list', { name: 'Saved test steps' }), reviewedPath)
  return edited
}

async function review(page: Page, engine: Engine, edited: Awaited<ReturnType<typeof edit>>) {
  const {
    targetProjectId,
    id: caseId,
    steps,
    TestSuite: [suite],
  } = edited
  const where = { targetProjectId }
  await page.getByRole('button', { name: 'Prepare native source', exact: true }).click()
  const link = page.getByRole('link', { name: 'Download exact source', exact: true })
  await expect(link).toBeVisible()
  const prepared = await prisma.engineNativeArtifact.findFirstOrThrow({ where })
  const artifact: NativeArtifact = JSON.parse(prepared.artifactJson)
  const revision = artifact.cases[0].scenarioRevisionId
  expect(revision).toMatch(new RegExp('^' + caseId + ':[a-f0-9]{64}$'))
  expect(artifact).toMatchObject({
    projectId: targetProjectId,
    engine: engine.toLowerCase(),
    cases: [{ caseId }],
  })
  expect(artifact.stepMappings).toEqual(
    steps.map(step => ({
      caseId,
      scenarioRevisionId: revision,
      stepId: step.id,
      action: JSON.parse(step.invocationJson).step,
    })),
  )
  const source = artifact.files.find(file => file.path.startsWith('tests/'))!
  expect(source.source).toContain(caseId + ': ' + title)
  expect(source.source).toContain(reviewedPath)
  expect(source.source).not.toContain('/history')
  const displayed = page.locator('main pre').filter({ hasText: reviewedPath })
  await expect(displayed).toBeVisible()
  expect(await displayed.textContent()).toBe(source.source)
  const href = await link.getAttribute('href')
  expect(new URL(href!, page.url()).searchParams.get('artifact')).toBe(prepared.artifactHash)
  await page.getByRole('link', { name: 'Start a reviewed run' }).click()
  await expect(page).toHaveURL(/\/test-runs\/create\?project=/)
  const name = page.getByLabel('Name', { exact: true })
  await expect(name).toHaveValue('Review Shop ' + engine)
  await expect(page.getByLabel('Browser Engine')).toHaveText('Chromium')
  await expect(page.getByLabel('Browser Engine')).toBeDisabled()
  await name.fill('Checkout ' + engine)
  await expect(page.getByLabel('Environment', { exact: true })).toHaveText('default')
  await expect(page.getByRole('radio', { name: 'By Test Suites' })).toBeChecked()
  await page.getByRole('button', { name: 'Select test suite(s)' }).click()
  const dialog = page.getByRole('dialog', { name: 'Select Test Suites' })
  const excluded = dialog.getByRole('checkbox', { name: 'Select suite Orders', exact: true })
  await expect(excluded).toBeVisible()
  await expect(excluded).not.toBeChecked()
  await dialog.getByRole('checkbox', { name: 'Select suite ' + suite.name, exact: true }).check()
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('button', { name: 'Review native source', exact: true }).click()
  const start = page.getByRole('button', { name: 'Start reviewed native run', exact: true })
  await expect(start).toBeVisible()
  await expect(start).toBeDisabled()
  await expect(displayed).toBeVisible()
  expect(await displayed.textContent()).toBe(source.source)
  await expect(link).toHaveAttribute('href', href!)
  expect(await prisma.engineNativeArtifact.findMany({ where })).toEqual([prepared])
  expect(await prisma.testRun.count({ where })).toBe(0)
  const consent = page.getByRole('checkbox', { name: /Allow these reviewed tests to change data/ })
  await expect(consent).not.toBeChecked()
  for (const grant of [true, false, true]) {
    await consent.setChecked(grant)
    await expect(start).toBeEnabled({ enabled: grant })
    expect(await prisma.testRun.count({ where })).toBe(0)
  }
  return { start, prepared }
}

async function checkReportIntegrity(page: Page, href: string, testRunId: string, id: string) {
  // Attach a valid metric to a click that never emitted one in this disposable report.
  const injected = JSON.stringify(
    advancedMetricSchema.parse({
      kind: 'accessibility',
      metrics: { violations: [], incomplete: [], violationCount: 0, incompleteCount: 0, passRules: 1 },
    }),
  )
  await page.goto(href)
  const evidence = page.getByLabel('Step evidence')
  async function verifyOriginal() {
    await expect(evidence.getByText(title, { exact: true })).toBeVisible()
    await expect(page.getByText('The current report artifact could not be verified.')).toHaveCount(0)
  }
  async function rejectChange(setChanged: (changed: boolean) => Promise<unknown>) {
    await setChanged(true)
    try {
      await page.reload()
      await expect(page.getByRole('heading', { name: 'Couldn’t verify native report' })).toBeVisible()
      await expect(evidence).toHaveCount(0)
    } finally {
      await setChanged(false)
    }
    await page.reload()
    await verifyOriginal()
  }
  await verifyOriginal()
  for (const [field, value] of [
    ['nativeAdvancedMetricJson', injected],
    ['errorMessage', 'Unexpected click failure'],
  ] as const) {
    await rejectChange(changed =>
      prisma.reportStep.update({
        where: { id, [field]: changed ? null : value },
        data: { [field]: changed ? value : null },
      }),
    )
  }
  await rejectChange(changed =>
    prisma.engineNativeQualificationReceipt.update({
      where: { testRunId, status: changed ? 'COMPLETED' : 'ERROR' },
      data: { status: changed ? 'ERROR' : 'COMPLETED' },
    }),
  )
}

for (const engine of ['PLAYWRIGHT', 'SELENIUM'] as const) {
  test('review, edit and replay the scoped Chat order in ' + engine, async ({ page }) => {
    test.setTimeout(420_000)
    disposableFlowProject()
    const visits: string[] = []
    const site = createServer((request, response) => {
      request.resume()
      if (request.url === '/favicon.ico') return response.writeHead(204).end()
      visits.push(request.method + ' ' + request.url)
      response.setHeader('Content-Type', 'text/html')
      if (request.method === 'POST' && request.url === '/orders')
        return response.end('<!doctype html><title>Order confirmed</title><h1>Order confirmed</h1>')
      if (request.method === 'GET' && request.url === reviewedPath)
        return response.end(
          '<!doctype html><title>Checkout</title><form method="POST" action="/orders"><button aria-label="Place order">Place order</button></form>',
        )
      response.writeHead(404).end()
    })
    try {
      await new Promise<void>((resolve, reject) => {
        site.once('error', reject)
        site.listen(0, '127.0.0.1', resolve)
      })
      const address = site.address()
      if (!address || typeof address === 'string') throw Error('Missing fixture endpoint')
      const origin = 'http://127.0.0.1:' + address.port
      await ensureBuiltInStepDefinitionReadiness(prisma)
      const { targetProjectId, id: environmentId } = await register(page, engine, origin)
      const where = { targetProjectId }
      const edited = await edit(page, targetProjectId, engine)
      const { start, prepared } = await review(page, engine, edited)
      expect(visits).toEqual([])
      const processStreams: string[] = []
      page.on('request', request => {
        if (
          request.resourceType() === 'eventsource' &&
          /\/api\/test-runs\/[^/]+\/logs$/.test(new URL(request.url()).pathname)
        )
          processStreams.push(request.url())
      })
      await start.click()
      await expect(page).toHaveURL(/\/test-runs\/(?!create)[^/?]+/)
      await expect
        .poll(async () => (await prisma.testRun.findFirst({ where }))?.status, { timeout: 180_000 })
        .toBe('COMPLETED')
      const run = await prisma.testRun.findFirstOrThrow({
        where,
        include: { reports: true, engineNativeQualification: true, testCases: true, runtimeCapsule: true },
      })
      const expected = ['GET ' + reviewedPath, 'POST /orders']
      const receipt = run.engineNativeQualification!
      expect(run.result, JSON.stringify({ error: receipt?.errorMessage, result: receipt?.resultJson, visits })).toBe(
        'PASSED',
      )
      expect(visits).toEqual(expected)
      expect(run).toMatchObject({
        name: 'Checkout ' + engine,
        environmentId,
        intent: 'INDEPENDENT',
        runtimeCapsule: null,
        testCases: [{ testCaseId: edited.id, testSuiteId: edited.TestSuite[0].id }],
      })
      expect(receipt).toMatchObject({
        engine: engine.toLowerCase(),
        artifactHash: prepared.artifactHash,
        caseTitle: title,
        targetProjectId,
        environmentId,
      })
      expect(JSON.parse(receipt.targetReviewJson!)).toMatchObject({
        projectId: targetProjectId,
        environmentId,
        baseUrl: origin + '/',
        engine: engine.toLowerCase(),
        artifactHash: prepared.artifactHash,
        allowDataChanges: true,
      })
      expect(run.reports).toHaveLength(1)
      await page.goto('/test-runs/' + run.id + '?project=' + targetProjectId + '#test-run-logs')
      const logs = page.locator('#test-run-logs')
      await expect(logs).toContainText('Native runner completed')
      await expect(logs).toContainText(prepared.artifactHash)
      const reportId = run.reports[0].id
      const records = await prisma.reportStep.findMany({
        where: { reportScenario: { reportFeature: { reportId } } },
        orderBy: { order: 'asc' },
      })
      expect(records.map(row => row.matchLocation)).toEqual(edited.steps.map(step => 'native:' + step.id))
      const statuses = records.map(row => row.status)
      expect(statuses).toEqual(['PASSED', 'PASSED', 'PASSED'])
      const report = '/reports/' + reportId + '?project=' + targetProjectId + '&step=' + records[1].id
      await page.goto(report)
      const evidence = page.getByLabel('Step evidence').getByText(title, { exact: true })
      await expect(evidence).toBeVisible()
      await page.reload()
      await expect(evidence).toBeVisible()
      await replayReviewedFlow(page, run.id, prepared, statuses, address.port)
      await checkReportIntegrity(page, report, run.id, records[1].id)
      expect(processStreams).toEqual([])
      expect(visits).toEqual([...expected, ...expected])
      expect(await prisma.engineNativeArtifact.findMany({ where })).toEqual([prepared])
      expect(await prisma.testRun.count({ where })).toBe(1)
      expect(await prisma.testCase.count({ where })).toBe(2)
      expect(await prisma.qualityJourneyExecutionConsent.count({ where })).toBe(0)
    } finally {
      site.closeAllConnections()
      if (site.listening) await new Promise<void>(resolve => site.close(() => resolve()))
    }
  })
}
