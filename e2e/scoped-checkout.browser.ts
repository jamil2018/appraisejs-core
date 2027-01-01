import { execFile, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rename, rm, readFile, mkdir } from 'node:fs/promises'
import { promisify } from 'node:util'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import prisma from '../src/config/db-config'
import { hashQualityJourneyExecutionValue as hash } from '../src/lib/quality-journey'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'
import { openSourceExport } from './helpers/source-export'

function requireDisposableDatabase() {
  const database = process.env.APPRAISE_E2E_CHAT_JOURNEY_DB
  if (!database || process.env.DATABASE_URL !== 'file:' + database || database.includes('project.db'))
    throw new Error('Scoped checkout requires the disposable chat database.')
}

test('one saved brief keeps its Journey identity through revision, approval, preparation and checkout', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(480_000)
  const targetProjectId = '00000000-0000-4000-8000-000000000444'
  requireDisposableDatabase()
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'appraise-scoped-checkout-'))
  const confirmation = 'Order confirmed for one pen. Order number 1042'
  const mismatch = process.env.APPRAISE_E2E_ORDER_MISMATCH === '1'
  const nativeReview = process.env.APPRAISE_E2E_NATIVE_SOURCE_REVIEW === '1'
  let displayed = confirmation
  let visits = 0
  // The designer prohibits interacting with checkout endpoints. This public demo
  // changes a heading in memory only. It has no form, payment, order API or persistence.
  let deniedRequests = 0
  const site = createServer((request, response) => {
    if (request.method !== 'GET' || request.headers.authorization || request.headers.cookie) {
      deniedRequests++
      return void response.writeHead(405).end()
    }
    if (request.url !== '/demo') return void response.writeHead(404).end()
    visits++
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      .end(`<!doctype html><title>Guest checkout</title><main><h1>Cart: one pen</h1>
      <button type="button">Place order</button><script>
      document.querySelector('button').onclick = () => {
        document.querySelector('h1').textContent = '${displayed}'
      }
      </script></main>`)
  })
  try {
    site.listen(0, '127.0.0.1')
    await once(site, 'listening')
    const address = site.address()
    const baseUrl = checkoutUrl(address)
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/sync-step-definitions.ts'])
    await createTargetProjectFixture(prisma, {
      id: targetProjectId,
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: 'scoped-checkout:' + targetProjectId,
      canonicalPath: workspace,
      displayName: 'Scoped checkout',
      fingerprint: hash(targetProjectId),
      ...(nativeReview ? { automationFramework: 'PLAYWRIGHT' as const } : {}),
    })
    const environment = await prisma.environment.create({ data: { targetProjectId, baseUrl, name: 'Local checkout' } })
    await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
    await page.goto('/conversations/new?project=' + targetProjectId)
    const composer = page.getByRole('textbox', { name: 'Message the assistant' })
    await composer.fill('Test guest checkout')
    await composer.press('Enter')
    const brief = page.getByRole('textbox', { name: 'What do you want to validate?' })
    await expect(brief).toHaveValue('Test guest checkout')
    await brief.fill('Check guest checkout and its order confirmation. Click Place order. Use no personal data.')
    const chatUrl = page.url()
    await composer.fill('Start journey')
    await composer.press('Enter')
    await expect(page).toHaveURL(/\/quality-journeys\/qjy_[^/?]+\?project=/)
    const { id: journeyId } = await prisma.qualityJourney.findFirstOrThrow({ where: { targetProjectId } })
    const where = { journeyId, targetProjectId }
    const journeyUrl = `/quality-journeys/${journeyId}?project=${targetProjectId}`
    await expect(page).toHaveURL(journeyUrl)
    await page.goto(chatUrl)
    await expect(page).toHaveURL(journeyUrl)
    const permission = page.getByRole('region', { name: 'Page access' })
    await expect(permission).toContainText(baseUrl)
    expect(visits).toBe(0)
    await permission.getByRole('button', { name: 'Allow exploration and sharing' }).click()
    const criteria = page.getByRole('region', { name: 'Acceptance criteria review' })
    await expect(criteria).toContainText('Order confirmed for one pen')
    await expect(criteria).not.toContainText('1042')
    await criteria.getByRole('button', { name: 'Request change: Click “Place order” in the main area.' }).click()
    await page.getByRole('textbox', { name: 'Your requested change' }).fill('Also check that I get an order number.')
    await page.getByRole('button', { name: 'Send change', exact: true }).click()
    await expect(criteria).toContainText(confirmation)
    expect(await prisma.qualityJourneyArtifact.count({ where: { ...where, kind: 'ANALYSIS_REVISION_FEEDBACK' } })).toBe(
      1,
    )
    expect(await prisma.qualityJourneyAnalysisDecision.count({ where: { journeyId } })).toBe(0)
    await page.getByRole('button', { name: 'Approve criteria' }).click()
    await expect(page.getByText('Test approach revision 2 approved.', { exact: true })).toBeVisible()
    const revisions = await prisma.qualityJourneyAnalysisRevision.findMany({
      where: { journeyId },
      orderBy: { revision: 'asc' },
    })
    expect(revisions).toHaveLength(2)
    expect(await prisma.qualityJourneyAnalysisDecision.findMany({ where: { journeyId } })).toMatchObject([
      { analysisRevisionId: revisions[1].id, decision: 'APPROVED' },
    ])
    expect(await prisma.qualityJourneyPreparedRuntimeCapsule.count({ where })).toBe(0)
    const review = page.getByRole('button', { name: 'Approve pending scenarios', exact: true })
    await expect(review).toBeVisible()
    const portfolio = await prisma.qualityJourneyScenarioPortfolioRevision.findFirstOrThrow({
      where,
      include: { scenarios: true },
    })
    expect(portfolio.scenarios).toHaveLength(1)
    const scenario = portfolio.scenarios[0]
    expect(JSON.parse(scenario.behavioralIntentJson)).toMatchObject({
      steps: [
        { action: 'Open /demo as a visitor' },
        { action: 'Click “Place order”', expected: '“' + confirmation + '” is visible.' },
      ],
      coverageChecks: [{ criterionIndex: 0, actionStepIndex: 1, assertionStepIndex: 1 }],
    })
    await review.click()
    await expect(page.getByText('Inspect prepared actions', { exact: true })).toBeVisible()
    expect(
      await prisma.qualityJourneyScenarioDecision.findMany({ where: { portfolioRevision: { journeyId } } }),
    ).toMatchObject([{ scenarioRevisionId: scenario.scenarioRevisionId, decision: 'APPROVED' }])
    expect(
      await prisma.journeyDesignCheckpoint.count({
        where: { journeyId, operation: 'preparation_recheck', status: 'VERIFIED' },
      }),
    ).toBe(1)
    const prepared = await prisma.qualityJourneyPreparedRuntimeCapsule.findMany({ where })
    expect(prepared).toHaveLength(1)
    const { steps } = JSON.parse(prepared[0].manifestJson)
    expect(steps.map((step: { operation: { id: string } }) => step.operation.id)).toEqual([
      'browser.navigation.goto',
      'browser.navigation.assertion.assert.url.route.equals',
      'browser.mouse.click',
      'browser.synchronization.wait.for.element.state',
      'browser.assertions.visible',
      'browser.text.assertion.assert.element.equals.text',
    ])
    expect(steps[0].parameters).toEqual([{ name: 'url', type: 'string', value: baseUrl }])
    expect(steps[5].parameters).toContainEqual({ name: 'elementText', type: 'string', value: confirmation })
    expect(await prisma.qualityJourneyExecutionConsent.count({ where })).toBe(0)
    if (nativeReview) {
      const panel = await openSourceExport(page)
      await expect(panel.getByText('Project engine: playwright')).toBeVisible()
      await expect(panel.getByRole('link', { name: 'Download exact retained source' })).toHaveCount(0)
      await panel.getByRole('button', { name: 'Prepare and review native source' }).click()
      await expect(panel.getByRole('link', { name: 'Download exact retained source' })).toBeVisible()
      await expect(panel.locator('pre')).toContainText('test(')
      const download = page.waitForEvent('download')
      await panel.getByRole('link', { name: 'Download exact retained source' }).click()
      const archive = path.join(workspace, 'native-reviewed.zip')
      await (await download).saveAs(archive)
      const extracted = path.join(workspace, 'reviewed-native')
      await mkdir(extracted)
      const run = promisify(execFile)
      await run('unzip', ['-q', archive, '-d', extracted])
      const bound = await prisma.engineNativeJourneyBinding.findFirstOrThrow({
        where: { journeyId, targetProjectId },
        include: { artifact: true },
      })
      const stored = JSON.parse(bound.artifact.artifactJson)
      for (const file of stored.files) expect(await readFile(path.join(extracted, file.path), 'utf8')).toBe(file.source)
      expect(stored.engine).toBe('playwright')
      expect(stored.stepMappings).toHaveLength(steps.length)
      await run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: extracted, timeout: 120000 })
      const cli = path.join(extracted, 'node_modules', '@playwright', 'test', 'cli.js')
      const nativeRun = () =>
        new Promise<number>((resolve, reject) =>
          execFile(
            process.execPath,
            [cli, 'test'],
            {
              cwd: extracted,
              timeout: 120000,
              env: { ...process.env, APPRAISE_BASE_URL: baseUrl, APPRAISE_ALLOW_CHANGES: 'true' },
            },
            (error, stdout, stderr) => {
              if (error && typeof error.code !== 'number') reject(error)
              else if (error && error.code !== 1) reject(Error(stdout + '\n' + stderr))
              else resolve(typeof error?.code === 'number' ? error.code : 0)
            },
          ),
        )
      expect(await nativeRun()).toBe(0)
      displayed = 'Changed checkout confirmation'
      expect(await nativeRun()).toBe(1)
      for (const file of stored.files) expect(await readFile(path.join(extracted, file.path), 'utf8')).toBe(file.source)
      expect(await prisma.qualityJourneyExecutionConsent.count({ where })).toBe(0)
      expect(await prisma.qualityJourneyExecutionCycle.count({ where })).toBe(0)
      expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(0)
      return
    }

    const beforeRun = visits
    // Reopen the original saved chat and verify its reviewed scope survived preparation.
    await page.goto(chatUrl)
    await expect(page).toHaveURL(journeyUrl)
    const runPermission = page.getByRole('article', { name: 'Run permission', exact: true })
    const loadLatest = runPermission.getByRole('button', { name: 'Load latest Journey' })
    const requestRun = runPermission.getByRole('button', { name: 'Review run permission' })
    await expect(loadLatest.or(requestRun)).toBeVisible()
    if (await loadLatest.isVisible()) await loadLatest.click()
    await expect(requestRun).toBeEnabled()
    await composer.fill('Review run permission')
    await composer.press('Enter')
    const reviewCard = runPermission.filter({ has: page.getByRole('region', { name: 'Reviewed run scope' }) })
    const refreshReview = reviewCard.getByRole('button', { name: 'Load latest Journey' })
    const allow = reviewCard.getByRole('button', { name: 'Allow and run these tests' })
    await expect(refreshReview.or(allow)).toBeVisible()
    if (await refreshReview.isVisible()) await refreshReview.click()
    await expect(allow).toBeEnabled()
    const scope = reviewCard.getByRole('region', { name: 'Reviewed run scope' })
    await scope.getByText('Details', { exact: true }).click()
    await expect(scope).toContainText(prepared[0].id)
    const consent = await prisma.qualityJourneyExecutionConsent.findFirstOrThrow({ where })
    await expect(scope).toContainText(consent.scopeHash)
    expect(consent).toMatchObject({ status: 'REQUESTED', grantedAt: null, usedAt: null })
    expect(JSON.parse(consent.scopeJson)).toMatchObject({
      checkpoint: 'START_EXECUTION:' + environment.id + ':CHROMIUM',
      preparedRuntimeCapsuleIds: [prepared[0].id],
    })
    expect(await prisma.qualityJourneyExecutionCycle.count({ where })).toBe(0)
    expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(0)
    expect(visits).toBe(beforeRun)
    if (mismatch) displayed = confirmation.replace('1042', '1047')
    await composer.fill('Allow and run these tests')
    await composer.press('Enter')
    await expect.poll(() => visits).toBe(beforeRun + 1)
    const cycles = await prisma.qualityJourneyExecutionCycle.findMany({ where, include: { testRuns: true } })
    expect(cycles).toHaveLength(1)
    expect(cycles[0].testRuns).toHaveLength(1)
    const { testRunId } = cycles[0].testRuns[0]
    await expect
      .poll(() => prisma.testRun.findUniqueOrThrow({ where: { id: testRunId } }))
      .toMatchObject({ status: 'COMPLETED', result: mismatch ? 'FAILED' : 'PASSED', evidenceHealth: 'valid' })
    await expect(page.getByRole('article', { name: 'Result and evidence' })).toContainText(
      mismatch ? 'Failed' : 'Passed',
    )
    const receipt = await prisma.qualityJourneyExecutionEvidenceReceipt.findFirstOrThrow({
      where: { executionCycleId: cycles[0].id, testRunId },
    })
    expect(receipt.receiptHash).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(await prisma.qualityJourneyExecutionConsent.findMany({ where })).toMatchObject([
      {
        id: consent.id,
        status: 'CONSUMED',
        scopeHash: consent.scopeHash,
        executionCycleId: cycles[0].id,
        grantSource: 'UI',
      },
    ])
    await checkRunSteps(testRunId, targetProjectId, steps.length, mismatch)
    expect(await prisma.qualityJourney.count({ where: { targetProjectId } })).toBe(1)
    expect(visits).toBe(beforeRun + 1)
    expect(deniedRequests).toBe(0)
    const retry = requestedRetry(mismatch)
    if (retry) {
      displayed = confirmation
      await retry(page, cycles[0].id, targetProjectId, testRunId, steps.length)
      // The rerun used the prepared test again, so that test can still be exported.
      await page.goto(journeyUrl + '&view=timeline')
      await runExportedCheckout(page, workspace, false)
      return
    }
    if (mismatch) {
      await expect(page.getByRole('group', { name: 'What went wrong' }).first()).toContainText('Likely a bug')
      await askInJourneyChat(page, confirmation)
    }
    await runExportedCheckout(page, workspace, mismatch)
    await closeAndCheckDecision(page, mismatch)
    await readFromReports(page, targetProjectId, mismatch)
    await page.goto(chatUrl)
    await expect(page.getByRole('heading', { name: 'Journey Report', exact: true })).toBeVisible()
    await checkMissingEvidence(page, testRunId)
  } finally {
    if (site.listening) await new Promise<void>(resolve => site.close(() => resolve()))
    await rm(workspace, { recursive: true, force: true })
  }
})

