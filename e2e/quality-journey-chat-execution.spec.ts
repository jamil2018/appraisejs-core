import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rename, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { expect, test } from '@playwright/test'
import type { BrowserContext, FrameLocator, Locator, Page } from '@playwright/test'

// A cold sealed capsule starts a second Chromium process before visiting the local fixture.
const capsuleStartTimeout = 45_000

function journeyFixture<T>(fixture: 'chat-execution' | 'analysis', ...args: string[]): T {
  const output = execFileSync(
    process.execPath,
    ['--import', 'tsx', `e2e/helpers/quality-journey-${fixture}-fixture.ts`, ...args],
    { encoding: 'utf8' },
  )
  const prefix = 'APPRAISE_E2E_FIXTURE='
  const result = output.split('\n').find(line => line.startsWith(prefix))
  if (!result) throw new Error('The Journey fixture did not return its saved scope.')
  return JSON.parse(result.slice(prefix.length)) as T
}

async function tabToEmbeddedLink(page: Page, link: Locator, limit: number) {
  for (let tab = 0; tab < limit && !(await link.evaluate(element => element === document.activeElement)); tab++) {
    await page.keyboard.press('Tab')
  }
  await expect(link).toBeFocused()
}

async function followHistoricalAssertion(
  page: Page,
  frame: FrameLocator,
  tabLimit: number,
  revised: { revisedAssertion: string; decisionId: string },
) {
  const failedStep = frame.getByRole('link', { name: /Failed step.*Order number:/ })
  await expect(failedStep).toBeVisible()
  await tabToEmbeddedLink(page, failedStep, tabLimit)
  await page.keyboard.press('Enter')
  const evidence = frame.getByRole('region', { name: 'Step evidence' })
  await expect(evidence).toContainText('Order number:')
  const assertionLink = evidence.getByRole('link', { name: 'View approved assertion' })
  await assertionLink.focus()
  await expect(assertionLink).toBeFocused()
  await page.keyboard.press('Enter')
  const assertion = frame.getByRole('region', { name: 'Approved scenario and assertion' })
  await expect(assertion).toBeFocused()
  await expect(assertion).toContainText('scenario-r1')
  await expect(assertion).toContainText('Assert element equals text for locator checkout-confirmation')
  await expect(assertion).toContainText('Order number:')
  await expect(assertion).toContainText('decision-execution')
  await expect(assertion).not.toContainText(revised.revisedAssertion)
  await expect(assertion).not.toContainText(revised.decisionId)
  const back = evidence.getByRole('link', { name: 'Back to report' })
  await back.focus()
  await page.keyboard.press('Enter')
  await expect(frame.getByRole('heading', { name: /Test Run Report/ })).toBeVisible()
  await expect(failedStep).toBeFocused()
}

async function verifyMissingSealedReport(
  context: BrowserContext,
  baseURL: string,
  evidenceHref: string,
  testRunId: string,
  targetProjectId: string,
) {
  const sealedReport = journeyFixture<{ absolutePath: string }>(
    'chat-execution',
    'report-path',
    testRunId,
    targetProjectId,
  )
  const missingReportPath = `${sealedReport.absolutePath}.missing-${randomUUID()}`
  const missingEvidencePage = await context.newPage()
  let reportHidden = false
  try {
    await rename(sealedReport.absolutePath, missingReportPath)
    reportHidden = true
    await missingEvidencePage.goto(new URL(evidenceHref, baseURL).toString())
    const invalidStep = missingEvidencePage.getByRole('region', { name: 'Step evidence' })
    await expect(invalidStep).toContainText('The approved assertion could not be verified')
    await expect(invalidStep.getByRole('link', { name: 'View approved assertion' })).toHaveCount(0)
    await expect(invalidStep.getByRole('region', { name: 'Approved scenario and assertion' })).toHaveCount(0)
  } finally {
    if (reportHidden) await rename(missingReportPath, sealedReport.absolutePath)
    await missingEvidencePage.close()
  }
}

