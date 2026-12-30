import { randomUUID } from 'node:crypto'

import { expect, test } from '@playwright/test'

import prisma from '../src/config/db-config'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'
import { hashQualityJourneyExecutionValue as hash } from '../src/lib/quality-journey'
import { createAppManagedJourney } from '../src/services/coordinator/quality-journey-service'

const digest = (character: string) => `sha256:${character.repeat(64)}`

async function seedTriageReport() {
  const targetProjectId = randomUUID()
  const environmentId = `environment-${targetProjectId}`
  const executionCycleId = `execution-${targetProjectId}`
  const workItemId = `work-${targetProjectId}`
  const assignmentId = `assignment-${targetProjectId}`
  const reportRevisionId = `report-${targetProjectId}`

  await createTargetProjectFixture(prisma, {
    id: targetProjectId,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: `e2e-triage:${targetProjectId}`,
    canonicalPath: `/tmp/${targetProjectId}`,
    displayName: 'Journey triage browser test',
    fingerprint: hash(targetProjectId),
  })
  await prisma.environment.create({
    data: { id: environmentId, targetProjectId, name: 'triage local', baseUrl: 'https://example.test' },
  })
  const created = await createAppManagedJourney({
    targetProjectId,
    idempotencyKey: `create-${targetProjectId}`,
    requirement: { objective: 'Render an immutable triage report.', environmentIds: [environmentId] },
  })
  const journeyId = created.journey.journeyId
  const cycleId = created.journey.activeCycleId
  const input = {
    journeyId,
    targetProjectId,
    executionCycleId,
    cycleId,
    analysis: {
      artifactId: 'analysis-e2e',
      revisionId: 'analysis-e2e-r1',
      contentHash: digest('b'),
      content: { requirements: [{ requirementId: 'REQ-E2E', statement: 'A triage report is visible.' }] },
    },
    scenarios: [
      {
        artifactId: 'scenario-e2e',
        revisionId: 'scenario-e2e-r1',
        contentHash: digest('c'),
        intent: { requirementIds: ['REQ-E2E'] },
      },
    ],
    runs: [
      {
        testRunId: 'test-run-e2e',
        runId: 'run-e2e',
        scenarioRevisionId: 'scenario-e2e-r1',
        evidenceReceiptId: 'receipt-e2e',
        receiptHash: digest('d'),
        evidence: { result: 'FAILED', status: 'COMPLETED', evidenceHealth: 'valid', missingArtifacts: [] },
      },
    ],
  }
  const inputHash = hash(input)
  const report = {
    schemaVersion: 'appraise.quality-journey/v1' as const,
    reportRevisionId,
    executionCycleId,
    cycleId,
    inputHash,
    summary: 'The immutable evidence identifies an automation checkout defect.',
    findings: [
      {
        findingId: 'finding-e2e',
        testRunId: 'test-run-e2e',
        evidenceReceiptId: 'receipt-e2e',
        scenarioRevisionId: 'scenario-e2e-r1',
        requirementIds: ['REQ-E2E'],
        kind: 'VALIDATION_REALIZATION_DEFECT' as const,
        targetOutcome: 'NOT_EVALUATED' as const,
        confidence: 'HIGH' as const,
        rationale: 'The sealed run failed before confirmation.',
        competingHypotheses: [],
        unresolved: false,
        postmortem: {
          observation: 'Confirmation absent.',
          expectedBehavior: 'Confirmation visible.',
          causalAnalysis: 'Target response failed.',
          nextAction: 'Correct checkout and rerun.',
        },
      },
    ],
    coverage: [
      {
        requirementId: 'REQ-E2E',
        scenarioRevisionIds: ['scenario-e2e-r1'],
        testRunIds: ['test-run-e2e'],
        outcome: 'NOT_EVALUATED' as const,
        rationale: 'The exact run is sealed.',
      },
    ],
    residualRisks: ['The correction needs a fresh execution cycle.'],
    recommendations: ['Correct checkout confirmation.'],
    remediation: {
      kind: 'AUTOMATION_CORRECTION' as const,
      findingIds: ['finding-e2e'],
      scenarioRevisionIds: ['scenario-e2e-r1'],
      scope: 'Refresh the checkout automation.',
    },
  }
  const contentHash = hash({ report, source: input })

  await prisma.qualityJourneyExecutionCycle.create({
    data: {
      id: executionCycleId,
      journeyId,
      targetProjectId,
      cycleId,
      preparedCapsulesJson: '[]',
      preparedCapsulesHash: hash([]),
      environmentId,
      environmentSnapshotJson: '{}',
      environmentSnapshotHash: digest('e'),
      environmentSnapshotVersion: 1,
      targetFingerprint: digest('a'),
      stateHash: digest('f'),
      idempotencyKey: `execution-${targetProjectId}`,
      requestHash: digest('1'),
      status: 'COMPLETED',
      completedAt: new Date(),
    },
  })
  await prisma.qualityJourneyWorkItem.create({
    data: {
      id: workItemId,
      journeyId,
      targetProjectId,
      cycleId,
      role: 'TRIAGER',
      status: 'COMPLETED',
      inputHash,
      roleContractDigest: digest('2'),
      inputArtifactRefsJson: '[]',
      allowedOutputsJson: '[]',
      completionCriteriaJson: '[]',
      authorizationScopeJson: '{}',
    },
  })
  await prisma.qualityJourneyTriageAssignment.create({
    data: { id: assignmentId, journeyId, executionCycleId, workItemId, inputHash, inputJson: JSON.stringify(input) },
  })
  await prisma.qualityJourneyTriageReport.create({
    data: {
      id: reportRevisionId,
      journeyId,
      assignmentId,
      contentHash,
      reportJson: JSON.stringify(report),
      idempotencyKey: `report-${targetProjectId}`,
      requestHash: digest('3'),
    },
  })
  await prisma.qualityJourney.update({
    where: { id: journeyId },
    data: { stage: 'REPORT_REVIEW', stateHash: digest('4'), activeTriageReportId: reportRevisionId },
  })
  return { journeyId, targetProjectId }
}