async function checkRunSteps(testRunId: string, targetProjectId: string, stepCount: number, mismatch: boolean) {
  const results = await prisma.reportStep.findMany({
    where: { reportScenario: { reportFeature: { report: { testRunId, targetProjectId } } } },
  })
  expect(results).toHaveLength(stepCount)
  expect(results.every(step => step.status === 'PASSED')).toBe(!mismatch)
  if (mismatch)
    expect(results.filter(step => step.status === 'FAILED')).toMatchObject([
      { name: expect.stringContaining('assert element equals text') },
    ])
}

/** The Journey's own chat already knows which run just failed. */
async function askInJourneyChat(page: Page, expected: string) {
  const question = page.getByRole('textbox', { name: 'Message the assistant' })
  await question.fill('Why did it fail?')
  await question.press('Enter')
  const answer = page.locator('li[data-role="APPRAISE"]').last()
  await expect(answer).toContainText(expected)
  await expect(answer).not.toContainText('Which run')
  await expect(answer).toContainText('failed. Likely a bug.')
  await expect(answer).not.toContainText(/sha256|scenario-|qj[a-z]+_/)
  await expect(answer).toBeInViewport()
}

/** One approved step became several browser actions here. Its failure must stay explainable and rerunnable. */
async function rerunFromChat(page: Page, _source: string, targetProjectId: string, testRunId: string) {
  const step = await prisma.reportStep.findFirstOrThrow({
    where: { status: 'FAILED', reportScenario: { reportFeature: { report: { testRunId, targetProjectId } } } },
    include: { reportScenario: { include: { reportFeature: true } } },
  })
  const reader = await page.context().newPage()
  const { reportId } = step.reportScenario.reportFeature
  await reader.goto(`/reports/${reportId}?project=${targetProjectId}&step=${step.id}#step-evidence`)
  await reader.getByRole('button', { name: 'Explain this failure' }).click()
  await expect(reader.getByRole('region', { name: 'Failure explanation' })).toContainText('Order number 1042')

  await reader.goto(`/conversations/new?project=${targetProjectId}`)
  const replies = reader.getByRole('list', { name: 'Messages' }).locator('li[data-role="APPRAISE"]')
  const composer = reader.getByRole('textbox', { name: 'Message the assistant' })
  const ask = async (request: string) => {
    const index = await replies.count()
    await composer.fill(request)
    await composer.press('Enter')
    await expect(replies).toHaveCount(index + 1)
    return replies.nth(index)
  }
  await ask('Show recent failed runs')
  await reader.reload()
  await expect(await ask('Why did it fail?')).toContainText('Order number 1042')
  const review = await ask('Rerun that check')
  const chat = reader.url()
  await expect(review.getByRole('region', { name: 'Rerun approved check' })).toContainText('Click “Place order”')
  // General approval is an ordinary message for the AI, so it never starts the rerun.
  await composer.fill('Looks good')
  await composer.press('Enter')
  await expect(reader.getByText(/Connect ChatGPT in Integrations/)).toBeVisible()
  expect(await prisma.qualityJourneyExecutionConsent.count({ where: { targetProjectId } })).toBe(1)
  await ask('Allow and rerun')
  const rerun = reader.getByRole('region', { name: 'Rerun', exact: true }).last()
  await expect(rerun.getByRole('region', { name: 'Run cockpit' })).toBeVisible()
  await expect
    .poll(() => prisma.testRun.findMany({ where: { targetProjectId, id: { not: testRunId } } }))
    .toMatchObject([{ status: 'COMPLETED', result: 'PASSED', evidenceHealth: 'valid' }])
  const retry = await prisma.testRun.findFirstOrThrow({
    where: { targetProjectId, id: { not: testRunId } },
    select: { id: true, reports: { select: { id: true } } },
  })
  expect(retry.reports).toHaveLength(1)
  const checkCard = async () => {
    await expect(rerun).toContainText('The rerun passed.')
    await expect(rerun.getByRole('link', { name: 'View rerun' })).toHaveAttribute(
      'href',
      `/test-runs/${retry.id}?project=${targetProjectId}`,
    )
    await expect(rerun.getByRole('link', { name: 'Open report' })).toHaveAttribute(
      'href',
      `/reports/${retry.reports[0].id}?project=${targetProjectId}`,
    )
  }
  await checkCard()
  expect(reader.url()).toBe(chat)
  await reader.reload()
  await checkCard()
  expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(2)
  await reader.close()
}

