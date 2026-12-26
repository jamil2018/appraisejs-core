import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { PrismaClient } from '@prisma/client'
import { selectTestSuites, selectStepDefinitionForFlow } from './helpers/forms'
import { ROOT_MODULE_UUID } from '../src/constants/form-opts/module-form-opts'
import { createModuleInTransaction } from '../src/services/module/module-service'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'

// Only the test worker creates projects. The app server uses its normal transaction limits.
const prisma = new PrismaClient({ transactionOptions: { timeout: 30_000 } })
test.afterAll(async () => {
  await prisma.$disconnect()
})

async function workspace(displayName: string, baseUrl: string) {
  const id = randomUUID()
  await createTargetProjectFixture(prisma, {
    id,
    kind: 'LOCAL_WORKSPACE',
    canonicalIdentity: 'knowledge:' + id,
    canonicalPath: join(tmpdir(), id),
    displayName,
    fingerprint: id,
  })
  await prisma.environment.create({ data: { targetProjectId: id, name: 'Public', baseUrl } })
  for (const name of ['Dispatch', 'Promotions']) {
    await prisma.$transaction(tx => createModuleInTransaction(tx, { name, parentId: ROOT_MODULE_UUID }, id))
  }
  return id
}

async function send(page: Page, content: string, expected: string) {
  const answers = page.locator('li[data-role="APPRAISE"]')
  const index = await answers.count()
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await composer.fill(content)
  await composer.press('Enter')
  await expect(answers.nth(index)).toContainText(expected, { timeout: 120_000 })
  console.log(content, await answers.nth(index).innerText())
}

const prompt = 'Which cart totals should we compare?'
const missing = 'No user amount supplied. Confirm the requirement.'
const fresh = (id: string) => '/conversations/new?project=' + id

async function switchProject(page: Page, displayName: string, id: string) {
  await page.getByRole('link', { name: 'New chat in ' + displayName, exact: true }).click()
  await expect(page).toHaveURL(fresh(id))
}

