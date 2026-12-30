import { expect, test, type BrowserContext } from '@playwright/test'
import prisma from '../../src/config/db-config'
import { formatDateTime } from '../../src/lib/utils'

export async function verifyHistoricalRunFromProjectChat(
  context: BrowserContext,
  projectId: string,
  run: { id: string; name: string },
  reportId: string,
) {
  const scope = { targetProjectId: projectId }
  const lifecycleCounts = async () =>
    Promise.all([
      prisma.qualityJourney.count({ where: scope }),
      prisma.qualityJourneyExecutionRerunProposal.count({ where: scope }),
      prisma.qualityJourneyExecutionConsent.count({ where: scope }),
      prisma.qualityJourneyExecutionCycle.count({ where: scope }),
      prisma.testRun.count({ where: scope }),
      prisma.runtimeCapsuleExecutionAttempt.count({ where: { testRun: { targetProjectId: projectId } } }),
    ])
  const before = await lifecycleCounts()
  const tab = await context.newPage()
  try {
    const runHref = `/test-runs/${run.id}?project=${projectId}`
    await tab.goto(runHref)
    await tab.getByRole('link', { name: 'Discuss in chat' }).click()
    const statusComposer = tab.getByRole('textbox', { name: 'Message the assistant' })
    await statusComposer.fill('What happened to this run?')
    await statusComposer.press('Enter')
    const statusAnswer = tab.getByRole('list', { name: 'Messages' }).locator('li[data-role="APPRAISE"]').last()
    await expect(statusAnswer).toContainText('Run status: completed. Recorded result: failed.')
    const originalAttempt = await prisma.runtimeCapsuleExecutionAttempt.findUniqueOrThrow({
      where: { testRunId: run.id },
    })
    expect(originalAttempt.startedAt).not.toBeNull()
    await expect(statusAnswer).toContainText('The execution attempt was recorded as failed.')
    await expect(statusAnswer).toContainText(
      `Runner start was recorded at ${formatDateTime(originalAttempt.startedAt)}.`,
    )
    await expect(statusAnswer).toContainText('The current report bytes match the sealed run evidence.')
    await expect(statusAnswer.getByRole('link', { name: /^Test run /i })).toHaveAttribute('href', runHref)
    const reportLink = statusAnswer.getByRole('link', { name: 'Report Open report', exact: true })
    await expect(reportLink).toHaveAttribute('href', `/reports/${reportId}?project=${projectId}`)
    const savedStatus = statusAnswer.locator('p').first()
    const observed = await savedStatus.innerText()
    expect(observed).toMatch(/Checked \d{2}\/\d{2}\/\d{4}, \d{2}:\d{2} [AP]M\./)
    await tab.reload()
    await expect(savedStatus).toHaveText(observed)
    await reportLink.click()
    await expect(tab.getByRole('heading', { name: /Test Run Report/ })).toBeVisible()
    expect(await lifecycleCounts()).toEqual(before)
    await tab.goto(`/conversations/new?project=${projectId}`)
    const composer = tab.getByRole('textbox', { name: 'Message the assistant' })
    await composer.fill(`Rerun approved check named “${run.name}”`)
    await composer.press('Enter')
    const transcript = tab.getByRole('list', { name: 'Messages' })
    const link = transcript.getByRole('link', { name: /^Test run Review approved check/i })
    await expect(link).toContainText('Verify checkout order number')
    await expect(link).toHaveAttribute('href', `/test-runs/${run.id}?project=${projectId}`)
    const conversation = tab.url()
    expect(await lifecycleCounts()).toEqual(before)
    await tab.reload()
    await link.click()
    const show = tab.getByRole('button', { name: 'Rerun this approved check' })
    await expect(show).toBeEnabled()
    await show.click()
    const review = tab.getByRole('region', { name: 'Rerun approved check' })
    await expect(review).toContainText('Order number: LOCAL-123')
    await expect(review.getByRole('button', { name: 'Allow and rerun' })).toBeVisible()
    await review.getByRole('button', { name: 'Close', exact: true }).click()
    expect(await lifecycleCounts()).toEqual(before)
    await test.info().attach('universal-chat-rerun', {
      body: JSON.stringify({ conversation, projectId, run, before, after: await lifecycleCounts() }),
      contentType: 'application/json',
    })
  } finally {
    await tab.close()
  }
}
