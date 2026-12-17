import { rename } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test'
import prisma from '../../src/config/db-config'
import { createTargetProjectFixture } from '../../src/test/migrated-test-database'

export async function verifyHistoricalCheckout(input: {
  page: Page
  context: BrowserContext
  chatUrl: string
  projectId: string
  journeyId: string
  reportId: string
  testRunId: string
  cycleId: string
  receiptId: string
  stepId: string
  revisedAssertion: string
  repair: () => void
  visits: () => number
}) {
  const { page, context, projectId, journeyId, stepId, reportId, testRunId } = input
  const where = { journeyId, targetProjectId: projectId }
  const historical = await prisma.qualityJourneyAutomationMaterialization.findFirstOrThrow({
    where: { ...where, scenarioRevisionId: 'm10-checkout-v1' },
    include: { decision: true },
  })
  const run = await prisma.testRun.findFirstOrThrow({ where: { id: testRunId, targetProjectId: projectId } })
  const originalVisits = input.visits()
  const originalStep = await prisma.reportStep.findUniqueOrThrow({ where: { id: stepId } })
  const originalAttempt = await prisma.runtimeCapsuleExecutionAttempt.findUniqueOrThrow({ where: { testRunId } })
  const reportUrl = `/reports/${reportId}?project=${projectId}`
  const runPath = `/test-runs/${testRunId}?project=${projectId}`
  const failureChat = await context.newPage()
  await failureChat.goto(`/conversations/new?project=${projectId}`)
  const chatComposer = failureChat.getByRole('textbox', { name: 'Message the assistant' })
  const replies = failureChat.getByRole('list', { name: 'Messages' }).locator('li[data-role="APPRAISE"]')
  const ask = async (request: string) => {
    const index = await replies.count()
    await chatComposer.fill(request)
    await chatComposer.press('Enter')
    await expect(replies).toHaveCount(index + 1)
    return replies.nth(index)
  }
  const searchAnswer = await ask('Show recent failed runs')
  await expect(searchAnswer.locator(`a[href="${runPath}"]`)).toContainText(run.name)
  const savedFailureChat = failureChat.url()
  await failureChat.reload()
  const why = await ask('Why did it fail?')
  for (const expected of [
    'Order number: LOCAL-123',
    'Observed: The page title was “Order confirmed” when the assertion ran.',
    historical.scenarioRevisionId,
    historical.decision.id,
    originalAttempt.id,
    input.receiptId,
    'Next step',
  ])
    await expect(why).toContainText(expected)
  await expect(why).not.toContainText(input.revisedAssertion)
  const exactStep = why.getByRole('link', { name: /^Report Open failed step/i })
  await expect(exactStep).toHaveAttribute(
    'href',
    `/reports/${reportId}?project=${projectId}&step=${stepId}#step-evidence`,
  )
  await expect(why.locator(`a[href="${runPath}"]`)).toBeVisible()
  const chatReview = await ask('Rerun that check')
  await expect(chatReview.getByRole('button', { name: 'Rerun this approved check' })).toBeVisible()
  await expect(failureChat).toHaveURL(savedFailureChat)
  expect(await prisma.qualityJourneyExecutionRerunProposal.count({ where })).toBe(0)
  expect(await prisma.qualityJourneyExecutionConsent.count({ where })).toBe(1)
  expect(await prisma.qualityJourneyExecutionCycle.count({ where })).toBe(1)
  expect(input.visits()).toBe(originalVisits)
  await failureChat.reload()
  expect(await prisma.reportFailureExplanation.count({ where: { reportStepId: stepId } })).toBe(0)
  await page.bringToFront()
  await page.goto(input.chatUrl)
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await composer.fill('Keep this checkout draft')
  const artifacts = page.getByRole('complementary', { name: 'Journey artifacts' })
  const report = artifacts.getByRole('region', { name: 'Reports' }).getByRole('link')
  await report.focus()
  await page.keyboard.press('Enter')
  const viewer = page.getByRole('complementary', { name: 'Artifact viewer' })
  const frame = viewer.frameLocator('iframe')
  const explain = frame.getByRole('button', { name: 'Explain this failure' })
  await expect(explain).toBeEnabled()
  await explain.focus()
  await page.keyboard.press('Enter')
  const card = frame.getByRole('region', { name: 'Failure explanation' })
  await expect(card).toContainText('Order number: LOCAL-123')
  await expect(card.getByText('Observed', { exact: true }).locator('..').locator('dd')).toHaveText(
    'The page title was “Order confirmed” when the assertion ran.',
  )
  await expect(card).not.toContainText(input.revisedAssertion)
  for (const label of ['Approved expectation', 'Observed', 'Next step', 'Unknowns'])
    await expect(card.getByText(label, { exact: true })).toBeVisible()
  for (const [name, fragment] of [
    ['Approved step', '#approved-assertion'],
    ['Observed step', '#step-evidence'],
  ] as const) {
    const citation = new URL((await card.getByRole('link', { name }).getAttribute('href'))!, page.url())
    expect(citation.pathname).toBe(`/reports/${reportId}`)
    expect(citation.searchParams.get('step')).toBe(stepId)
    expect(citation.searchParams.get('project')).toBe(projectId)
    expect(citation.hash).toBe(fragment)
  }
  await card.getByText('Evidence citations').click()
  for (const id of [historical.scenarioRevisionId, historical.decision.id, input.receiptId, stepId]) {
    await expect(card).toContainText(id)
  }
  await viewer.getByRole('button', { name: 'Close artifact viewer' }).press('Enter')
  await expect(report).toBeFocused()
  await expect(composer).toHaveValue('Keep this checkout draft')
  await page.setViewportSize({ width: 390, height: 844 })
  const open = page.getByRole('button', { name: 'Journey artifacts' })
  await open.press('Enter')
  const sheet = page.getByRole('dialog', { name: 'Journey artifacts' })
  const mobileReport = sheet.getByRole('region', { name: 'Reports' }).getByRole('link')
  await mobileReport.press('Enter')
  const dialog = page.getByRole('dialog').filter({ has: page.locator('iframe') })
  await expect(dialog.frameLocator('iframe').getByRole('region', { name: 'Failure explanation' })).toContainText(
    'Order number: LOCAL-123',
  )
  await dialog.getByRole('button', { name: 'Close', exact: true }).press('Enter')
  await expect(mobileReport).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(open).toBeFocused()
  await expect(composer).toHaveValue('Keep this checkout draft')

  const standalone = await context.newPage()
  await standalone.goto(reportUrl)
  await expect(standalone.getByRole('region', { name: 'Failure explanation' })).toContainText('Order number: LOCAL-123')
  expect(await prisma.reportFailureExplanation.count({ where: { reportStepId: stepId } })).toBe(1)
  // Temporarily hide only this disposable run's sealed bytes and check the saved view fails closed.
  expect(run.reportPath).toContain(`/projects/${projectId}/runtime/`)
  const sealed = run.reportPath!
  const originalSeal = await prisma.qualityJourneyExecutionEvidenceReceipt.findUniqueOrThrow({
    where: { id: input.receiptId },
  })
  const originalConsent = await prisma.qualityJourneyExecutionConsent.findFirstOrThrow({
    where: { executionCycleId: input.cycleId },
  })
  const release = await context.newPage()
  const releasePath = `/quality-journeys/${journeyId}/release-review/${testRunId}?project=${projectId}`
  const releaseDecisions = () =>
    Promise.all([
      prisma.qualityJourneyScenarioDecision.count({ where: { portfolioRevision: { journeyId } } }),
      prisma.qualityJourneyExecutionConsent.count({ where }),
      prisma.qualityJourneyExecutionCycle.count({ where }),
      prisma.runtimeCapsuleExecutionAttempt.count({ where: { testRun: { targetProjectId: projectId } } }),
      prisma.qualityJourneyReportReview.count({ where: { journeyId } }),
      prisma.qualityJourneyClosure.count({ where: { journeyId } }),
    ])
  const beforePreview = await releaseDecisions()
  await release.goto(input.chatUrl)
  const preview = release.getByRole('article', { name: 'Result and evidence' }).getByRole('link', {
    name: 'Release sign-off preview',
  })
  await expect(preview).toHaveAttribute('href', releasePath)
  await preview.press('Enter')
  await expect(release.getByRole('heading', { name: 'Release sign-off preview' })).toBeVisible()
  await expect(release.getByText(/Failed ·/)).toBeVisible()
  await expect(release.getByText('No risk acceptance recorded for this result.')).toBeVisible()
  await expect(release.getByText('No deployment approval recorded.')).toBeVisible()
  const result = release.getByRole('heading', { name: 'Test result' }).locator('..')
  await expect(result).toContainText('Order number: LOCAL-123')
  await expect(result).not.toContainText(input.revisedAssertion)
  await result.getByText('Original approval and execution').press('Enter')
  for (const id of [historical.scenarioRevisionId, historical.decision.id, originalAttempt.id, input.receiptId])
    await expect(result.getByText(id, { exact: true })).toBeVisible()
  const failed = result.getByRole('link', { name: 'Open failed step and approval' })
  await expect(failed).toHaveAttribute('href', `/reports/${reportId}?project=${projectId}&step=${stepId}#step-evidence`)
  await failed.click()
  await expect(release.getByRole('heading', { name: /Test Run Report/ })).toBeVisible()
  await release.goBack()
  await release.reload()
  await expect(result).toContainText('Order number: LOCAL-123')
  await expect(release.getByRole('link', { name: 'Back to Journey results' })).toHaveAttribute(
    'href',
    `/quality-journeys/${journeyId}?project=${projectId}#run-results`,
  )
  const foreignId = randomUUID()
  await createTargetProjectFixture(prisma, {
    id: foreignId,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: `e2e-release:${foreignId}`,
    canonicalPath: `/tmp/${foreignId}`,
    displayName: 'Disposable checkout pilot',
    fingerprint: foreignId,
  })
  for (const url of [releasePath.replace(projectId, foreignId), releasePath.replace(journeyId, 'qjy_other')]) {
    await release.goto(url)
    await expect(release.getByRole('heading', { name: 'Page not found', exact: true })).toBeVisible()
    await expect(release.getByText('404', { exact: true })).toBeVisible()
    await expect(release.getByText('Order number: LOCAL-123')).toHaveCount(0)
  }
  await release.goto(releasePath)
  const missing = `${sealed}.missing-${randomUUID()}`
  await rename(sealed, missing)
  try {
    await release.reload()
    await expect(release.getByText('Evidence unavailable', { exact: true })).toBeVisible()
    await expect(release.getByText('Risk evidence unavailable', { exact: true })).toBeVisible()
    await expect(release.getByRole('link', { name: 'Open failed step and approval' })).toHaveCount(0)
    await standalone.reload()
    await expect(standalone.getByText(/saved explanation’s sources can no longer be verified/i)).toBeVisible()
    await expect(standalone.getByRole('region', { name: 'Failure explanation' })).toHaveCount(0)
    await failureChat.reload()
    await expect(chatReview).toContainText('This saved review is stale.')
    await expect(chatReview.getByRole('button', { name: 'Rerun this approved check' })).toHaveCount(0)
    await standalone.goto(runPath)
    await expect(standalone.getByRole('button', { name: 'Rerun this approved check' })).toHaveCount(0)
  } finally {
    await rename(missing, sealed)
  }
  await release.reload()
  await expect(result).toContainText('Order number: LOCAL-123')
  expect(await releaseDecisions()).toEqual(beforePreview)
  await release.close()
  await standalone.reload()
  await failureChat.reload()
  const stale = await context.newPage()
  const reviewRerun = async (surface: Page | Locator) => {
    const openScope = surface.getByRole('button', { name: 'Rerun this approved check' })
    await expect(openScope).toBeEnabled()
    await openScope.press('Enter')
    const scope = surface.getByRole('region', { name: 'Rerun approved check' })
    await scope.getByText('Original approval and execution', { exact: true }).press('Enter')
    const binding = await prisma.qualityJourneyExecutionTestRun.findUniqueOrThrow({ where: { testRunId } })
    for (const id of [historical.decision.id, binding.preparedCapsuleId, originalAttempt.id, input.receiptId]) {
      await expect(scope.getByText(id, { exact: true })).toBeVisible()
    }
    await expect(scope).toContainText('Order number: LOCAL-123')
    await expect(scope).not.toContainText(input.revisedAssertion)
    await scope.getByRole('button', { name: 'Review run permission' }).press('Enter')
    await expect(scope).toContainText('Allow one new execution')
    const allow = scope.getByRole('button', { name: 'Allow and rerun' })
    await expect(allow).toBeEnabled()
    return allow
  }
  await stale.goto(runPath)
  const reportReviews = await prisma.qualityJourneyReportReview.count({ where: { journeyId } })
  await reviewRerun(standalone)
  const dismiss = standalone
    .getByRole('region', { name: 'Rerun approved check' })
    .getByRole('button', { name: 'Close' })
  await expect(dismiss).toBeEnabled()
  await dismiss.press('Enter')
  expect(await prisma.qualityJourneyReportReview.count({ where: { journeyId } })).toBe(reportReviews)
  expect(await prisma.qualityJourneyExecutionRerunProposal.findFirstOrThrow({ where })).toMatchObject({
    status: 'PROPOSED',
    approvedAt: null,
  })
  const allow = await reviewRerun(chatReview)
  await expect(failureChat).toHaveURL(savedFailureChat)
  const repeated = await reviewRerun(stale)
  const fresh = await prisma.qualityJourneyExecutionConsent.findFirstOrThrow({
    where: { ...where, status: 'REQUESTED' },
  })
  expect(fresh.usedAt).toBeNull()
  expect(fresh.scopeHash).not.toBe(originalConsent.scopeHash)
  expect(await prisma.qualityJourneyExecutionCycle.count({ where })).toBe(1)
  expect(input.visits()).toBe(originalVisits)
  expect(await prisma.qualityJourneyReportReview.count({ where: { journeyId } })).toBe(reportReviews)
  expect(await prisma.qualityJourneyExecutionRerunProposal.findFirstOrThrow({ where })).toMatchObject({
    status: 'PROPOSED',
    approvedAt: null,
  })
  input.repair()
  // Lose only the HTTP response after the server has processed the fresh run permission.
  let interrupted = false
  const runAction = (url: URL) => url.pathname === new URL(savedFailureChat).pathname
  await failureChat.route(runAction, async route => {
    if (route.request().method() !== 'POST' || !route.request().postData()?.includes(fresh.id)) return route.continue()
    await route.fetch({ maxRetries: 0, timeout: 120_000 })
    await route.abort()
    interrupted = true
  })
  await allow.press('Enter')
  await expect.poll(() => interrupted).toBe(true)
  await failureChat.unroute(runAction)
  await failureChat.reload()
  await expect(failureChat).toHaveURL(savedFailureChat)
  const successorPanel = chatReview.getByRole('region', { name: 'Successor rerun' })
  await expect(successorPanel).toBeVisible()
  await standalone.reload()
  await expect(standalone.getByRole('link', { name: 'View rerun' })).toBeVisible()
  await repeated.press('Enter')
  await expect(stale.getByRole('link', { name: 'View rerun' })).toBeVisible()
  await stale.close()
  const next = await prisma.qualityJourneyExecutionCycle.findFirstOrThrow({
    where: { ...where, predecessorExecutionCycleId: input.cycleId },
    include: { testRuns: true },
  })
  expect(next.testRuns).toHaveLength(1)
  const nextRunId = next.testRuns[0]!.testRunId
  expect(nextRunId).not.toBe(testRunId)
  await expect
    .poll(() => prisma.testRun.findUnique({ where: { id: nextRunId } }), { timeout: 30_000 })
    .toMatchObject({ status: 'COMPLETED', result: 'PASSED' })
  await expect
    .poll(() => prisma.qualityJourneyExecutionEvidenceReceipt.count({ where: { executionCycleId: next.id } }))
    .toBe(1)
  expect(await prisma.qualityJourneyExecutionCycle.count({ where })).toBe(2)
  expect(await prisma.qualityJourneyExecutionConsent.count({ where })).toBe(2)
  expect(await prisma.testRun.count({ where: { targetProjectId: projectId } })).toBe(2)
  expect(
    await prisma.runtimeCapsuleExecutionAttempt.count({ where: { testRunId: { in: [testRunId, nextRunId] } } }),
  ).toBe(2)
  expect(await prisma.qualityJourneyExecutionRerunProposal.count({ where })).toBe(1)
  expect(await prisma.qualityJourneyExecutionRerunProposal.findFirstOrThrow({ where })).toMatchObject({
    status: 'STARTED',
    approvedAt: expect.any(Date),
    successorExecutionCycleId: next.id,
  })
  expect(input.visits() - originalVisits).toBe(2)
  expect(await prisma.qualityJourney.count({ where: { targetProjectId: projectId } })).toBe(1)
  const successorSeal = await prisma.qualityJourneyExecutionEvidenceReceipt.findUniqueOrThrow({
    where: { testRunId: nextRunId },
  })
  expect(
    await prisma.qualityJourneyExecutionEvidenceReceipt.findUniqueOrThrow({ where: { id: input.receiptId } }),
  ).toEqual(originalSeal)
  const consumed = await prisma.qualityJourneyExecutionConsent.findUniqueOrThrow({ where: { id: fresh.id } })
  expect(consumed).toMatchObject({ executionCycleId: next.id, status: 'CONSUMED', grantSource: 'UI' })
  const refreshed = successorPanel.getByRole('button', { name: 'Refresh rerun status' })
  await expect(refreshed).toBeEnabled()
  await refreshed.click()
  await expect(successorPanel).toContainText('Recorded result: passed')
  const outcome = await ask('What happened to the rerun?')
  await expect(outcome).toContainText(`Original run ${testRunId} recorded failed`)
  await expect(outcome).toContainText(`Successor rerun ${nextRunId}`)
  await expect(outcome).toContainText('Recorded result: passed')
  await expect(outcome).toContainText('The current report bytes match the sealed run evidence.')
  await expect(outcome.getByRole('link', { name: /^Test run Open original run/i })).toHaveAttribute('href', runPath)
  await expect(outcome.getByRole('link', { name: /^Test run Open successor run/i })).toHaveAttribute(
    'href',
    `/test-runs/${nextRunId}?project=${projectId}`,
  )
  const successorReport = await prisma.report.findFirstOrThrow({
    where: { testRunId: nextRunId, targetProjectId: projectId },
  })
  const successorReportLink = outcome.getByRole('link', { name: /^Report Open report/i })
  await expect(successorReportLink).toHaveAttribute('href', `/reports/${successorReport.id}?project=${projectId}`)
  const savedObservation = await outcome.locator('p').first().innerText()
  await failureChat.reload()
  await expect(failureChat).toHaveURL(savedFailureChat)
  await expect(outcome.locator('p').first()).toHaveText(savedObservation)
  await expect(why).toContainText('Order confirmed')
  const repeatedOutcome = await ask('What happened to the rerun?')
  await expect(repeatedOutcome).toContainText(`Original run ${testRunId} recorded failed`)
  await expect(repeatedOutcome).toContainText(`Successor rerun ${nextRunId}`)
  await expect(repeatedOutcome).toContainText('Recorded result: passed')
  await expect(repeatedOutcome.getByRole('link', { name: /^Report Open report/i })).toHaveAttribute(
    'href',
    `/reports/${successorReport.id}?project=${projectId}`,
  )
  await successorReportLink.click()
  await expect(failureChat.getByRole('heading', { name: /Test Run Report/ })).toBeVisible()
  expect(await prisma.reportStep.findUniqueOrThrow({ where: { id: stepId } })).toEqual(originalStep)
  expect(await prisma.testRun.findUniqueOrThrow({ where: { id: testRunId } })).toMatchObject({
    status: 'COMPLETED',
    result: 'FAILED',
  })
  expect(await prisma.qualityJourneyExecutionCycle.count({ where })).toBe(2)
  expect(await prisma.qualityJourneyExecutionConsent.count({ where })).toBe(2)
  await failureChat.close()
  const lineage = {
    conversationId: new URL(savedFailureChat).pathname.split('/').at(-1),
    successorReport: successorReport.id,
    projectId,
    journeyId,
    reportId,
    stepId,
    revision: historical.scenarioRevisionId,
    approval: historical.decision.id,
    original: {
      run: testRunId,
      cycle: input.cycleId,
      receipt: originalSeal.id,
      hash: originalSeal.receiptHash,
      scope: originalConsent.scopeHash,
    },
    rerun: {
      run: nextRunId,
      cycle: next.id,
      receipt: successorSeal.id,
      hash: successorSeal.receiptHash,
      scope: consumed.scopeHash,
    },
    visitsDuringRerun: input.visits() - originalVisits,
  }
  await test
    .info()
    .attach('checkout-lineage', { body: JSON.stringify(lineage, null, 2), contentType: 'application/json' })
  await standalone.close()
}