/** Downloads the finished Journey's order test from its results and runs it as a separate program. */
async function runExportedCheckout(page: Page, workspace: string, mismatch: boolean) {
  await page.locator('summary').filter({ hasText: 'Test preparation' }).click()
  const panel = await openSourceExport(page)
  await panel.getByRole('combobox', { name: 'Export framework' }).selectOption('playwright')
  const downloading = page.waitForEvent('download')
  await panel.getByRole('link', { name: 'Download prepared source' }).click()
  const file = path.join(workspace, 'order.cjs')
  await (await downloading).saveAs(file)
  const output = await new Promise<string>(done =>
    execFile(process.execPath, [file, path.resolve('package.json')], { timeout: 60_000 }, (_, stdout) => done(stdout)),
  )
  expect(JSON.parse(output).status).toBe(mismatch ? 'FAILED' : 'PASSED')
}

async function closeAndCheckDecision(page: Page, mismatch: boolean) {
  await expect(page.getByText('Draft results · Pending human review')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Journey Report', exact: true })).toHaveCount(0)
  if (mismatch) {
    const close = page.getByRole('button', { name: 'Accept risks and close journey' })
    await expect(close).toBeDisabled()
    await page
      .getByRole('textbox', { name: 'Risk acceptance rationale' })
      .fill('Preserve the checkout mismatch for investigation.')
    await page.getByRole('region', { name: 'Terminal journey review' }).getByRole('checkbox').check()
    await close.click()
  } else await page.getByRole('button', { name: 'Approve report and close journey' }).click()
  const final = page.getByRole('heading', { name: 'Journey Report', exact: true })
  await expect(final).toBeVisible()
  await expect(
    page.getByRole('heading', { name: mismatch ? 'The requirement failed' : 'The requirement passed' }),
  ).toBeVisible()
  await page.getByRole('link', { name: 'View Journey timeline' }).click()
  await expect(page.getByRole('link', { name: 'View Journey Report' })).toBeVisible()
}

async function readFromReports(page: Page, targetProjectId: string, mismatch: boolean) {
  const reader = await page.context().newPage()
  await reader.setViewportSize({ width: 390, height: 844 })
  const heading = reader.getByRole('heading', { name: 'Journey Report', exact: true })
  await reader.goto('/reports?project=' + targetProjectId)
  await reader.getByRole('region', { name: 'Journey Reports' }).getByRole('link').click()
  await expect(heading).toBeVisible()
  await reader.reload()
  await verifyHistory(reader)
  await expect(heading).toBeVisible()
  const requirement = reader.getByRole('region', { name: 'Requirements and tests' })
  expect(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  // The history was read after a reload, so every requirement is closed again.
  await requirement.locator('summary').first().click()
  await expect(requirement.getByRole('link', { name: /Place order/ })).toBeVisible()
  if (mismatch) {
    await openSection(reader, 'Execution history')
    await expect(reader.getByText(/^Closed with risks accepted/)).toBeVisible()
    await expect(reader.getByRole('region', { name: 'What failed' })).toContainText('Likely a bug')
    await expect(reader.getByText('Review observation · Checkout displayed order #1047.').first()).toBeVisible()
    await expect(reader.getByText(/Approved expectation .*1042/).first()).toBeVisible()
    await reader
      .getByRole('link', { name: /· failed$/ })
      .first()
      .click()
  } else {
    await expect(reader.getByText('Recorded observation · Checkout displayed order #1042.')).toBeVisible()
    await reader.getByRole('link', { name: 'View assertion step' }).click()
  }
  await expect(reader.getByRole('heading', { name: /Test Run Report/ })).toBeVisible()
  await expect(reader.locator('#step-evidence')).toBeVisible()
  await reader.close()
}

async function checkMissingEvidence(page: Page, testRunId: string) {
  const { reportPath } = await prisma.testRun.findUniqueOrThrow({ where: { id: testRunId } })
  if (!reportPath || !path.relative(path.join(process.cwd(), '.appraisejs'), reportPath).startsWith('e2e-chat-'))
    throw new Error('Expected report in the disposable app.')
  const stash = reportPath + '.withheld'
  await rename(reportPath, stash)
  try {
    await page.reload()
    await expect(page.getByRole('heading', { name: 'The requirement was not confirmed' })).toBeVisible()
    await expect(page.getByText('Unverified', { exact: true }).first()).toBeVisible()
    await openSection(page, 'Execution history')
    await expect(page.getByRole('link', { name: 'Open Test Run Report' }).first()).toBeVisible()
  } finally {
    await rename(stash, reportPath)
  }
}

/** Supporting detail is closed until someone asks for it. */
async function openSection(page: Page, name: string) {
  const section = page.getByRole('region', { name, exact: true })
  const details = section.locator('details').first()
  if ((await details.getAttribute('open')) === null) await section.locator('summary').first().click()
  await expect(details).toHaveAttribute('open')
  return section
}

async function verifyHistory(reader: Page) {
  const history = await openSection(reader, 'Execution history')
  await openSection(reader, 'Changed files')
  const approvals = await openSection(reader, 'Brief and approvals')
  await expect(approvals.getByText('Approved revision 2', { exact: true })).toBeVisible()
  await expect(history.getByRole('link', { name: 'Open Test Run Report' })).toHaveCount(1)
  await expect(reader.getByRole('region', { name: 'Changed files' })).toContainText('2 runtime files')
  await expect(reader.getByText(/Summed runner time · [0-9]/)).toBeVisible()
  await expect(reader.getByText(/1 run started .*0 retry cycles started/)).toBeVisible()
  const requirements = reader.getByRole('region', { name: 'Requirements and tests' })
  await requirements.locator('summary').first().click()
  await reader.getByText('Scenario and steps').first().click()
  await expect(reader.getByText(/checkout · revision 2 · Prepared for execution/)).toBeVisible()
  const report = reader
    .locator('article')
    .filter({ has: reader.getByRole('heading', { name: 'Journey Report', exact: true }) })
  await expect(report.getByText('Guest checkout tests', { exact: true })).toBeVisible()
  await expect(report.getByRole('region', { name: 'Original brief' })).toContainText(
    'Check guest checkout and its order confirmation. Click Place order. Use no personal data.',
  )
  const reportUrl = reader.url()
  await report.getByRole('link', { name: 'View full saved brief' }).click()
  await expect(reader).toHaveURL(/\/artifacts\/REQUIREMENT_REVISION/)
  await expect(reader.getByRole('heading', { name: 'Original brief' })).toBeVisible()
  await expect(
    reader.getByText('Check guest checkout and its order confirmation. Click Place order. Use no personal data.', {
      exact: true,
    }),
  ).toBeVisible()
  await reader.goBack()
  await expect(reader).toHaveURL(reportUrl)
  await expect(report).toBeVisible()
  await reader.reload()
  await openSection(reader, 'Changed files')
  await inspectRuntimeFiles(reader)
}

async function inspectRuntimeFiles(reader: Page) {
  const files = reader.getByRole('region', { name: 'Changed files' })
  await files.getByText('Gherkin feature').first().click()
  await files.getByText('Step bindings').first().click()
  await expect(files.getByLabel('Feature code excerpt').first()).toContainText('Then Open /demo as a visitor')
  const binding = files.getByLabel('Binding code excerpt').first()
  await expect(binding).toContainText('registrations["Then"]')
  await expect(binding).not.toContainText('dispatch(this')
  await expect(files).toContainText('Repository changes unavailable')
}

async function retryCheckout(page: Page, source: string, targetProjectId: string, first: string, count: number) {
  await expect(page.getByText('Draft results · Pending human review')).toBeVisible()
  await page.getByText('Run details and reruns', { exact: true }).click()
  await page.getByText('Propose a rerun', { exact: true }).click()
  const activity = page.getByRole('region', { name: 'Execution cycle ' + source })
  await activity.getByRole('checkbox').check()
  await activity.getByRole('textbox', { name: 'Reason for rerun' }).fill('Verify the corrected order number.')
  await activity.getByRole('button', { name: 'Propose selected rerun' }).click()
  page.setDefaultTimeout(30000)
  await page.getByRole('button', { name: 'Approve this rerun scope' }).first().click()
  const start = page.getByRole('button', { name: 'Start approved rerun' }).first()
  await start.click()
  await page.getByRole('button', { name: 'Allow these tests', exact: true }).first().click()
  await expect(page.getByText('Permission granted', { exact: true }).first()).toBeVisible()
  await start.click()
  const where = { predecessorExecutionCycleId: source }
  await expect.poll(() => prisma.qualityJourneyExecutionCycle.count({ where })).toBe(1)
  const next = await prisma.qualityJourneyExecutionCycle.findFirstOrThrow({ where, include: { testRuns: true } })
  const id = next.testRuns[0].testRunId
  await page.reload()
  const retry = page
    .getByRole('article', { name: 'Activity' })
    .getByRole('button', { name: 'Allow discovery and run retry' })
  await expect(retry).toBeVisible()
  expect(await prisma.testRun.findUniqueOrThrow({ where: { id } })).toMatchObject({
    status: 'QUEUED',
    result: 'PENDING',
  })
  await retry.click()
  await expect
    .poll(() => prisma.testRun.findUnique({ where: { id } }))
    .toMatchObject({ status: 'COMPLETED', result: 'PASSED', evidenceHealth: 'valid' })
  expect(
    await prisma.journeyDesignCheckpoint.findMany({
      where: { runId: next.id, operation: 'rerun_discovery' },
      orderBy: { createdAt: 'asc' },
    }),
  ).toMatchObject([{ status: 'AUTHORIZED' }, { status: 'COMPLETED' }])
  expect(await prisma.qualityJourneyExecutionConsent.count({ where: { targetProjectId, status: 'CONSUMED' } })).toBe(2)
  await expect
    .poll(() =>
      prisma.qualityJourneyExecutionEvidenceReceipt.count({ where: { executionCycleId: next.id, testRunId: id } }),
    )
    .toBe(1)
  const discovery = await prisma.qualityJourneyArtifact.findFirstOrThrow({
    where: { targetProjectId, cycleId: next.cycleId, kind: 'RERUN_DISCOVERY' },
  })
  expect(JSON.parse(discovery.artifactJson)).toMatchObject({ executionCycleId: next.id, status: 'COMPLETED' })
  expect(
    await prisma.journeyVerification.count({ where: { runId: next.id, targetProjectId, status: 'VERIFIED' } }),
  ).toBe(1)
  await checkRunSteps(id, targetProjectId, count, false)
  await checkRunSteps(first, targetProjectId, count, true)
  await closeAndCheckDecision(page, false)
  const reader = await page.context().newPage()
  await reader.goto('/reports?project=' + targetProjectId)
  await reader.getByRole('region', { name: 'Journey Reports' }).getByRole('link').click()
  await expect(reader.getByRole('heading', { name: 'Journey Report', exact: true })).toBeVisible()
  await reader.reload()
  const history = await openSection(reader, 'Execution history')
  await openSection(reader, 'Changed files')
  const links = history.getByRole('link', { name: 'Open Test Run Report' })
  await expect(links).toHaveCount(2)
  await expect(reader.locator('summary').filter({ hasText: 'Place order' }).first()).toContainText(
    '“Order confirmed for one pen. Order number 1042” is visible.',
  )
  await expect(history.getByText(/Approved expectation .*1042/)).toBeVisible()
  await expect(history.getByText(/Review observation .*1047/)).toBeVisible()
  await expect(history).toContainText('Passed')
  await expect(history).toContainText('Retry of cycle 1')
  await expect(reader.getByText(/2 runs started .*1 retry cycle started/)).toBeVisible()
  await expect(reader.getByText(/Summed runner time · [0-9]/)).toBeVisible()
  await expect(history.getByText(/Runner time [0-9]/)).toHaveCount(2)
  // The rerun passed. The first failure stays in the history and does not count here.
  const result = reader.getByRole('region', { name: 'Result', exact: true })
  await expect(result).toContainText('1/1')
  await expect(result.getByRole('heading', { name: 'The requirement passed' })).toBeVisible()
  await expect(reader.getByRole('region', { name: 'What failed' })).toHaveCount(0)
  await expect(reader.getByRole('region', { name: 'Changed files' })).toContainText('4 runtime files')
  await inspectRuntimeFiles(reader)
  for (const [index, run] of [first, id].entries()) {
    const report = await prisma.report.findFirstOrThrow({ where: { testRunId: run, targetProjectId } })
    // Going back restores the page with its details closed again.
    await openSection(reader, 'Execution history')
    await expect(links.nth(index)).toHaveAttribute('href', new RegExp(report.id))
    await expect(history.getByRole('link', { name: 'Run details' }).nth(index)).toHaveAttribute('href', new RegExp(run))
    const requirement = reader.locator('summary').filter({ hasText: 'Place order' }).first()
    if (index === 1 && !(await reader.getByRole('link', { name: 'View assertion step' }).first().isVisible()))
      await requirement.click()
    const proof =
      index === 0
        ? history.getByRole('link', { name: /· failed$/ }).first()
        : reader.getByRole('link', { name: 'View assertion step' }).first()
    await expect(proof).toHaveAttribute('href', new RegExp(report.id))
    await proof.click()
    await expect(reader.getByRole('heading', { name: /Test Run Report/ })).toBeVisible()
    await expect(reader.locator('#step-evidence')).toBeVisible()
    await reader.goBack()
  }
  expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(2)
  await reader.close()
}

function requestedRetry(mismatch: boolean) {
  if (!mismatch) return
  if (process.env.APPRAISE_E2E_CHAT_RERUN === '1') return rerunFromChat
  if (process.env.APPRAISE_E2E_RETRY === '1') return retryCheckout
}

function checkoutUrl(address: ReturnType<ReturnType<typeof createServer>['address']>) {
  if (!address || typeof address === 'string') throw new Error('Expected an owned checkout listener.')
  return 'http://127.0.0.1:' + address.port + '/demo'
}