test('saved checkout chat restores one authorized failing attempt and its scoped evidence', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(180_000)
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl?.startsWith('file:') || databaseUrl.includes('project.db')) {
    throw new Error('The checkout fixture requires a disposable SQLite database.')
  }
  const client = new PrismaClient({ datasources: { db: { url: `${databaseUrl}?connection_limit=1` } } })
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'appraise-chat-checkout-'))
  let checkoutVisits = 0
  let releaseCheckout: () => void = () => undefined
  const checkoutResponse = new Promise<void>(resolve => {
    releaseCheckout = resolve
  })
  const target = createServer(async (request, response) => {
    if (request.url !== '/checkout') {
      response.writeHead(404).end()
      return
    }
    checkoutVisits++
    await checkoutResponse
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(
        '<!doctype html><title>Order confirmed</title><main id="confirmation"><h1>Order confirmed</h1><p>Your purchase was successful.</p></main>',
      )
  })

  try {
    await new Promise<void>((resolve, reject) => {
      target.once('error', reject)
      target.listen(0, '127.0.0.1', resolve)
    })
    const address = target.address()
    if (!address || typeof address === 'string') throw new Error('Checkout fixture has no local address.')
    const targetUrl = `http://127.0.0.1:${address.port}/checkout`
    const prepared = journeyFixture<{
      targetProjectId: string
      journeyId: string
      conversationId: string
      testCaseId: string
      preparedRuntimeCapsuleIds: string[]
    }>('chat-execution', 'seed', workspace, targetUrl)
    const { targetProjectId, journeyId, conversationId } = prepared
    const where = { targetProjectId, journeyId }
    await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
    const chatPath = `/conversations/${conversationId}`
    const chatUrl = `${chatPath}?project=${targetProjectId}`
    await page.goto(chatUrl)
    const navigation = page.locator('#workspace-navigation-pane')
    const leftResize = navigation.getByRole('separator', { name: 'Resize left sidebar' })
    await leftResize.press('Home')
    const initialLeftWidth = Number(await leftResize.getAttribute('aria-valuenow'))
    await expect(navigation).toHaveCSS('width', `${initialLeftWidth}px`)
    const brand = navigation.getByRole('link', { name: 'AppraiseJS home' })
    await expect(brand.getByText('Appraise', { exact: true })).toBeInViewport({ ratio: 1 })
    await leftResize.press('ArrowRight')
    await expect(leftResize).toHaveAttribute('aria-valuenow', String(initialLeftWidth + 16))
    const search = navigation.getByRole('button', { name: 'Search chats and Journeys' })
    const controlsAfterSearch = await search.evaluate(element =>
      Array.from(element.parentElement!.children)
        .slice(Array.from(element.parentElement!.children).indexOf(element) + 1)
        .map(control => control.getAttribute('aria-label')),
    )
    expect(controlsAfterSearch).toEqual(['Open Command Palette', 'Collapse sidebar'])
    await navigation.getByRole('button', { name: 'Collapse sidebar' }).click()
    await expect(navigation).toBeHidden()
    const expand = page.getByRole('button', { name: 'Expand sidebar' })
    const rail = page.getByRole('navigation', { name: 'App sections' })
    const [railBox, expandBox] = await Promise.all([rail.boundingBox(), expand.boundingBox()])
    expect(expandBox!.x).toBeGreaterThanOrEqual(railBox!.x)
    expect(expandBox!.x + expandBox!.width).toBeLessThanOrEqual(railBox!.x + railBox!.width)
    expect(expandBox!.y - railBox!.y).toBeLessThan(24)
    await expand.click()
    await expect(leftResize).toHaveAttribute('aria-valuenow', String(initialLeftWidth + 16))
    const artifacts = page.getByRole('complementary', { name: 'Journey artifacts' })
    for (const section of ['Brief', 'Requirements', 'Scenarios', 'Runs', 'Reports']) {
      await expect(artifacts.getByRole('region', { name: section })).toBeVisible()
    }
    const brief = artifacts.getByRole('region', { name: 'Brief' })
    const artifactViewer = page.getByRole('complementary', { name: 'Artifact viewer' })
    const closeViewer = artifactViewer.getByRole('button', { name: 'Close artifact viewer' })
    await brief.getByRole('link', { name: 'Original brief' }).click()
    const briefFrame = artifactViewer.frameLocator('iframe[title="Original brief details"]')
    await expect(briefFrame.getByText('Guest checkout', { exact: true })).toBeVisible()
    await closeViewer.click()
    const runs = artifacts.getByRole('region', { name: 'Runs' })
    const reports = artifacts.getByRole('region', { name: 'Reports' })
    await expect(runs).toContainText('No test runs yet.')
    await expect(reports).toContainText('No reports yet.')
    const scenario = artifacts.getByRole('region', { name: 'Scenarios' }).getByRole('link', { name: /Guest checkout/ })
    const draft = page.getByRole('textbox', { name: 'Message the assistant' })
    await draft.fill('Draft while reading the scenario')
    await expect(scenario).toHaveAttribute('href', `/test-cases/${prepared.testCaseId}?project=${targetProjectId}`)
    await scenario.click()
    const scenarioFrame = artifactViewer.frameLocator('iframe[title="Guest checkout details"]')
    await expect(scenarioFrame.getByRole('heading', { name: 'Guest checkout', exact: true })).toBeVisible()
    await expect(scenarioFrame.getByRole('navigation', { name: 'App sections' })).toHaveCount(0)
    await expect(artifacts).toBeHidden()
    await expect(page).toHaveURL(new URL(chatUrl, baseURL!).toString())
    await expect(draft).toHaveValue('Draft while reading the scenario')
    const rightResize = artifactViewer.getByRole('separator', { name: 'Resize right sidebar' })
    const initialRightWidth = Number(await rightResize.getAttribute('aria-valuenow'))
    await expect.poll(async () => (await artifactViewer.boundingBox())?.width).toBe(initialRightWidth)
    const handle = (await rightResize.boundingBox())!
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
    await page.mouse.down()
    await page.mouse.move(handle.x + handle.width / 2 - 30, handle.y + handle.height / 2, { steps: 3 })
    await page.mouse.up()
    await expect(rightResize).toHaveAttribute('aria-valuenow', String(initialRightWidth + 30))
    expect((await artifactViewer.boundingBox())!.width).toBe(initialRightWidth + 30)
    await artifactViewer.getByRole('button', { name: 'Close artifact viewer' }).click()
    await expect(artifactViewer).toHaveCount(0)
    await expect(artifacts).toBeVisible()
    await expect(scenario).toBeFocused()
    await scenario.click()
    await expect(rightResize).toHaveAttribute('aria-valuenow', String(initialRightWidth + 30))
    await artifactViewer.getByRole('button', { name: 'Close artifact viewer' }).click()
    await draft.clear()
    await page.getByRole('button', { name: 'Review run permission' }).click()
    const permission = page.getByRole('article', { name: 'Run permission' })
    await expect(permission.getByRole('button', { name: 'Allow and run these tests' })).toBeEnabled()
    const requested = await client.qualityJourneyExecutionConsent.findFirstOrThrow({ where })
    expect(requested).toMatchObject({ status: 'REQUESTED', grantedAt: null, usedAt: null })
    expect(await client.qualityJourneyExecutionCycle.count({ where })).toBe(0)
    expect(checkoutVisits).toBe(0)
    await permission.getByText('Details', { exact: true }).click()
    await expect(permission).toContainText(prepared.preparedRuntimeCapsuleIds[0]!)
    await expect(permission).toContainText(requested.scopeHash)
    await expect(permission).toContainText('Chromium')

    // Keep the original review in the second tab while the first loses the action response.
    // Background Journeys stop observing progress, so this tab can still submit the stale review.
    const duplicate = await context.newPage()
    await duplicate.addInitScript(() => Object.defineProperty(document, 'visibilityState', { value: 'hidden' }))
    await duplicate.goto(chatUrl)
    const staleButton = duplicate.getByRole('button', { name: 'Allow and run these tests' })
    await expect(staleButton).toBeEnabled()
    const actionUrl = (url: URL) => url.pathname === chatPath
    let responseDropped = false
    await page.route(actionUrl, async route => {
      const request = route.request()
      const body = request.postData()
      if (request.method() !== 'POST' || !body?.includes(requested.id) || !body.includes(requested.scopeHash))
        return route.continue()
      await route.fetch({ maxRetries: 0 })
      await route.abort()
      responseDropped = true
    })
    await permission.getByRole('button', { name: 'Allow and run these tests' }).click()
    await expect.poll(() => checkoutVisits, { timeout: capsuleStartTimeout }).toBe(1)
    await expect.poll(() => responseDropped, { timeout: capsuleStartTimeout }).toBe(true)
    const original = await client.qualityJourneyExecutionCycle.findFirstOrThrow({ where, include: { testRuns: true } })
    expect(original.testRuns).toHaveLength(1)
    const originalRun = original.testRuns[0]!
    expect(
      await client.qualityJourneyExecutionConsent.findUniqueOrThrow({ where: { id: requested.id } }),
    ).toMatchObject({
      status: 'CONSUMED',
      executionCycleId: original.id,
      grantSource: 'UI',
    })

    await staleButton.click()
    await expect(duplicate.getByRole('article', { name: 'Activity' })).toBeVisible()
    await duplicate.close()
    await page.unroute(actionUrl)
    await page.reload()
    const activity = page.getByRole('article', { name: 'Activity' })
    await expect(activity).toBeVisible()
    await expect(activity.getByRole('link', { name: 'View test run' })).toHaveAttribute(
      'href',
      `/test-runs/${originalRun.testRunId}?project=${targetProjectId}`,
    )
    const runHref = `/test-runs/${originalRun.testRunId}?project=${targetProjectId}`
    await expect(runs.getByRole('link', { name: /Guest checkout/ })).toHaveAttribute('href', runHref)
    await page.getByText('Lookup settings', { exact: true }).click()
    const providers = page.getByRole('region', { name: 'Lookup provider' })
    await providers.getByRole('button', { name: 'Use ChatGPT for lookups' }).click()
    await expect(providers.getByText('Lookup provider · ChatGPT')).toBeVisible()
    await expect(activity).toBeVisible()
    const liveCockpit = activity.getByRole('region', { name: 'Run cockpit' })
    await expect(liveCockpit.getByRole('region', { name: 'Active tests' })).toContainText(/navigates to the base url/i)
    await expect(liveCockpit.getByRole('region', { name: 'Test steps' })).toContainText('Running')
    await expect(liveCockpit.getByRole('progressbar', { name: 'Completed tests' })).toHaveAttribute(
      'aria-valuenow',
      '0',
    )

    releaseCheckout()
    await expect
      .poll(() => client.testRun.findUnique({ where: { id: originalRun.testRunId } }), { timeout: capsuleStartTimeout })
      .toMatchObject({
        status: 'COMPLETED',
        result: 'FAILED',
      })
    await expect(activity).toContainText('Failed', { timeout: 20_000 })
    const report = await client.report.findFirstOrThrow({ where: { testRunId: originalRun.testRunId } })
    const reportHref = `/reports/${report.id}?project=${targetProjectId}`
    await expect(reports.getByRole('link', { name: /Guest checkout/ })).toHaveAttribute('href', reportHref, {
      timeout: 20_000,
    })
    const foreignProject = await client.targetProject.findFirstOrThrow({ where: { id: { not: targetProjectId } } })
    const artifactsUrl = `/api/quality-journeys/${journeyId}/artifacts?project=${encodeURIComponent(foreignProject.id)}`
    expect((await page.request.get(artifactsUrl)).status()).toBe(404)
    const steps = await client.reportStep.findMany({
      where: { reportScenario: { reportFeature: { reportId: report.id } } },
      orderBy: { order: 'asc' },
    })
    expect(steps).toHaveLength(2)
    expect(steps[0]).toMatchObject({ status: 'PASSED' })
    const failedStep = steps[1]!
    expect(failedStep).toMatchObject({ status: 'FAILED' })
    expect(failedStep.name).toContain('Order number:')
    expect(failedStep.screenshotPath).toBeTruthy()
    const evidence = await client.qualityJourneyExecutionEvidenceReceipt.findFirstOrThrow({
      where: { executionCycleId: original.id, testRunId: originalRun.testRunId },
    })
    const evidenceJson = JSON.parse(evidence.evidenceJson) as {
      artifacts: Array<{ kind: string; reportStepId?: string; testCaseId?: string }>
    }
    expect(evidenceJson.artifacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'screenshot', reportStepId: failedStep.id, testCaseId: 'case-execution' }),
      ]),
    )
    const result = page.getByRole('article', { name: 'Result and evidence' })
    await expect(result).toContainText('Order number:')
    const evidenceLink = result.getByRole('link', { name: 'Show me where' })
    await expect(evidenceLink).toHaveAttribute(
      'href',
      `/reports/${report.id}?project=${targetProjectId}&step=${failedStep.id}#step-evidence`,
    )
    const evidenceHref = `/reports/${report.id}?project=${targetProjectId}&step=${failedStep.id}#step-evidence`
    await evidenceLink.click()
    await expect(page).toHaveURL(new URL(evidenceHref, baseURL!).toString())
    const stepEvidence = page.getByRole('region', { name: 'Step evidence' })
    await expect(stepEvidence).toContainText('Order number:')
    await expect(stepEvidence).toContainText('Failed')
    const screenshot = stepEvidence.getByRole('img', { name: /Screenshot for/ })
    const screenshotPath = await screenshot.getAttribute('src')
    expect(screenshotPath).toBe(`/api/reports/steps/${failedStep.id}/screenshot?targetProjectId=${targetProjectId}`)
    const screenshotResponse = await page.request.get(screenshotPath!)
    expect(screenshotResponse.status()).toBe(200)
    expect(screenshotResponse.headers()['content-type']).toContain('image/png')
    expect((await screenshotResponse.body()).byteLength).toBeGreaterThan(100)
    const crossProjectScreenshot = await page.request.get(
      `/api/reports/steps/${failedStep.id}/screenshot?targetProjectId=target-execution-passed`,
    )
    expect(crossProjectScreenshot.status()).toBe(404)
    await page.reload()
    await expect(page).toHaveURL(new URL(evidenceHref, baseURL!).toString())
    await expect(stepEvidence).toContainText('Order number:')
    await expect(stepEvidence.getByRole('img', { name: /Screenshot for/ })).toHaveAttribute('src', screenshotPath!)

    await page.goto(`/test-runs/${originalRun.testRunId}?project=${targetProjectId}`)
    const cockpit = page.getByRole('region', { name: 'Run cockpit' })
    await expect(cockpit.getByRole('progressbar', { name: 'Completed tests' })).toHaveAttribute('aria-valuenow', '1')
    const timeline = cockpit.getByRole('region', { name: 'Test steps' })
    await expect(timeline).toContainText('2 of 2 steps reported')
    await expect(timeline).toContainText('Passed')
    await expect(timeline).toContainText('Failed')
    await expect(timeline.locator('pre')).toContainText('Expected checkout-confirmation to equal "Order number:"')
    await cockpit.getByRole('link', { name: 'View technical logs' }).click()
    await expect(page.locator('#test-run-logs')).toHaveAttribute('open', '')
    const progressUrl = '/api/test-runs/' + originalRun.testRunId + '/progress?targetProjectId='
    const progressResponse = await page.request.get(progressUrl + targetProjectId)
    expect(progressResponse.ok()).toBe(true)
    const outsideScope = await page.request.get(progressUrl + 'target-execution-passed')
    expect(outsideScope.status()).toBe(404)

    const manualReport = page.getByRole('link', { name: 'View Report' })
    await expect(manualReport).toHaveAttribute('href', `/reports/${report.id}?project=${targetProjectId}`)
    await manualReport.click()
    const manualEvidence = page.getByRole('link', { name: /Failed step.*Order number:/ })
    await expect(manualEvidence).toHaveAttribute('href', evidenceHref)
    await manualEvidence.click()
    await expect(stepEvidence).toContainText('Order number:')

    await page.goto(chatUrl)
    await page.getByRole('textbox', { name: 'Message' }).fill('Show me where')
    await page.getByRole('button', { name: 'Send message' }).click()
    await expect(page).toHaveURL(new URL(evidenceHref, baseURL!).toString())
    await expect(page.getByRole('region', { name: 'Step evidence' })).toContainText('Order number:')

    expect(journeyFixture('chat-execution', 'pause', journeyId, targetProjectId)).toEqual({
      operationalStatus: 'PAUSED',
    })
    const revised = journeyFixture<{
      scenarioRevisionId: string
      decisionId: string
      revisedAssertion: string
    }>('chat-execution', 'revise', journeyId, targetProjectId)
    expect(revised.scenarioRevisionId).toBe('scenario-r2')
    expect(revised.revisedAssertion).toContain('Receipt reference:')
    await page.goto(chatUrl)
    await expect(activity).toContainText('The Journey is paused.')
    await expect(activity).toContainText('Failed')
    await expect(activity.getByRole('link', { name: 'View test run' })).toHaveAttribute(
      'href',
      `/test-runs/${originalRun.testRunId}?project=${targetProjectId}`,
    )
    const desktopDraft = page.getByRole('textbox', { name: 'Message' })
    await desktopDraft.fill('Keep this desktop draft while inspecting the old run')
    const savedReportLink = reports.getByRole('link', { name: /Guest checkout/ })
    await savedReportLink.click()
    const desktopReportFrame = artifactViewer.frameLocator('iframe[title="Guest checkout details"]')
    await expect(closeViewer).toBeFocused()
    await followHistoricalAssertion(page, desktopReportFrame, 12, revised)
    await closeViewer.click()
    await expect(savedReportLink).toBeFocused()
    await expect(desktopDraft).toHaveValue('Keep this desktop draft while inspecting the old run')
    expect(await client.qualityJourneyExecutionCycle.count({ where })).toBe(1)
    expect(await client.qualityJourneyExecutionConsent.count({ where })).toBe(1)
    expect(await client.testRun.count({ where: { targetProjectId } })).toBe(1)
    await page.setViewportSize({ width: 390, height: 844 })
    const composer = page.getByRole('textbox', { name: 'Message' })
    await composer.fill('Draft kept while browsing artifacts')
    const openArtifacts = page.getByRole('button', { name: 'Journey artifacts' })
    await openArtifacts.click()
    const sheet = page.getByRole('dialog', { name: 'Journey artifacts' })
    const reportLink = sheet.getByRole('region', { name: 'Reports' }).getByRole('link')
    await expect(reportLink).toHaveAttribute('href', reportHref)
    await reportLink.click()
    const reportViewer = page.getByRole('dialog', { name: 'Guest checkout', exact: true })
    const reportFrame = reportViewer.frameLocator('iframe[title="Guest checkout details"]')
    await expect(reportFrame.getByRole('heading', { name: /Test Run Report/ })).toBeVisible()
    await followHistoricalAssertion(page, reportFrame, 16, revised)
    await expect(sheet).toBeHidden()
    await expect(page).toHaveURL(new URL(chatUrl, baseURL!).toString())
    const closeMobileViewer = reportViewer.getByRole('button', { name: 'Close' })
    await closeMobileViewer.focus()
    await page.keyboard.press('Enter')
    await expect(reportViewer).toBeHidden()
    await expect(sheet).toBeVisible()
    await expect(reportLink).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await expect(openArtifacts).toBeFocused()
    await expect(composer).toHaveValue('Draft kept while browsing artifacts')
    expect(await client.qualityJourneyExecutionCycle.count({ where })).toBe(1)
    expect(await client.qualityJourneyExecutionConsent.count({ where })).toBe(1)
    expect(await client.testRun.count({ where: { targetProjectId } })).toBe(1)
    expect(await client.runtimeCapsuleExecutionAttempt.count({ where: { testRunId: originalRun.testRunId } })).toBe(1)
    expect(checkoutVisits).toBe(1)

    // A historical report whose sealed bytes are missing must never display a
    // convenient current revision as though it governed the original run.
    await verifyMissingSealedReport(context, baseURL!, evidenceHref, originalRun.testRunId, targetProjectId)

    await page.setViewportSize({ width: 1280, height: 720 })
    await navigation.getByRole('button', { name: 'Collapse sidebar' }).click()
    await page.reload()
    await expect(expand).toBeVisible()
    await reports.getByRole('link', { name: /Guest checkout/ }).click()
    await expect(rightResize).toHaveAttribute('aria-valuenow', String(initialRightWidth + 30))

    const second = journeyFixture<{ journey: { journeyId: string } }>(
      'analysis',
      JSON.stringify({ targetProjectId, questions: [] }),
    )
    await page.goto(`/quality-journeys/${second.journey.journeyId}?project=${targetProjectId}`)
    await expect(expand).toBeVisible()
    const requirements = artifacts.getByRole('region', { name: 'Requirements' })
    const requirementLink = requirements.getByRole('link', { name: /Requirements · Revision 1/ })
    await expect(requirementLink).toHaveAttribute('href', /^\/knowledge\/requirements\//)
    await requirementLink.click()
    const requirementFrame = artifactViewer.frameLocator('iframe[title="Requirements · Revision 1 details"]')
    await expect(requirementFrame.getByRole('heading', { name: 'Requirements', exact: true })).toBeVisible()
    await expect(rightResize).toHaveAttribute('aria-valuenow', String(initialRightWidth + 30))
    await expand.click()
    await expect(leftResize).toHaveAttribute('aria-valuenow', String(initialLeftWidth + 16))
    await page.getByRole('navigation', { name: 'App sections' }).getByRole('link', { name: 'Workspace' }).click()
    await page.getByRole('link', { name: 'Understandings', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Understandings', exact: true })).toBeVisible()
    // The saved brief remains accessible above, but this fixture has no approved analysis.
    expect(await client.qualityJourneyAnalysisDecision.count({ where: { journeyId, decision: 'APPROVED' } })).toBe(0)
    await expect(page.getByRole('heading', { name: 'No understandings yet' })).toBeVisible()
    await expect(page.getByText('A shopper submits an order.')).toHaveCount(0)
  } finally {
    releaseCheckout()
    if (target.listening) await new Promise<void>(resolve => target.close(() => resolve()))
    await client.$disconnect()
    await rm(workspace, { recursive: true, force: true })
  }
})

