import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import prisma from '../src/config/db-config'
import { hashQualityJourneyExecutionValue as hash } from '../src/lib/quality-journey'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'

test('one saved brief keeps its Journey identity through revision, approval, preparation and checkout', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(360_000)
  const targetProjectId = '00000000-0000-4000-8000-000000000444'
  const database = process.env.APPRAISE_E2E_CHAT_JOURNEY_DB
  if (!database || process.env.DATABASE_URL !== 'file:' + database || database.includes('project.db'))
    throw new Error('Scoped checkout requires the disposable chat database.')
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'appraise-scoped-checkout-'))
  const confirmation = 'Order confirmed for one pen. Order number LOCAL-123'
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
        document.querySelector('h1').textContent = '${confirmation}'
      }
      </script></main>`)
  })
  try {
    site.listen(0, '127.0.0.1')
    await once(site, 'listening')
    const address = site.address()
    if (!address || typeof address === 'string') throw new Error('Expected an owned checkout listener.')
    const baseUrl = `http://127.0.0.1:${address.port}/demo`
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/sync-step-definitions.ts'])
    await createTargetProjectFixture(prisma, {
      id: targetProjectId,
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: 'scoped-checkout:' + targetProjectId,
      canonicalPath: workspace,
      displayName: 'Scoped checkout',
      fingerprint: hash(targetProjectId),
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
    await page.getByRole('button', { name: 'Start journey', exact: true }).click()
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
    await expect(criteria).not.toContainText('LOCAL-123')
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
    await expect(permission).toContainText('Place order')
    expect(await prisma.qualityJourneyPreparedRuntimeCapsule.count({ where })).toBe(0)
    await permission.getByRole('button', { name: 'Allow this action' }).click()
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
    await requestRun.click()
    const reviewCard = runPermission.filter({ has: page.getByRole('region', { name: 'Reviewed run scope' }) })
    const refreshReview = reviewCard.getByRole('button', { name: 'Load latest Journey' })
    const allow = reviewCard.getByRole('button', { name: 'Allow and run these tests' })
    await expect(refreshReview.or(allow)).toBeVisible()
    if (await refreshReview.isVisible()) await refreshReview.click()
    await expect(allow).toBeEnabled()
    const scope = reviewCard.getByRole('region', { name: 'Reviewed run scope' })
    await scope.getByText('Exact reviewed scope').click()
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
    await allow.click()
    await expect.poll(() => visits).toBe(beforeRun + 1)
    const cycles = await prisma.qualityJourneyExecutionCycle.findMany({ where, include: { testRuns: true } })
    expect(cycles).toHaveLength(1)
    expect(cycles[0].testRuns).toHaveLength(1)
    const { testRunId } = cycles[0].testRuns[0]
    await expect
      .poll(() => prisma.testRun.findUniqueOrThrow({ where: { id: testRunId } }))
      .toMatchObject({ status: 'COMPLETED', result: 'PASSED', evidenceHealth: 'valid' })
    await expect(page.getByRole('article', { name: 'Result and evidence' })).toContainText('Passed')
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
    const results = await prisma.reportStep.findMany({
      where: { reportScenario: { reportFeature: { report: { testRunId, targetProjectId } } } },
    })
    expect(results).toHaveLength(steps.length)
    expect(results.every(step => step.status === 'PASSED')).toBe(true)
    expect(await prisma.qualityJourney.count({ where: { targetProjectId } })).toBe(1)
    expect(visits).toBe(beforeRun + 1)
    expect(deniedRequests).toBe(0)
  } finally {
    if (site.listening) await new Promise<void>(resolve => site.close(() => resolve()))
    await rm(workspace, { recursive: true, force: true })
  }
})