test('Journey triage renders persisted report lineage and full-report revision controls @smoke', async ({
  page,
  context,
  baseURL,
}) => {
  const { journeyId, targetProjectId } = await seedTriageReport()
  await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))

  await page.goto(`/quality-journeys/${journeyId}?project=${targetProjectId}`)

  await expect(page.getByLabel('Triage report history').getByText('Results', { exact: true })).toBeVisible()
  await page.getByText('Technical details and sealed evidence', { exact: true }).click()
  await expect(page.getByText('sealed receipt')).toBeVisible()
  await expect(page.getByLabel('Triage report history').getByText('0 passed · 0 failed · 1 unverified')).toBeVisible()
  await expect(page.getByLabel('Known failures and limitations')).toContainText(
    'The sealed run failed before confirmation.',
  )
  await page.getByText('View evidence', { exact: true }).click()
  await expect(
    page.getByLabel('Triage report history').getByText('VALIDATION_REALIZATION_DEFECT', { exact: true }),
  ).toBeVisible()
  const review = page.getByRole('region', { name: 'Full report review controls' })
  await expect(review.getByRole('button', { name: 'Approve test correction', exact: true })).toBeEnabled()
  await review.getByText('Request report changes', { exact: true }).click()
  const feedback = review.getByLabel('What should Appraise reconsider?', { exact: true })
  await expect(feedback).toBeVisible()
  const request = review.getByRole('button', { name: 'Request changes', exact: true })
  await expect(request).toBeDisabled()
  await feedback.fill('Reassess the complete attribution against the sealed receipt.')
  await expect(request).toBeEnabled()
  await request.click()
  await expect(
    page.getByText('FULL_REPORT_REVISION: Reassess the complete attribution against the sealed receipt.'),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Request changes' })).toHaveCount(0)
  expect(errors).toEqual([])
})

test('Journey terminal review preserves artifact navigation and blocks acceptance without rationale @smoke', async ({
  page,
  context,
  baseURL,
}) => {
  const { journeyId, targetProjectId } = await seedTriageReport()
  await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(`/quality-journeys/${journeyId}?project=${targetProjectId}`)
  const terminal = page.getByLabel('Terminal journey review')
  await expect(terminal.getByText('Close journey', { exact: true })).toBeVisible()
  await expect(terminal.getByRole('button', { name: 'Accept risks and close journey' })).toBeDisabled()
  await expect(terminal.getByLabel('Known failures and limitations')).toContainText('fresh execution cycle')
  await page.getByText('History', { exact: true }).click()
  await page.getByRole('link', { name: 'Browse files and evidence' }).click()
  await expect(page.getByRole('heading', { name: 'Artifact library', exact: true })).toBeVisible()
  const response = await page.request.get(`/quality-journeys/${journeyId}/artifacts/export?project=${targetProjectId}`)
  expect(response.ok()).toBe(true)
  const manifest = await response.text()
  expect(manifest).toContain(journeyId)
  expect(manifest).toContain('TRIAGE_FINDING')
  expect(manifest).not.toContain('environmentSnapshotJson')
  expect(errors).toEqual([])
})

test('Journey responsive focus, keyboard History, and artifact search share durable state @smoke', async ({
  page,
  context,
  baseURL,
}) => {
  const { journeyId, targetProjectId } = await seedTriageReport()
  await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const failures: string[] = []
  page.on('requestfailed', request => {
    const reason = request.failure()?.errorText ?? 'unknown'
    // Next cancels speculative prefetches when viewport and navigation change.
    if (reason !== 'net::ERR_ABORTED') failures.push(`${reason}: ${request.url()}`)
  })
  await page.goto(`/quality-journeys/${journeyId}?project=${targetProjectId}`)
  await expect(page.getByRole('region', { name: 'Current journey focus' })).toBeVisible()
  await expect(page.getByText('History', { exact: true })).toBeVisible()
  for (const width of [320, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  }
  const history = page.locator('details#history')
  await history.locator(':scope > summary').press('Enter')
  await expect(history).toHaveAttribute('open', '')
  const brief = page.getByRole('region', { name: 'Brief', exact: true }).getByRole('link', { name: 'Original brief' })
  const briefHref = await brief.getAttribute('href')
  expect(briefHref).toMatch(
    new RegExp(`^/quality-journeys/${journeyId}/artifacts/REQUIREMENT_REVISION%3A[^?]+\\?project=${targetProjectId}$`),
  )
  const evidenceLink = history.getByRole('link', { name: 'Browse files and evidence' })
  for (
    let index = 0;
    index < 12 && !(await evidenceLink.evaluate(element => element === document.activeElement));
    index++
  ) {
    await page.keyboard.press('Tab')
  }
  await expect(evidenceLink).toBeFocused()
  await page.keyboard.press('Enter')
  await page.getByRole('searchbox', { name: 'Search artifacts' }).fill('TRIAGE_FINDING')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(page).toHaveURL(/query=TRIAGE_FINDING/)
  await expect(page.getByRole('region', { name: 'Journey artifacts' })).toContainText('finding-e2e')
  for (const width of [320, 768]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  }
  await expect(page.getByRole('button', { name: 'Previous', exact: true })).toBeDisabled()
  expect(errors).toEqual([])
  expect(failures).toEqual([])
})