async function authorScenario(page: Page, id: string) {
  const suite = 'Mobile journeys'
  const title = 'Free shipping at $62 on Grove mobile'
  await page.goto('/test-suites/create?project=' + id)
  await page.getByPlaceholder('Enter name for your test suite').fill(suite)
  await page.getByRole('combobox', { name: 'Module', exact: true }).click()
  await page.getByRole('option', { name: 'Dispatch', exact: true }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Actions for ' + suite })).toBeVisible()
  await page.goto('/test-cases/create?project=' + id)
  await page.getByRole('textbox', { name: 'Title' }).fill(title)
  await selectTestSuites(page, suite)
  await page.getByRole('button', { name: /Continue/ }).click()
  await selectStepDefinitionForFlow(page, 'Navigate to URL')
  await page.getByRole('textbox', { name: 'url' }).fill('/explore')
  await page.getByRole('button', { name: 'Save step' }).click()
  await expect(page.getByRole('button', { name: 'Remove Navigate to URL' })).toBeVisible()
  await page.getByRole('button', { name: 'Save test case' }).click()
  await expect.poll(() => new URL(page.url()).pathname, { timeout: 120_000 }).toBe('/test-cases')
  await expect(page.getByText(title, { exact: true }).filter({ visible: true }).first()).toBeVisible()
  const saved = await prisma.testCase.findFirstOrThrow({ where: { targetProjectId: id, title, archivedAt: null } })
  await page.goto(fresh(id))
  await send(page, 'Find saved scenarios for Free shipping', title)
  const link = page.locator('li[data-role="APPRAISE"]').last().locator('a[href^="/test-cases/modify/"]')
  await expect(link).toHaveAttribute('href', '/test-cases/modify/' + saved.id + '?project=' + id)
  console.log('Manual case returned by Chat', saved.id)
}

async function mapFeature(page: Page, name: string) {
  await send(page, '"Free shipping" belongs in "' + name + '"', 'Saved a project coverage note.')
  await expect(page.locator('li[data-role="APPRAISE"]').last()).toContainText(name)
}

async function journey(
  page: Page,
  id: string,
  origin: string,
  destination: string,
  stale?: (journeyId: string) => void,
) {
  await page.goto(fresh(id))
  const composer = page.getByRole('textbox', { name: 'Message the assistant' })
  await composer.fill('Test free shipping')
  await composer.press('Enter')
  const objective = 'Check free shipping. Verify the public Explore heading at ' + origin + '/explore'
  await page.getByRole('textbox', { name: 'What do you want to validate?' }).fill(objective)
  await page.getByRole('button', { name: 'Start journey', exact: true }).click()
  await expect(page).toHaveURL(/\/quality-journeys\/qjy_[^/?]+\?project=/)
  const journeyId = new URL(page.url()).pathname.split('/').at(-1)!
  const where = { journeyId, targetProjectId: id }
  stale?.(journeyId)
  await page.getByRole('button', { name: 'Approve criteria' }).click()
  const review = page.getByRole('button', { name: 'Approve pending scenarios' })
  const finding = page.getByRole('region', { name: /Potential regression/ })
  const summary = page.getByText(/Product knowledge and evidence/)
  await expect(stale ? finding : summary).toBeVisible({ timeout: 180_000 })
  const decision = await prisma.qualityJourneyAnalysisDecision.findFirstOrThrow({
    where: { journeyId },
    include: { artifact: true },
  })
  const { discoveryTarget } = JSON.parse(decision.artifact.artifactJson)
  const brief = await prisma.qualityJourneyRevision.findFirstOrThrow({ where: { journeyId } })
  const discovery = await prisma.qualityJourneyDiscoveryRevision.findFirstOrThrow({ where: { journeyId } })
  const scope = JSON.parse(discovery.resourceScopeJson)
  console.log('Discovery inventory', [...new Set(scope.resources.map((row: { kind: string }) => row.kind))])
  expect(brief.contentJson).not.toMatch(/Grove|\$[0-9]+|90 dollars/)
  expect(decision.artifact.artifactJson).not.toMatch(/Grove|\$[0-9]+|90 dollars/)
  const group = await prisma.locatorGroup.findFirstOrThrow({
    where: { targetProjectId: id, id: discoveryTarget.locatorGroupId },
    include: { module: true },
  })
  expect(group.module.name).toBe(destination)
  const lookup = await prisma.journeyDesignCheckpoint.findFirstOrThrow({
    where: { ...where, operation: 'lookup_product_knowledge' },
  })
  const check = await prisma.journeyVerification.findFirstOrThrow({ where })
  console.log({
    journeyId,
    destination: group.module.name,
    verification: check.id,
    observations: JSON.parse(check.observationIdsJson),
    lookup: lookup.status,
    claim: check.claimRevisionId,
    status: check.status,
    reason: check.reason,
  })
  const observations = await prisma.journeyObservation.findMany({
    where: { ...where, id: { in: JSON.parse(check.observationIdsJson) }, runId: check.runId },
  })
  expect(observations.length).toBeGreaterThan(0)
  expect(observations).toHaveLength(JSON.parse(check.observationIdsJson).length)
  expect(await prisma.qualityJourneyExecutionConsent.count({ where: { journeyId } })).toBe(0)
  expect(observations.map(row => row.snapshotJson).join('')).not.toContain('90 dollars')
  expect(check.method).toBe('OWNED_CHROMIUM_V1')
  if (stale) {
    await expect(review).toHaveCount(0)
    expect(await prisma.qualityJourneyScenarioPortfolioRevision.count({ where })).toBe(0)
    await expect(finding).toContainText('Explore')
    expect(check).toMatchObject({ status: 'UNRESOLVED', reason: 'TARGET_NOT_FOUND' })
  } else {
    expect(check.status).toBe('VERIFIED')
    expect(check.claimRevisionId).toBeTruthy()
    const design = await prisma.journeyDesign.findFirstOrThrow({ where })
    const { pins } = JSON.parse(design.planJson!)
    expect(pins[JSON.parse(lookup.detailJson).probeId]).toBe(check.id)
    const evidence = summary.locator('..')
    await summary.click()
    await expect(
      evidence.getByText(lookup.status === 'MISS' ? 'Verified' : 'Verified again', { exact: true }),
    ).toBeVisible()
    await evidence.getByText('Technical details', { exact: true }).click()
    await expect(evidence.getByText('Claim revision · ' + check.claimRevisionId)).toBeVisible()
    await expect(evidence.getByText('Verification · ' + check.id)).toBeVisible()
    await evidence.getByText(/View observation 1/).click()
    await expect(evidence.getByRole('list', { name: 'Observed page structure' })).toContainText('Explore')
    // A downstream stall must not conceal which knowledge was used or skip the isolation checks.
    const recovery = page.getByRole('button', { name: 'Recover retained proposal', exact: true })
    const interrupted = page.getByText('Page captured. The agent couldn’t finish reviewing it.', { exact: true })
    await expect(review.or(recovery).or(interrupted).first()).toBeVisible({ timeout: 180_000 })
    if (await recovery.isVisible()) {
      console.log('Scenario publication stalled. Recovering retained proposal once.', journeyId)
      await recovery.click()
    }
    await expect.soft(review, 'Scenario publication for ' + journeyId).toBeVisible()
    if (await review.isVisible()) await checkScenario(where, check, observations[0].id)
  }
  return {
    lookup: lookup.status,
    claim: check.claimRevisionId,
    source: JSON.parse(lookup.detailJson).claimRevisionId,
    observations: observations.map(row => row.id),
    journeyId,
  }
}

async function checkScenario(
  where: { journeyId: string; targetProjectId: string },
  check: { id: string; claimRevisionId: string | null },
  observationId: string,
) {
  const portfolios = await prisma.qualityJourneyScenarioPortfolioRevision.findMany({
    where,
    include: { scenarios: true },
  })
  expect(portfolios).toHaveLength(1)
  expect(portfolios[0].scenarios).toHaveLength(1)
  const { behavioralIntentJson: intent, enrichmentJson } = portfolios[0].scenarios[0]
  const receipt = JSON.parse(JSON.parse(enrichmentJson).feasibilityNotes[0])
  expect(receipt).toMatchObject({
    kind: 'verified-design/v1',
    claimRevisionId: check.claimRevisionId,
    verificationId: check.id,
    observationId,
  })
  console.log('Scenario bound to verification', portfolios[0].id, receipt.verificationId)
  expect(JSON.parse(intent).expectedSignals).toContain('“Explore” is visible.')
  expect(intent).not.toMatch(/\$\d+|90 dollars/)
}

test('project knowledge from Chat to reviewed Journey', async ({ page, baseURL }) => {
  test.setTimeout(1_800_000)
  let changedJourney: string | undefined
  let visits = 0
  const server = createServer(async (req, res) => {
    if (req.method !== 'GET' || req.url !== '/explore') return res.writeHead(404).end()
    visits++
    // Simulate a change after discovery, just as the app goes to recheck the saved claim.
    const changed =
      changedJourney &&
      (await prisma.journeyDesignCheckpoint.findFirst({
        where: { journeyId: changedJourney, operation: 'lookup_product_knowledge' },
        select: { id: true },
      }))
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.end(
      '<title>Store</title><main><h1>' +
        (changed ? 'Offers' : 'Explore') +
        '</h1><h2>Free shipping from 90 dollars</h2></main>',
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  try {
    const suffix = randomUUID().slice(0, 8)
    const id = await workspace('Northstar ' + suffix, origin)
    const other = await workspace('Acme ' + suffix, origin)
    console.log({ northstar: id, acme: other, origin })
    const context = page.context()
    await context.addCookies([{ name: 'appraise-active-project', value: id, url: baseURL! }])
    await page.goto(fresh(id))
    await send(page, 'Our free shipping threshold is $50.', 'User amounts in order $50.')
    await send(page, 'Correction, free shipping starts at $75.', 'User amounts in order $50, $75.')
    await expect(page).toHaveURL(/\/conversations\/[a-f0-9-]+\?project=/)
    const url = page.url()
    console.log('Reopening', url)
    await page.close()
    page = await context.newPage()
    await page.goto(url)
    await send(page, prompt, 'User amounts in order $50, $75. Compare $74 with $75.')
    await page.goto(fresh(id))
    await send(page, prompt, missing)
    await authorScenario(page, id)
    await page.goto(fresh(id))
    await mapFeature(page, 'Promotions')
    const first = await journey(page, id, origin, 'Promotions')
    expect(first.lookup).toBe('MISS')
    await page.goto(fresh(id))
    await send(page, 'Where can I inspect my requirements?', 'Open Knowledge')
    await page.getByRole('link', { name: /Open Knowledge/ }).click()
    const entry = page.getByRole('region', { name: 'Requirements' }).getByRole('link')
    await expect(entry).toContainText('Approved')
    await entry.click()
    await expect(page.getByRole('heading', { name: 'The Explore heading is visible to visitors.' })).toBeVisible()
    await expect(page.getByText('intake.objective', { exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Open Journey' })).toHaveAttribute(
      'href',
      '/quality-journeys/' + first.journeyId + '?project=' + id,
    )
    await page.goto(fresh(id))
    await send(page, 'What did Journey ' + first.journeyId + ' observe?', 'Open saved Journey')
    await expect(page.locator('li[data-role="APPRAISE"]').last()).toContainText('Journey stage:')
    await page.goto(fresh(id))
    await send(page, 'Free shipping belongs in Dispatch.', missing)
    await mapFeature(page, 'Dispatch')
    await switchProject(page, 'Acme ' + suffix, other)
    await expect(page.locator('li[data-role="USER"]')).toHaveCount(0)
    await send(page, prompt, missing)
    await send(page, 'Our free shipping threshold is $30.', 'User amounts in order $30.')
    await send(page, prompt, 'User amounts in order $30. Compare $29 with $30.')
    await mapFeature(page, 'Promotions')
    await page.goto('/knowledge?project=' + other)
    await expect(page.getByText('No requirements yet', { exact: true })).toBeVisible()
    const foreign = await journey(page, other, origin, 'Promotions')
    expect(foreign.lookup).toBe('MISS')
    expect(foreign.claim).not.toBe(first.claim)
    await switchProject(page, 'Northstar ' + suffix, id)
    await page.close()
    page = await context.newPage()
    const before = visits
    const again = await journey(page, id, origin, 'Dispatch')
    expect(again).toMatchObject({ lookup: 'CANDIDATE', source: first.claim, claim: first.claim })
    expect(again.observations.every(row => !first.observations.includes(row))).toBe(true)
    expect(visits).toBeGreaterThan(before)
    const stale = await journey(page, id, origin, 'Dispatch', key => {
      changedJourney = key
    })
    expect(stale).toMatchObject({ lookup: 'CANDIDATE', source: first.claim })
  } finally {
    server.close()
  }
})