async function saveExecutionDefault(context: BrowserContext, projectId: string, environmentId: string) {
  const settings = await context.newPage()
  try {
    await settings.goto('/settings/project?project=' + projectId)
    const project = settings.getByRole('form', { name: /^Defaults for / })
    await project.locator('summary').filter({ hasText: 'Project environments' }).click()
    await project.getByLabel('Journey execution', { exact: true }).selectOption(environmentId)
    await project.getByRole('button', { name: 'Save project defaults' }).click()
    await expect(project.getByRole('status')).toHaveText('Defaults saved.')
  } finally {
    await settings.close()
  }
}

test('typed run permission starts one passing checkout only after the exact card is reviewed', async ({
  page,
  context,
  baseURL,
}) => {
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl?.startsWith('file:') || databaseUrl.includes('project.db')) {
    throw new Error('The checkout fixture requires a disposable SQLite database.')
  }
  const client = new PrismaClient({ datasources: { db: { url: `${databaseUrl}?connection_limit=1` } } })
  test.setTimeout(120_000)
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'appraise-chat-checkout-passed-'))
  let checkoutVisits = 0
  const target = createServer((request, response) => {
    if (request.url !== '/checkout') return void response.writeHead(404).end()
    checkoutVisits++
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end('<!doctype html><title>Guest checkout</title><main><h1>Guest checkout</h1></main>')
  })
  try {
    await new Promise<void>((resolve, reject) => {
      target.once('error', reject)
      target.listen(0, '127.0.0.1', resolve)
    })
    const address = target.address()
    if (!address || typeof address === 'string') throw new Error('Checkout fixture has no local address.')
    const prepared = journeyFixture<{
      targetProjectId: string
      journeyId: string
      conversationId: string
      preparedRuntimeCapsuleIds: string[]
    }>('chat-execution', 'seed', workspace, `http://127.0.0.1:${address.port}/checkout`, 'passed')
    const { targetProjectId, journeyId, conversationId } = prepared
    const where = { targetProjectId, journeyId }
    await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
    const local = await client.environment.findFirstOrThrow({ where: { targetProjectId, name: 'local' } })
    await saveExecutionDefault(context, targetProjectId, local.id)
    expect(await client.qualityJourneyExecutionConsent.count({ where })).toBe(0)
    await page.goto(`/conversations/${conversationId}?project=${targetProjectId}`)
    const composer = page.getByRole('textbox', { name: 'Message' })
    const transcript = page.getByRole('list', { name: 'Messages' })
    await composer.fill('Allow and run these tests')
    await composer.press('Enter')
    await expect(transcript.getByText(/Review the current Run permission card before allowing tests/)).toBeVisible()
    expect(await client.qualityJourneyExecutionConsent.count({ where })).toBe(0)
    await page.getByRole('button', { name: 'Review run permission' }).click()
    const permission = page.getByRole('article', { name: 'Run permission' })
    await expect(permission).toContainText(prepared.preparedRuntimeCapsuleIds[0]!)
    const reviewed = await client.qualityJourneyExecutionConsent.findFirstOrThrow({ where })
    const other = await client.environment.create({
      data: { targetProjectId, name: 'Other site', baseUrl: 'http://127.0.0.1:9110' },
    })
    await saveExecutionDefault(context, targetProjectId, other.id)
    expect(await client.qualityJourneyExecutionConsent.findMany({ where })).toEqual([reviewed])
    await expect(permission).toContainText(prepared.preparedRuntimeCapsuleIds[0]!)
    expect(await client.qualityJourneyExecutionCycle.count({ where })).toBe(0)
    expect(checkoutVisits).toBe(0)
    await composer.fill('Allow and run these tests')
    await composer.press('Enter')
    const receipt = transcript.getByText(/Run permission recorded\. Check the saved Journey activity/)
    await expect(receipt).toBeVisible({ timeout: capsuleStartTimeout })
    const cycle = await client.qualityJourneyExecutionCycle.findFirstOrThrow({ where, include: { testRuns: true } })
    expect(cycle.testRuns).toHaveLength(1)
    const run = cycle.testRuns[0]!
    await expect
      .poll(async () => (await client.testRun.findUnique({ where: { id: run.testRunId } }))?.status, {
        timeout: capsuleStartTimeout,
      })
      .toBe('COMPLETED')
    const recorded = await client.testRun.findUniqueOrThrow({
      where: { id: run.testRunId },
      include: { runtimeCapsuleExecutionAttempt: true },
    })
    // A completed infrastructure failure is not a browser visit. Surface its
    // exact synthetic test fixture error instead of timing out on the counter.
    if (recorded.result !== 'PASSED') {
      const logs = await client.testRunLog.findUnique({ where: { testRunId: recorded.runId } })
      console.error(
        'Typed permission fixture terminal evidence',
        JSON.stringify({
          status: recorded.status,
          result: recorded.result,
          evidenceHealth: recorded.evidenceHealth,
          failure: recorded.runtimeCapsuleExecutionAttempt?.failure,
          preflight: recorded.runtimeCapsuleExecutionAttempt?.preflightResultJson,
          logs: logs?.logs.slice(0, 6000),
        }),
      )
    }
    expect(recorded).toMatchObject({ status: 'COMPLETED', result: 'PASSED' })
    expect(checkoutVisits).toBe(1)
    await expect(page.getByRole('article', { name: 'Activity' })).toContainText('Passed', { timeout: 20_000 })
    await page.getByText('Lookup settings', { exact: true }).click()
    await page.getByRole('button', { name: 'Use ChatGPT for lookups' }).click()
    await expect(page.getByRole('region', { name: 'Lookup provider' })).toContainText('Lookup provider · ChatGPT')
    await page.reload()
    await expect(page.getByRole('article', { name: 'Activity' })).toContainText('Passed')
    await expect(receipt).toHaveCount(1)
    expect(await client.qualityJourneyExecutionConsent.count({ where })).toBe(1)
    expect(await client.qualityJourneyExecutionCycle.count({ where })).toBe(1)
    expect(await client.runtimeCapsuleExecutionAttempt.count({ where: { testRunId: run.testRunId } })).toBe(1)
    expect(checkoutVisits).toBe(1)
  } finally {
    if (target.listening) await new Promise<void>(resolve => target.close(() => resolve()))
    await client.$disconnect()
    await rm(workspace, { recursive: true, force: true })
  }
})
