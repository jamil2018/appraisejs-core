import { checkProjectExport, checkExportReport } from './helpers/project-export-check'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { expect, test } from '@playwright/test'

import {
  pinRequiredReceiptStage,
  qualifyPackagedReceiptRecovery,
  verifyPendingReceiptStage,
} from './helpers/packaged-receipt-recovery'
import { packagedReceiptServer, type ReceiptBoundary } from './helpers/packaged-receipt-server'
import { READ_ONLY_RECEIPT_HTML } from './helpers/read-only-receipt.mjs'
import { verifyHistoricalRunFromProjectChat } from './helpers/universal-chat-rerun'
import { verifyHistoricalCheckout } from './helpers/historical-checkout'
import prisma from '../src/config/db-config'
import { hashQualityJourneyExecutionValue as hash } from '../src/lib/quality-journey'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'
import { savePickedLocatorFromRequest } from '../src/services/locator/locator-service'
import { completeCollaborationFixtureCoverage } from '../src/services/repository-collaboration/collaboration-coverage.test-fixture'

function fixture<T>(script: string, ...args: string[]): T {
  const output = execFileSync(process.execPath, ['--import', 'tsx', script, ...args], {
    cwd: process.cwd(),
    env: process.env,
    encoding: 'utf8',
    timeout: 90_000,
  })
  const line = output.split('\n').find(value => value.startsWith('APPRAISE_E2E_FIXTURE='))
  if (!line) throw new Error(`The disposable ${script} fixture returned no scope.`)
  return JSON.parse(line.slice('APPRAISE_E2E_FIXTURE='.length)) as T
}

function analysis(input: object) {
  return fixture<{ journey: { journeyId: string }; revisionId: string }>(
    'e2e/helpers/quality-journey-analysis-fixture.ts',
    JSON.stringify(input),
  )
}

async function continuePilot(
  workspace: string,
  baseUrl: string,
  journeyId: string,
  projectId: string,
  review: () => Promise<void>,
) {
  const worker = spawn(process.execPath, [
    '--import',
    'tsx',
    'e2e/helpers/chat-first-checkout-pilot-fixture.ts',
    'continue-reviewed',
    workspace,
    baseUrl,
    journeyId,
    projectId,
  ])
  const completion = once(worker, 'close')
  let diagnostics = ''
  worker.stderr.setEncoding('utf8').on('data', chunk => {
    diagnostics = (diagnostics + chunk).slice(-8000)
  })
  const lines = createInterface({ input: worker.stdout })
  let result:
    | {
        journeyId: string
        targetProjectId: string
        environmentId: string
        environmentHash?: string
        scenarioRevisionId: string
        preparedRuntimeCapsuleIds: string[]
      }
    | undefined
  try {
    for await (const line of lines) {
      if (line === 'APPRAISE_E2E_SCENARIO_READY') {
        await review()
        worker.stdin.end('continue\n')
      }
      if (line.startsWith('APPRAISE_E2E_FIXTURE=')) result = JSON.parse(line.slice('APPRAISE_E2E_FIXTURE='.length))
    }
    const [code] = await completion
    if (code !== 0 || !result) throw new Error(`The Journey preparation fixture did not complete. ${diagnostics}`)
    return result
  } finally {
    lines.close()
    if (worker.exitCode === null) worker.kill()
  }
}

test('a historical checkout retains its reviewed failure and rerun evidence', async ({ page, context, baseURL }) => {
  test.setTimeout(480_000)
  const projectExport = process.env.APPRAISE_E2E_PROJECT_EXPORT === '1'
  const receiptPilot = process.env.APPRAISE_E2E_RECEIPT_PILOT
  const packagePath = process.env.APPRAISE_RECEIPT_RESTART_PACKAGE
  const boundary = process.env.APPRAISE_RECEIPT_RESTART_BOUNDARY as ReceiptBoundary | undefined
  const closureFixture = process.env.APPRAISE_RECEIPT_CLOSURE
  if (
    closureFixture &&
    (!packagePath || boundary !== 'before-seal' || !['pass', 'fail', 'unavailable'].includes(closureFixture))
  ) {
    throw new Error('The packaged closure rehearsal needs the before-seal boundary and a defined result.')
  }
  if (
    packagePath &&
    (receiptPilot !== 'native' || !boundary || !['before-claim', 'after-claim', 'before-seal'].includes(boundary))
  ) {
    throw new Error('The packaged restart rehearsal needs the native receipt pilot and an exact boundary.')
  }
  const packaged = packagePath ? await packagedReceiptServer(packagePath) : undefined
  if (receiptPilot && !['native', 'unsupported', 'rollback', 'saved-heading'].includes(receiptPilot))
    throw new Error('Unknown receipt pilot.')
  const unsupported = receiptPilot === 'unsupported'
  const savedHeading = receiptPilot === 'saved-heading'
  const historicalReceipt = receiptPilot === 'native' || savedHeading
  const receiptBrief = savedHeading
    ? 'Verify the saved Receipt heading in M10 checkout is visible and contains the literal LOCAL-123 without submitting an order.'
    : unsupported
      ? 'Verify the preseeded guest checkout receipt without submitting an order. Wait for exact pathname /checkout.'
      : 'Verify the preseeded guest checkout receipt without submitting an order.'
  const nativeProject = process.env.APPRAISE_NATIVE_JOURNEY_PROJECT
  const portableProject = process.env.APPRAISE_E2E_PORTABLE_CHECKOUT_PROJECT ?? nativeProject
  if (receiptPilot && !portableProject) throw new Error('The receipt pilot needs a disposable portable project ID.')
  const expectsNative = Boolean(nativeProject && !unsupported && receiptPilot !== 'rollback')
  const projectFramework =
    expectsNative && process.env.APPRAISE_NATIVE_JOURNEY_TARGET === 'playwright' ? ('PLAYWRIGHT' as const) : undefined
  const historicalPilot =
    !portableProject &&
    !!process.env.APPRAISE_E2E_CHAT_JOURNEY_DB &&
    !['CF12_CLOSE_PILOT', 'CF13_VERIFY_RERUN', 'CF14_VERIFY_EXPORT'].some(flag => process.env[flag] === 'true')
  const variant = process.env.CF06_PILOT_VARIANT ?? (historicalPilot ? 'failed' : 'passed')
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl?.startsWith('file:') || databaseUrl.includes('project.db'))
    throw new Error('The pilot requires a disposable SQLite database.')
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'appraise-chat-pilot-'))
  const targetProjectId = portableProject ?? randomUUID()
  const typedPreflight = Boolean(
    expectsNative && process.env.APPRAISE_NATIVE_TYPED_PREFLIGHT_PROJECT === targetProjectId,
  )
  let checkoutVisits = 0
  let nonGetRequests = 0
  let repaired = false
  let holdCheckout = false
  const heldResponses = new Set<ServerResponse>()
  const abortHeldResponses = () => {
    for (const response of heldResponses) response.destroy()
    heldResponses.clear()
  }
  const target = createServer((request, response) => {
    if (receiptPilot && request.method !== 'GET') {
      nonGetRequests++
      return void response.writeHead(405, { Allow: 'GET' }).end()
    }
    if (request.url !== '/checkout') return void response.writeHead(404).end()
    checkoutVisits++
    if (holdCheckout) {
      heldResponses.add(response)
      response.once('close', () => heldResponses.delete(response))
      return
    }
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end(
        receiptPilot
          ? savedHeading
            ? READ_ONLY_RECEIPT_HTML.replace(
                '<h1>Preseeded guest checkout receipt</h1>',
                '<h1 id="receipt">Order number: LOCAL-123</h1><h2 id="replacement">No order number</h2>',
              )
            : closureFixture === 'fail'
              ? READ_ONLY_RECEIPT_HTML.replace(
                  '<title>Order number: LOCAL-123</title>',
                  '<title>Receipt title absent</title>',
                )
              : READ_ONLY_RECEIPT_HTML
          : variant === 'failed' && !repaired
            ? '<!doctype html><title>Order confirmed</title><main id="confirmation"><h1>Order confirmed</h1><p>The purchase was submitted.</p></main>'
            : '<!doctype html><title>Order number: LOCAL-123 | 1 pen</title><main id="confirmation"><h1>Order confirmed</h1><p>Order number: LOCAL-123</p></main>',
      )
  })
  try {
    await new Promise<void>((resolve, reject) => {
      target.once('error', reject)
      target.listen(0, '127.0.0.1', resolve)
    })
    const address = target.address()
    if (!address || typeof address === 'string') throw new Error('The checkout target has no local address.')
    const baseUrl = `http://127.0.0.1:${address.port}/checkout`
    await createTargetProjectFixture(prisma, {
      id: targetProjectId,
      kind: 'LOCAL_WORKSPACE',
      canonicalIdentity: `e2e-pilot:${targetProjectId}`,
      canonicalPath: workspace,
      displayName: 'Disposable checkout pilot',
      automationFramework: projectFramework,
      fingerprint: hash(targetProjectId),
    })
    await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])

    async function createCheckoutGroup() {
      await prisma.module.create({ data: { id: 'm10-module', name: 'M10 checkout', targetProjectId } })
      await prisma.locatorGroup.create({
        data: {
          id: 'm10-locators',
          name: 'M10 checkout',
          route: '/checkout',
          moduleId: 'm10-module',
          targetProjectId,
        },
      })
    }
    const receiptLocatorId = randomUUID()
    const nearbyLocatorId = randomUUID()
    const foreignLocatorId = randomUUID()
    if (savedHeading) {
      await createCheckoutGroup()
      await prisma.locatorGroup.create({
        data: {
          id: 'alternate-locators',
          name: 'Alternate checkout',
          route: '/checkout',
          moduleId: 'm10-module',
          targetProjectId,
        },
      })
      const foreignProjectId = randomUUID()
      await createTargetProjectFixture(prisma, {
        id: foreignProjectId,
        kind: 'LOCAL_WORKSPACE',
        canonicalIdentity: `e2e-pilot:${foreignProjectId}`,
        canonicalPath: path.join(workspace, 'foreign'),
        displayName: 'Separate disposable project',
        fingerprint: hash(foreignProjectId),
      })
      await prisma.locator.createMany({
        data: [
          {
            id: receiptLocatorId,
            name: 'Receipt heading',
            value: 'css=#receipt',
            targetProjectId,
            locatorGroupId: 'm10-locators',
          },
          {
            id: nearbyLocatorId,
            name: 'Receipt heading',
            value: 'css=#replacement',
            targetProjectId,
            locatorGroupId: 'alternate-locators',
          },
          {
            id: foreignLocatorId,
            name: 'Receipt heading',
            value: 'css=#replacement',
            targetProjectId: foreignProjectId,
          },
        ],
      })
      // Register the seeded roots while the disposable project is still Journey-free.
      await completeCollaborationFixtureCoverage(
        prisma,
        targetProjectId,
        ['LOCATOR', 'TEST_CASE'],
        [
          { kind: 'LOCATOR', resourceId: receiptLocatorId },
          { kind: 'LOCATOR', resourceId: nearbyLocatorId },
        ],
      )
    }
    if (!projectExport) await page.goto(`/conversations/new?project=${targetProjectId}`)
    const composer = page.getByRole('textbox', { name: 'Message the assistant' })
    if (receiptPilot && !projectExport) {
      await composer.fill('Test the receipt or refunds')
      await composer.press('Enter')
      await expect(page.getByRole('list', { name: 'Messages' })).toContainText(
        'Which feature or behavior in this project would you like to test?',
      )
      await expect(page.getByRole('button', { name: 'Start journey', exact: true })).toHaveCount(0)
      expect(await prisma.qualityJourney.count({ where: { targetProjectId } })).toBe(0)
      expect(await prisma.qualityJourneyPreparedRuntimeCapsule.count()).toBe(0)
      expect(await prisma.qualityJourneyExecutionConsent.count()).toBe(0)
      expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(0)
      expect(checkoutVisits).toBe(0)
    }
    if (savedHeading) {
      const reply = page.getByRole('list', { name: 'Messages' }).locator('li[data-role="APPRAISE"]').last()
      await composer.fill('Edit locator named “Receipt heading”')
      await composer.press('Enter')
      await expect(reply).toContainText('Choose the exact record below')
      for (const id of [receiptLocatorId, nearbyLocatorId])
        await expect(reply.getByRole('link', { name: new RegExp(id) })).toBeVisible()
      await expect(reply).not.toContainText(foreignLocatorId)
      await composer.fill(`Edit locator id ${foreignLocatorId}`)
      await composer.press('Enter')
      await expect(reply).toContainText('No matching locators in this project.')
      await expect(reply.getByRole('link')).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Start journey', exact: true })).toHaveCount(0)
      expect(await prisma.qualityJourney.count()).toBe(0)
      expect(await prisma.qualityJourneyExecutionConsent.count()).toBe(0)
      expect(await prisma.qualityJourneyPreparedRuntimeCapsule.count()).toBe(0)
      expect(await prisma.testRun.count()).toBe(0)
      expect(checkoutVisits).toBe(0)
    }
    await prisma.environment.create({
      data: { id: 'm10-environment', name: 'M10 disposable', baseUrl, targetProjectId },
    })
    const historical = projectExport
      ? analysis({ targetProjectId, questions: [], historicalCheckout: true, receiptOnly: true })
      : historicalPilot
        ? analysis({ targetProjectId, questions: [], historicalCheckout: true, orderNumberPilot: true })
        : undefined
    if (!historical) {
      await composer.fill(receiptPilot ? receiptBrief : 'Test guest checkout')
      await composer.press('Enter')
      const brief = page.getByRole('textbox', { name: 'What do you want to validate?' })
      await expect(brief).toHaveValue(receiptPilot ? receiptBrief : 'Test guest checkout')
      if (!receiptPilot) await brief.fill('Check guest checkout and its order confirmation.')
    }
    const chatUrl = historical
      ? `/quality-journeys/${historical.journey.journeyId}?project=${targetProjectId}`
      : page.url()
    if (!historical) {
      await page.getByRole('button', { name: 'Start journey', exact: true }).click()
      await expect(page).toHaveURL(/\/quality-journeys\/qjy_[^/?]+\?project=/)
    }
    const { id: journeyId } = await prisma.qualityJourney.findFirstOrThrow({ where: { targetProjectId } })
    const journeyUrl = `/quality-journeys/${journeyId}?project=${targetProjectId}`
    if (!historical) await expect(page).toHaveURL(journeyUrl)
    await page.goto(chatUrl)
    await expect(page).toHaveURL(journeyUrl)
    expect(await prisma.qualityJourneyAnalysisDecision.count({ where: { journeyId } })).toBe(0)
    expect(await prisma.qualityJourneyExecutionConsent.count({ where: { journeyId } })).toBe(0)

    let reviewedRevision =
      historical ??
      analysis({
        targetProjectId,
        existing: { journeyId },
        questions: [],
        receiptOnly: savedHeading ? 'saved-heading' : Boolean(receiptPilot),
        orderNumberPilot: !receiptPilot,
      })
    expect(reviewedRevision.journey.journeyId).toBe(journeyId)
    await page.reload()
    const proposed = page.getByRole('article', { name: 'Proposed checks' })
    const reviewCard = projectExport
      ? page.getByRole('main')
      : receiptPilot
        ? proposed
        : page.getByRole('region', { name: 'Analysis questions and review controls' })
    if (projectExport) {
      await expect(reviewCard).toContainText('An order ID is shown')
    } else if (receiptPilot) {
      await proposed.getByText('Scope and revision', { exact: true }).click()
      await expect(
        proposed.getByText('In scope Read an existing guest checkout receipt', { exact: true }),
      ).toBeVisible()
      await expect(
        proposed.getByText(
          savedHeading ? 'The saved Receipt heading is visible and contains LOCAL-123' : 'An order ID is shown',
          { exact: true },
        ),
      ).toBeVisible()
      if (savedHeading)
        await expect(
          proposed.getByText('In scope Use the saved Receipt heading in M10 checkout', { exact: true }),
        ).toBeVisible()
      await expect(proposed).toContainText('1 acceptance signal in test approach revision 1.')
    } else {
      await expect(reviewCard.getByRole('region', { name: 'Acceptance criteria review' })).toContainText(
        'The confirmation page is shown',
      )
      const manual = await context.newPage()
      await manual.goto(`/quality-journeys/${journeyId}?project=${targetProjectId}`)
      await manual.getByRole('button', { name: 'Request change: An order confirmation appears.' }).click()
      await manual
        .getByRole('textbox', { name: 'Your requested change' })
        .fill('Also check that I get an order number.')
      await manual.getByRole('button', { name: 'Send change', exact: true }).click()
      await expect
        .poll(() => prisma.qualityJourneyArtifact.count({ where: { journeyId, kind: 'ANALYSIS_REVISION_FEEDBACK' } }))
        .toBe(1)
      await manual.close()
      reviewedRevision = analysis({
        targetProjectId,
        questions: [],
        orderNumberPilot: { journeyId, predecessorRevisionId: reviewedRevision.revisionId },
      })
      expect(reviewedRevision.journey.journeyId).toBe(journeyId)
      await page.reload()
      const changes = reviewCard
      await expect(changes).toContainText('The order confirmation includes an order number.')
      await expect(changes).toContainText('An order ID is shown')
    }

    if (!savedHeading) await createCheckoutGroup()
    expect(fixture<{ registryReady: boolean }>('e2e/helpers/chat-first-checkout-pilot-fixture.ts', 'registry')).toEqual(
      { registryReady: true },
    )
    await page.reload()
    await expect(reviewCard.getByRole('button', { name: 'Approve criteria' })).toBeEnabled()
    await reviewCard.getByRole('button', { name: 'Approve criteria' }).click()
    const approvalReceipt = page.getByText(`Test approach revision ${receiptPilot ? 1 : 2} approved.`, { exact: true })
    await expect(approvalReceipt).toHaveCount(1)
    await expect(approvalReceipt).toBeVisible()
    const decisions = await prisma.qualityJourneyAnalysisDecision.findMany({ where: { journeyId } })
    expect(decisions).toHaveLength(1)
    expect(decisions[0]).toMatchObject({ analysisRevisionId: reviewedRevision.revisionId, decision: 'APPROVED' })
    expect(await prisma.qualityJourney.count({ where: { targetProjectId } })).toBe(1)

    const chatPath = new URL(chatUrl, baseURL).pathname + new URL(chatUrl, baseURL).search
    const scope = { journeyId, targetProjectId }
    let requiredPin: Awaited<ReturnType<typeof pinRequiredReceiptStage>> | undefined
    if (packaged) {
      await packaged.start()
      await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: packaged.origin }])
      const stagePage = await context.newPage()
      try {
        requiredPin = await pinRequiredReceiptStage(stagePage, packaged, scope, chatPath)
      } finally {
        await stagePage.close()
      }
    }

    // Approval makes the app inspect the page with its own browser. Preparation refuses to start beside it.
    await expect
      .poll(
        async () => {
          const browsers = await prisma.qualityJourneyOwnedBrowser.findMany({ where: { journeyId } })
          return browsers.map(browser => browser.status)
        },
        { timeout: 30_000 },
      )
      .toEqual(['STOP_OBSERVED'])

    const prepared = await continuePilot(workspace, baseUrl, journeyId, targetProjectId, async () => {
      await page.goto(chatUrl)
      await expect(page.getByText('Test scenarios', { exact: true })).toBeVisible()
      if (projectExport) {
        await expect(page.getByRole('main')).toContainText('Order number: LOCAL-123')
        await page.getByRole('button', { name: 'Approve pending scenarios', exact: true }).click()
        await expect
          .poll(() => prisma.qualityJourneyScenarioDecision.count({ where: { portfolioRevision: { journeyId } } }))
          .toBe(1)
      } else if (receiptPilot) {
        const review = await context.newPage()
        try {
          await review.goto(`/quality-journeys/${journeyId}?project=${targetProjectId}#scenarios`)
          const scenario = review.getByRole('article', {
            name: 'Verify the preseeded guest checkout receipt',
            exact: true,
          })
          await expect(
            scenario.getByText('Read an existing receipt without submitting an order.', { exact: true }),
          ).toBeVisible()
          await expect(
            scenario.getByText(savedHeading ? 'LOCAL-123' : 'Order number: LOCAL-123', { exact: true }),
          ).toBeVisible()
          if (savedHeading)
            await expect(scenario.getByText('Receipt heading is visible', { exact: true })).toBeVisible()
          await expect(review.getByRole('button', { name: 'Approve exact scenario', exact: true })).toHaveCount(1)
          await scenario.getByRole('button', { name: 'Approve exact scenario', exact: true }).click()
          await expect
            .poll(() => prisma.qualityJourneyScenarioDecision.count({ where: { portfolioRevision: { journeyId } } }))
            .toBe(1)
          if (packaged) await verifyPendingReceiptStage(review, packaged, scope, chatPath)
        } finally {
          await review.close()
        }
      } else if (variant === 'passed' || historicalPilot) {
        const stale = await context.newPage()
        await stale.goto(chatUrl)
        await stale.getByRole('textbox', { name: 'Message' }).fill('Approve pending scenarios')
        await composer.fill('Approve pending scenarios')
        await composer.press('Enter')
        await expect(page.getByRole('list', { name: 'Journey discussion' })).toContainText('1 scenario approved.')
        await stale.getByRole('textbox', { name: 'Message' }).press('Enter')
        await expect(stale.getByRole('alert').filter({ hasText: /changed|stale/i })).toBeVisible()
        await stale.close()
      } else {
        const scenarioReview = await context.newPage()
        await scenarioReview.goto(`/quality-journeys/${journeyId}?project=${targetProjectId}#scenarios`)
        await scenarioReview.getByRole('button', { name: 'Approve pending scenarios', exact: true }).click()
        await expect
          .poll(() => prisma.qualityJourneyScenarioDecision.count({ where: { portfolioRevision: { journeyId } } }))
          .toBe(1)
        await scenarioReview.close()
      }
    })
    expect(prepared).toMatchObject({ journeyId, targetProjectId, environmentId: 'm10-environment' })
    expect(prepared.preparedRuntimeCapsuleIds).toHaveLength(1)
    expect(await prisma.qualityJourney.count({ where: { targetProjectId } })).toBe(1)
    expect(
      await prisma.qualityJourneyScenarioDecision.count({
        where: { portfolioRevision: { journeyId }, decision: 'APPROVED' },
      }),
    ).toBe(1)
    const visitsAfterDiscovery = checkoutVisits
    expect(await prisma.qualityJourneyExecutionConsent.count({ where: { journeyId } })).toBe(0)
    expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(0)

    if (packaged && boundary && requiredPin) {
      await qualifyPackagedReceiptRecovery({
        server: packaged,
        boundary,
        page,
        scope,
        chatPath,
        preparedId: prepared.preparedRuntimeCapsuleIds[0]!,
        traffic: () => ({ visits: checkoutVisits, nonGet: nonGetRequests }),
        holdCheckout: () => {
          holdCheckout = true
        },
        pin: requiredPin,
        closure: closureFixture
          ? {
              result: closureFixture === 'fail' ? 'FAILED' : 'PASSED',
              verifyUnavailable: closureFixture === 'unavailable',
              publish: cycleId =>
                fixture(
                  'e2e/helpers/chat-first-checkout-pilot-fixture.ts',
                  'triage',
                  journeyId,
                  targetProjectId,
                  cycleId,
                ),
            }
          : undefined,
      })
      return
    }

    const preparedSource = new Map<string, Buffer>()
    const capsule = receiptPilot
      ? await prisma.qualityJourneyPreparedRuntimeCapsule.findUniqueOrThrow({
          where: { id: prepared.preparedRuntimeCapsuleIds[0]! },
        })
      : undefined
    const receiptOperations = savedHeading
      ? ['browser.navigation.navigate.to.environment.base.url', 'browser.assertions.visible', 'browser.assertions.text']
      : [
          'browser.navigation.navigate.to.environment.base.url',
          unsupported
            ? 'browser.navigation.assertion.assert.url.route.equals'
            : 'browser.browser.assertion.assert.url.contains',
          'browser.browser.assertion.assert.page.title',
        ]
    if (capsule) {
      const manifest = JSON.parse(capsule.manifestJson)
      const steps = manifest.steps
      expect(steps.map((step: { operation: { id: string } }) => step.operation.id)).toEqual(receiptOperations)
      if (savedHeading) {
        expect(manifest.savedLocators).toEqual([
          expect.objectContaining({ id: receiptLocatorId, value: 'css=#receipt', targetProjectId }),
        ])
        expect(
          steps
            .slice(1)
            .map((step: { locatorRequirements: { locatorId: string }[] }) => step.locatorRequirements[0]!.locatorId),
        ).toEqual([receiptLocatorId, receiptLocatorId])
        expect(steps[2].parameters[0].value).toBe('LOCAL-123')
      } else {
        expect(steps[1].parameters[0].value).toBe('/checkout')
        expect(steps[2].parameters[0].value).toBe('Order number: LOCAL-123')
      }
    }
    if (portableProject) {
      await page.goto(chatUrl)
      await expect(page).toHaveURL(journeyUrl)
      await page.getByText('Inspect prepared actions', { exact: true }).click()
      const exporter = page.getByRole('region', { name: 'Prepared source export' })
      const environment = exporter.getByRole('combobox', { name: 'Export environment' })
      const framework = exporter.getByRole('combobox', { name: 'Export framework' })
      const link = exporter.getByRole('link', { name: 'Download prepared source' })
      const effects = () =>
        Promise.all([
          prisma.testRun.count({ where: { targetProjectId } }),
          prisma.qualityJourneyExecutionCycle.count({ where: { journeyId } }),
          prisma.qualityJourneyExecutionConsent.count({ where: { journeyId } }),
          prisma.qualityJourneyCommand.count({ where: { journeyId } }),
        ])
      const before = await effects()
      if (unsupported && capsule) {
        const compatibility = page.getByRole('region', { name: 'Native runner compatibility' })
        await expect(compatibility).toContainText('Requires the legacy runner')
        await expect(compatibility).toContainText(receiptOperations[1]!)
        await expect(exporter).toHaveCount(0)
        expect(prepared.environmentHash).toMatch(/^sha256:[a-f0-9]{64}$/)
        for (const target of ['playwright', 'selenium']) {
          const response = await page.request.get(`/api/quality-journeys/${journeyId}/prepared-source`, {
            params: {
              project: targetProjectId,
              capsuleId: capsule.id,
              capsuleHash: capsule.capsuleHash,
              environmentId: prepared.environmentId,
              environmentHash: prepared.environmentHash!,
              target,
            },
          })
          expect(response.status()).toBe(409)
          expect(await response.text()).toBe('This operation has not qualified for managed native execution.')
        }
      } else {
        await expect(environment).toHaveValue('')
        await expect(framework).toHaveValue('')
        await expect(link).toHaveCount(0)
        await environment.selectOption(prepared.environmentId)
        await expect(link).toHaveCount(0)
        for (const name of ['playwright', 'selenium']) {
          await framework.selectOption(name)
          const preview = exporter.getByLabel('Prepared native source code')
          if (receiptPilot) {
            await expect(preview).toHaveCount(0)
            await exporter.getByRole('button', { name: 'Preview prepared source' }).click()
            await expect(preview).toBeVisible()
          }
          await expect(link).toHaveAttribute('href', new RegExp('target=' + name + '$'))
          const downloadPromise = page.waitForEvent('download')
          await link.click()
          const download = await downloadPromise
          expect(download.suggestedFilename()).toBe(`appraise.${name}.cjs`)
          const bytes = await readFile((await download.path())!)
          const source = bytes.toString()
          expect(source).toContain(baseUrl)
          expect(source).toContain(savedHeading ? 'LOCAL-123' : 'Order number: LOCAL-123')
          if (savedHeading) {
            expect(source).toContain('#receipt')
            expect(source).not.toContain('#replacement')
          }
          for (const index of [0, 1, 2]) expect(source).toContain(`qjstep_${index}`)
          if (receiptPilot) {
            expect(await preview.textContent()).toBe(bytes.toString('utf8'))
            const again = page.waitForEvent('download')
            await link.click()
            expect(await readFile((await (await again).path())!)).toEqual(bytes)
          }
          preparedSource.set(name, bytes)
          await test.info().attach(`prepared-${name}.cjs`, { body: bytes, contentType: 'text/javascript' })
        }
      }
      if (projectExport) await checkProjectExport(page, workspace, preparedSource.get('playwright')!)
      expect(await effects()).toEqual(before)
      expect(checkoutVisits).toBe(visitsAfterDiscovery)
    }
    await page.goto(chatUrl)
    if (projectExport) {
      await page.getByRole('button', { name: 'Run tests', exact: true }).click()
      await expect
        .poll(() =>
          prisma.testRun.count({
            where: { targetProjectId, status: 'COMPLETED', result: 'PASSED', evidenceHealth: 'valid' },
          }),
        )
        .toBe(1)
      const run = await prisma.qualityJourneyExecutionCycle.findFirstOrThrow({
        where: { journeyId },
        include: { testRuns: true },
      })
      await expect
        .poll(() =>
          prisma.qualityJourneyExecutionEvidenceReceipt.count({
            where: { executionCycleId: run.id, testRunId: run.testRuns[0].testRunId },
          }),
        )
        .toBe(1)
      fixture('e2e/helpers/chat-first-checkout-pilot-fixture.ts', 'triage', journeyId, targetProjectId, run.id)
      await checkExportReport(page, targetProjectId)
      return
    }
    await page.getByRole('button', { name: 'Review run permission' }).click()
    const permission = page.getByRole('article', { name: 'Run permission' }).filter({
      has: page.getByRole('region', { name: 'Reviewed run scope' }),
    })
    await permission.getByText('Exact reviewed scope', { exact: true }).click()
    await expect(permission).toContainText(prepared.preparedRuntimeCapsuleIds[0]!)
    if (typedPreflight) await expect(permission.getByText('Typed v1', { exact: true })).toBeVisible()
    expect(await prisma.qualityJourneyExecutionCycle.count({ where: { journeyId } })).toBe(0)
    const requested = receiptPilot
      ? await prisma.qualityJourneyExecutionConsent.findFirstOrThrow({ where: { journeyId, status: 'REQUESTED' } })
      : undefined
    if (requested) {
      const scope = JSON.parse(requested.scopeJson)
      if (!expectsNative) await expect(permission).toContainText('Cucumber')
      expect(scope.nativeTarget).toBe(expectsNative ? process.env.APPRAISE_NATIVE_JOURNEY_TARGET : undefined)
      expect(scope.automationFramework).toBe(projectFramework)
      expect(scope.nativePreflight).toBe(typedPreflight ? 'typed-v1' : undefined)
      expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(0)
      expect(checkoutVisits).toBe(visitsAfterDiscovery)
      expect(nonGetRequests).toBe(0)
    }
    await permission.getByRole('button', { name: 'Allow and run these tests' }).click()
    await expect.poll(() => checkoutVisits).toBeGreaterThan(visitsAfterDiscovery)
    const cycle = await prisma.qualityJourneyExecutionCycle.findFirstOrThrow({
      where: { journeyId },
      include: { testRuns: true },
    })
    expect(cycle.testRuns).toHaveLength(1)
    const run = cycle.testRuns[0]!
    await expect
      .poll(() => prisma.testRun.findUnique({ where: { id: run.testRunId } }))
      .toMatchObject({
        status: 'COMPLETED',
        result: variant === 'failed' ? 'FAILED' : 'PASSED',
      })
    const resultCard = page.getByRole('article', { name: 'Result and evidence' })
    await expect(resultCard).toContainText(variant === 'failed' ? 'Failed' : 'Passed')
    const receipt = await prisma.qualityJourneyExecutionEvidenceReceipt.findFirstOrThrow({
      where: { executionCycleId: cycle.id, testRunId: run.testRunId },
    })
    const report = await prisma.report.findFirstOrThrow({ where: { testRunId: run.testRunId, targetProjectId } })
    expect(receipt.receiptHash).toMatch(/^sha256:[a-f0-9]{64}$/)
    const reportSteps = await prisma.reportStep.findMany({
      where: { reportScenario: { reportFeature: { reportId: report.id } } },
      orderBy: { order: 'asc' },
    })
    expect(reportSteps.some(step => step.status === 'PASSED')).toBe(true)
    if (variant === 'failed') {
      const failedStep = reportSteps.find(step => step.status === 'FAILED')
      expect(failedStep?.name).toBe('assert page title')
      expect(failedStep?.errorMessage).toContain('Order number: LOCAL-123')
      await expect(resultCard.getByRole('link', { name: 'Show me where' })).toHaveAttribute(
        'href',
        `/reports/${report.id}?project=${targetProjectId}&step=${failedStep!.id}#step-evidence`,
      )
    } else {
      expect(reportSteps.every(step => step.status === 'PASSED')).toBe(true)
    }
    if (receiptPilot && requested && capsule) {
      const finished = await prisma.testRun.findUniqueOrThrow({ where: { id: run.testRunId } })
      const attempt = await prisma.runtimeCapsuleExecutionAttempt.findUniqueOrThrow({
        where: { testRunId: run.testRunId },
      })
      const digest = (bytes: Buffer) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
      const reports = await context.newPage()
      try {
        await reports.goto(`/reports?project=${targetProjectId}`)
        await expect(reports.getByRole('heading', { name: 'Reports', exact: true })).toBeVisible()
        const row = reports.getByRole('row').filter({ has: reports.getByText(finished.name, { exact: true }) })
        await expect(row).toContainText(/Passed/i)
        const view = row.getByRole('link', { name: 'View', exact: true })
        const reportPath = `/reports/${report.id}?project=${targetProjectId}`
        await expect(view).toHaveAttribute('href', reportPath)
        await view.click()
        await expect(reports).toHaveURL(reportPath)
        await expect(reports.getByRole('heading', { name: /Test Run Report/ })).toBeVisible()
      } finally {
        await reports.close()
      }
      const reportHash = digest(await readFile(finished.reportPath!))
      const artifacts = JSON.parse(receipt.evidenceJson).artifacts
      expect(artifacts).toContainEqual(expect.objectContaining({ kind: 'report', contentHash: reportHash }))
      if (!savedHeading)
        expect(reportSteps.filter(s => !s.hidden).map(s => s.name.toLowerCase())).toEqual([
          'navigate to environment base url',
          unsupported ? 'assert url route equals' : 'assert url contains',
          'assert page title',
        ])
      expect(
        (await prisma.qualityJourneyExecutionConsent.findUniqueOrThrow({ where: { id: requested.id } })).status,
      ).toBe('CONSUMED')
      expect(nonGetRequests).toBe(0)
      await test.info().attach('scoped-receipt-pilot.json', {
        contentType: 'application/json',
        body: JSON.stringify({
          variant: receiptPilot,
          savedLocatorId: savedHeading ? receiptLocatorId : undefined,
          projectId: targetProjectId,
          journeyId,
          brief: receiptBrief,
          scenarioRevisionId: prepared.scenarioRevisionId,
          analysisApprovalId: decisions[0].id,
          capsuleId: capsule.id,
          capsuleHash: capsule.capsuleHash,
          operations: receiptOperations,
          preparedSources: Object.fromEntries(Array.from(preparedSource, ([name, bytes]) => [name, digest(bytes)])),
          consentId: requested.id,
          scopeHash: requested.scopeHash,
          scopeNativeTarget: JSON.parse(requested.scopeJson).nativeTarget ?? null,
          scopePreflight: JSON.parse(requested.scopeJson).nativePreflight ?? null,
          runId: finished.id,
          runtimeRunId: finished.runId,
          attemptId: attempt.id,
          commandHash: attempt.receiptHash,
          receiptId: receipt.id,
          receiptHash: receipt.receiptHash,
          reportId: report.id,
          reportLookup: 'project Reports list',
          ambiguousRequest: 'clarified before starting a Journey',
          unsupportedNativeExportStatus: unsupported ? 409 : null,
          reportHash,
          result: finished.result,
          steps: reportSteps.filter(s => !s.hidden).map(s => ({ id: s.id, name: s.name, status: s.status })),
          fixtureRequests: { getAfterPermission: checkoutVisits - visitsAfterDiscovery, nonGet: nonGetRequests },
        }),
      })
    }
    if (expectsNative) {
      const targetName = process.env.APPRAISE_NATIVE_JOURNEY_TARGET
      expect(['playwright', 'selenium']).toContain(targetName)
      const finished = await prisma.testRun.findUniqueOrThrow({ where: { id: run.testRunId } })
      const attempt = await prisma.runtimeCapsuleExecutionAttempt.findUniqueOrThrow({
        where: { testRunId: run.testRunId },
      })
      const payload = JSON.parse(await readFile(finished.reportPath!, 'utf8'))[0].appraiseNative
      expect(payload).toMatchObject({
        target: targetName,
        testRunId: run.testRunId,
        runId: finished.runId,
        attemptId: attempt.id,
        receiptHash: attempt.receiptHash,
        scenarioRevisionId: prepared.scenarioRevisionId,
        stepMapping: [0, 1, 2].map(index => ({ approvedStepId: `m10-step-${index}` })),
        report: {
          target: targetName,
          status: finished.result,
          steps: savedHeading
            ? [
                { status: 'PASSED' },
                { status: 'PASSED', observed: expect.stringContaining('satisfied the approved') },
                {
                  status: 'PASSED',
                  expected: 'LOCAL-123',
                  observed: expect.stringContaining('satisfied the approved'),
                },
              ]
            : [
                { status: 'PASSED' },
                receiptPilot
                  ? {
                      status: 'PASSED',
                      expected: '/checkout',
                      observed: 'The current URL matched the approved expectation.',
                    }
                  : { status: 'PASSED' },
                {
                  status: finished.result,
                  expected: 'Order number: LOCAL-123',
                  observed: variant === 'failed' ? 'Order confirmed' : 'Order number: LOCAL-123',
                },
              ],
        },
      })
      const root = path.resolve(path.dirname(finished.reportPath!), '..')
      const command = JSON.parse(await readFile(path.join(root, 'command-receipt.json'), 'utf8'))
      if (typedPreflight) {
        expect(command.nativeExecution.nativePreflight).toBe('typed-v1')
        expect(JSON.parse(attempt.preflightResultJson)).toMatchObject({
          nativePreflight: 'typed-v1',
          status: 'ready',
          checks: expect.arrayContaining([
            { order: 12, stage: 'typed-selection', code: 'PREFLIGHT_READY', status: 'passed' },
          ]),
        })
        await expect(stat(path.join(root, 'reports/preflight.json'))).rejects.toMatchObject({ code: 'ENOENT' })
      }
      const script = `appraise.${targetName}.cjs`
      expect(command.command.executionArgv[0]).toBe(script)
      const sourceHash =
        'sha256:' +
        createHash('sha256')
          .update(await readFile(path.join(root, script)))
          .digest('hex')
      expect(command.nativeExecution).toMatchObject({
        target: targetName,
        planHash: payload.planHash,
        sourceHash,
        scenarioRevisionId: payload.scenarioRevisionId,
      })
      expect(payload.sourceHash).toBe(sourceHash)
      expect(await readFile(path.join(root, script))).toEqual(preparedSource.get(targetName!))
      await test.info().attach('native-journey-execution', {
        contentType: 'application/json',
        body: JSON.stringify({
          projectId: targetProjectId,
          journeyId,
          analysisDecisionId: decisions[0].id,
          reportId: report.id,
          executionReceiptId: receipt.id,
          ...payload,
        }),
      })
      await page.goto(`/conversations/new?project=${targetProjectId}`)
      await composer.fill(`What happened to run ${run.testRunId}?`)
      await composer.press('Enter')
      const answer = page.getByRole('list', { name: 'Messages' }).locator('li[data-role="APPRAISE"]').last()
      await expect(answer).toContainText('The current report is readable and matches the saved run selection.')
      await expect(answer).toContainText(`Recorded result: ${finished.result.toLowerCase()}.`)
      const openReport = answer.getByRole('link', { name: 'Report Open report', exact: true })
      await expect(openReport).toHaveAttribute('href', `/reports/${report.id}?project=${targetProjectId}`)
      const statusChat = page.url()
      await answer.getByRole('link', { name: /^Test run Open run/i }).click()
      const sourcePanel = page.getByRole('region', { name: 'Native source', exact: true })
      await expect(sourcePanel).toContainText(targetName === 'playwright' ? 'Playwright' : 'Selenium WebDriver')
      await expect(sourcePanel).toContainText('Appraise native compiler v')
      await sourcePanel.getByText('Approved step mapping', { exact: true }).press('Enter')
      for (const index of [0, 1, 2])
        await expect(sourcePanel.getByText(`m10-step-${index}`, { exact: true })).toBeVisible()
      await sourcePanel.getByText('Preview native code', { exact: true }).press('Enter')
      await expect(sourcePanel.getByLabel('Verified native source code')).toContainText(payload.planHash)
      if (receiptPilot) {
        expect(await sourcePanel.getByLabel('Verified native source code').textContent()).toBe(
          await readFile(path.join(root, script), 'utf8'),
        )
      }
      const downloadPromise = page.waitForEvent('download')
      await sourcePanel.getByRole('link', { name: 'Download native source' }).click()
      const download = await downloadPromise
      expect(download.suggestedFilename()).toBe(script)
      expect(
        'sha256:' +
          createHash('sha256')
            .update(await readFile((await download.path())!))
            .digest('hex'),
      ).toBe(sourceHash)
      await page.goto(statusChat)
      await openReport.click()
      await expect(page.getByRole('heading', { name: /Test Run Report/ })).toBeVisible()
      await page.reload()
      await expect(page.getByRole('heading', { name: /Test Run Report/ })).toBeVisible()
      if (variant === 'failed') {
        await page.goto(chatUrl)
        await expect(page).toHaveURL(journeyUrl)
        await page.getByRole('link', { name: 'Journey stages', exact: true }).click()
        const title = 'Verified checkout result'
        await page.getByRole('textbox', { name: 'Stage key' }).fill('verified-result')
        await page.getByRole('textbox', { name: 'Stage name' }).fill(title)
        await page
          .getByRole('combobox', { name: 'Stage requirement' })
          .selectOption({ label: 'Require passing results before closure' })
        await page.getByRole('combobox', { name: 'Preview fixture' }).selectOption({ label: 'Passing test' })
        await page.getByRole('button', { name: 'Preview stage' }).click()
        await expect(page.getByRole('region', { name: title })).toContainText('The recorded test passed.')
        await page.getByRole('button', { name: 'Publish version' }).click()
        await page.getByRole('button', { name: 'Use this version' }).click()
        await expect(page.getByText('Used by this Journey')).toBeVisible()
        await page.getByRole('link', { name: 'Back to Journey' }).click()
        const stage = page.getByRole('region', { name: 'Pinned Journey stage' })
        await expect(stage).toContainText('After results · Version 1')
        await expect(stage).toContainText('The recorded test failed.')
        await expect(stage).toContainText('Closure requires verified passing results for every run.')
        fixture('e2e/helpers/chat-first-checkout-pilot-fixture.ts', 'triage', journeyId, targetProjectId, cycle.id)
        await page.goto(chatUrl)
        await expect(stage).toContainText('The recorded test failed.')
        const closure = page.getByRole('region', { name: 'Terminal journey review' })
        await expect(closure).toContainText('requires valid passing evidence for every run before closure')
        await closure
          .getByRole('textbox', { name: 'Risk acceptance rationale' })
          .fill('This disposable test verifies the published gate.')
        await closure.getByRole('checkbox').check()
        await expect(closure.getByRole('button', { name: 'Accept risks and close journey' })).toBeDisabled()
        expect(await prisma.qualityJourneyClosure.count({ where: { journeyId } })).toBe(0)
      }
      if (historicalReceipt) {
        let closedPreparationExportStatus: number | undefined
        const originalReportHash = createHash('sha256')
          .update(await readFile(finished.reportPath!))
          .digest('hex')
        if (savedHeading) {
          const changed = await savePickedLocatorFromRequest(
            {
              locatorId: receiptLocatorId,
              locatorName: 'Receipt heading',
              selector: 'css=#replacement',
              resolutionMode: 'existing',
              existingLocatorGroupId: 'm10-locators',
            },
            targetProjectId,
          )
          expect(changed).toMatchObject({ kind: 'success', locatorId: receiptLocatorId, wasUpdate: true })
          const stale = await page.request.get(`/api/quality-journeys/${journeyId}/prepared-source`, {
            params: {
              project: targetProjectId,
              target: targetName!,
              capsuleId: capsule!.id,
              capsuleHash: capsule!.capsuleHash,
              environmentId: prepared.environmentId,
              environmentHash: prepared.environmentHash!,
            },
          })
          expect(stale.status()).toBe(409)
          expect(await stale.text()).toBe('Reopen the active Preparation view to export the reviewed check.')
          closedPreparationExportStatus = stale.status()
          expect(await prisma.qualityJourneyExecutionConsent.count({ where: { journeyId } })).toBe(1)
          expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(1)
        }
        const beforeReviewVisits = checkoutVisits
        await page.goto(statusChat)
        await composer.fill(`Rerun approved check named “${run.testRunId}”`)
        await composer.press('Enter')
        const review = answer.getByRole('region', { name: 'Rerun approved check' })
        await expect(review).toContainText(savedHeading ? 'LOCAL-123' : 'Order number: LOCAL-123')
        await review.getByText('Original approval and execution', { exact: true }).click()
        for (const proof of [prepared.scenarioRevisionId, attempt.id, receipt.id])
          await expect(review).toContainText(proof)
        const allow = review.getByRole('button', { name: 'Allow and rerun' })
        await expect(allow).toBeEnabled()
        expect(await prisma.qualityJourneyExecutionConsent.count({ where: { journeyId } })).toBe(1)
        expect(checkoutVisits).toBe(beforeReviewVisits)
        expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(1)
        await allow.click()
        const successorPanel = answer.getByRole('region', { name: 'Rerun', exact: true })
        await expect(successorPanel).toBeVisible()
        const grant = await prisma.qualityJourneyExecutionConsent.findFirstOrThrow({
          where: { journeyId, id: { not: requested!.id } },
        })
        expect(JSON.parse(grant.scopeJson).nativeTarget).toBe(targetName)
        const next = await prisma.qualityJourneyExecutionCycle.findFirstOrThrow({
          where: { journeyId, predecessorExecutionCycleId: cycle.id },
          include: { testRuns: true },
        })
        expect(next.testRuns).toHaveLength(1)
        const nextId = next.testRuns[0]!.testRunId
        await expect
          .poll(() => prisma.testRun.findUnique({ where: { id: nextId } }), { timeout: 60000 })
          .toMatchObject({ status: 'COMPLETED', result: 'PASSED', evidenceHealth: 'valid' })
        const successor = await prisma.testRun.findUniqueOrThrow({ where: { id: nextId } })
        await expect
          .poll(() => prisma.qualityJourneyExecutionEvidenceReceipt.count({ where: { testRunId: nextId } }))
          .toBe(1)
        const nextEvidence = await prisma.qualityJourneyExecutionEvidenceReceipt.findFirstOrThrow({
          where: { testRunId: nextId },
        })
        const nextAttempt = await prisma.runtimeCapsuleExecutionAttempt.findUniqueOrThrow({
          where: { testRunId: nextId },
        })
        const successorSource = await readFile(path.resolve(path.dirname(successor.reportPath!), '..', script))
        expect(successorSource).toEqual(preparedSource.get(targetName!))
        const successorNative = JSON.parse(await readFile(successor.reportPath!, 'utf8'))[0].appraiseNative
        expect(successorNative).toMatchObject({
          target: targetName,
          planHash: payload.planHash,
          sourceHash,
          scenarioRevisionId: prepared.scenarioRevisionId,
          attemptId: nextAttempt.id,
        })
        expect(
          createHash('sha256')
            .update(await readFile(finished.reportPath!))
            .digest('hex'),
        ).toBe(originalReportHash)
        expect(nextAttempt.id).not.toBe(attempt.id)
        expect(nextEvidence.id).not.toBe(receipt.id)
        expect(nonGetRequests).toBe(0)
        await test.info().attach('receipt-historical-rerun.json', {
          contentType: 'application/json',
          body: JSON.stringify({
            originalRunId: run.testRunId,
            successorRunId: nextId,
            attempt: nextAttempt.id,
            receipt: nextEvidence.id,
            consent: grant.id,
            scopeHash: grant.scopeHash,
            sourceHash,
            planHash: payload.planHash,
            originalReceipt: receipt.id,
            sourceBytesMatched: true,
            originalReportHash,
            closedPreparationExportStatus,
            afterConfirmationGets: checkoutVisits - beforeReviewVisits,
            nonGetRequests,
          }),
        })
      }
      expect(await prisma.qualityJourneyExecutionCycle.count({ where: { journeyId } })).toBe(historicalReceipt ? 2 : 1)
      expect(await prisma.qualityJourneyExecutionConsent.count({ where: { journeyId } })).toBe(
        historicalReceipt ? 2 : 1,
      )
      return
    }
    if (portableProject) {
      const finished = await prisma.testRun.findUniqueOrThrow({ where: { id: run.testRunId } })
      const attempt = await prisma.runtimeCapsuleExecutionAttempt.findUniqueOrThrow({
        where: { testRunId: run.testRunId },
      })
      const feature = JSON.parse(await readFile(finished.reportPath!, 'utf8'))[0]
      const command = JSON.parse(
        await readFile(path.resolve(path.dirname(finished.reportPath!), '..', 'command-receipt.json'), 'utf8'),
      )
      expect(command.nativeExecution).toBeUndefined()
      expect(command.command.executionArgv.join(' ')).toMatch(/cucumber/)
      expect(feature.appraiseNative).toBeUndefined()
      expect(feature.elements[0].steps.filter((step: { hidden?: boolean }) => !step.hidden)).toHaveLength(3)
      expect(reportSteps.filter(step => !step.hidden)).toHaveLength(3)
      if (receiptPilot) {
        await page.goto(`/test-runs/${run.testRunId}?project=${targetProjectId}`)
        await expect(page.getByRole('region', { name: 'Native source', exact: true })).toHaveCount(0)
        await page.goto(`/reports/${report.id}?project=${targetProjectId}`)
        await expect(page.getByRole('heading', { name: /Test Run Report/ })).toBeVisible()
      }
      await test.info().attach('rollback-journey-execution', {
        contentType: 'application/json',
        body: JSON.stringify({
          projectId: targetProjectId,
          journeyId,
          testRunId: run.testRunId,
          runId: finished.runId,
          result: finished.result,
          attemptId: attempt.id,
          reportId: report.id,
          executionReceiptId: receipt.id,
          steps: reportSteps.map(step => step.name),
        }),
      })
      return
    }
    if (variant === 'failed' && historicalPilot) {
      const originalRun = await prisma.testRun.findUniqueOrThrow({ where: { id: run.testRunId } })
      expect(originalRun.reportPath).toContain(`/projects/${targetProjectId}/runtime/`)
      await test
        .info()
        .attach('sealed-checkout-report', { path: originalRun.reportPath!, contentType: 'application/json' })
      // The later approval deliberately retains the scenario title and changes its expected outcome.
      const revised = fixture<{ decisionId: string; revisedAssertion: string }>(
        'e2e/helpers/quality-journey-chat-execution-fixture.ts',
        'revise',
        journeyId,
        targetProjectId,
        'm10-checkout-v1',
        'm10-step-3',
      )
      expect(await prisma.$queryRaw`PRAGMA foreign_key_check`).toEqual([])
      await test.step('Read the failed run from chat, then review its original approved check without authorizing a rerun', () =>
        verifyHistoricalRunFromProjectChat(
          context,
          targetProjectId,
          { id: originalRun.id, name: originalRun.name },
          report.id,
        ))
      await verifyHistoricalCheckout({
        page,
        context,
        chatUrl,
        journeyId,
        projectId: targetProjectId,
        reportId: report.id,
        testRunId: run.testRunId,
        cycleId: cycle.id,
        receiptId: receipt.id,
        stepId: reportSteps.find(step => step.status === 'FAILED')!.id,
        revisedAssertion: revised.revisedAssertion,
        repair: () => {
          repaired = true
        },
        visits: () => checkoutVisits,
      })
      return
    }
    if (process.env.CF13_VERIFY_RERUN === 'true') {
      const firstReceiptHash = receipt.receiptHash
      const firstRunId = run.testRunId
      const firstScenarioRevisionId = (
        JSON.parse(cycle.preparedCapsulesJson) as Array<{ scenarioRevisionId: string }>
      )[0]!.scenarioRevisionId
      const activity = page.getByRole('article', { name: 'Activity' })
      const scenario = activity.getByRole('checkbox')
      await expect(scenario).toHaveCount(1)
      await scenario.uncheck()
      await expect(activity.getByRole('button', { name: 'Propose selected rerun' })).toHaveCount(0)
      await scenario.check()
      await activity
        .getByRole('textbox', { name: 'Reason for rerun' })
        .fill('Verify the sealed checkout evidence again.')
      await activity.getByRole('button', { name: 'Propose selected rerun' }).click()

      const reruns = page.getByRole('region', { name: 'Selective reruns' })
      await expect(reruns).toContainText('Selective rerun · PROPOSED')
      const proposal = await prisma.qualityJourneyExecutionRerunProposal.findFirstOrThrow({
        where: { journeyId, sourceExecutionCycleId: cycle.id },
      })
      expect(JSON.parse(proposal.sourceEvidenceJson)).toEqual([receipt.id])
      expect(JSON.parse(proposal.selectedScenariosJson)).toEqual([firstScenarioRevisionId])
      await reruns.getByText('Rerun details').click()
      await expect(reruns).toContainText(proposal.proposalHash)
      await reruns.getByRole('button', { name: 'Approve this rerun scope' }).click()
      await expect(reruns).toContainText('Selective rerun · APPROVED')
      await reruns.getByRole('button', { name: 'Start approved rerun' }).click()
      await expect(reruns).toContainText('Allow these tests to run?')
      expect(await prisma.qualityJourneyExecutionCycle.count({ where: { journeyId } })).toBe(1)
      const rerunConsent = await prisma.qualityJourneyExecutionConsent.findFirstOrThrow({
        where: { journeyId, status: 'REQUESTED', executionCycleId: null },
      })
      expect(JSON.parse(rerunConsent.scopeJson)).toMatchObject({
        preparedRuntimeCapsuleIds: prepared.preparedRuntimeCapsuleIds,
      })
      await reruns.getByRole('button', { name: 'Allow these tests', exact: true }).click()
      await expect(reruns).toContainText('Permission granted')
      await reruns.getByRole('button', { name: 'Start approved rerun' }).click()
      await expect.poll(() => prisma.qualityJourneyExecutionCycle.count({ where: { journeyId } })).toBe(2)
      const successor = await prisma.qualityJourneyExecutionCycle.findFirstOrThrow({
        where: { journeyId, predecessorExecutionCycleId: cycle.id },
        include: { testRuns: true },
      })
      expect(successor.testRuns).toHaveLength(1)
      expect(successor.testRuns[0]!.testRunId).not.toBe(firstRunId)
      await expect
        .poll(() => prisma.testRun.findUnique({ where: { id: successor.testRuns[0]!.testRunId } }))
        .toMatchObject({ status: 'COMPLETED', result: 'PASSED' })
      await page.reload()
      await expect(page.getByRole('article', { name: 'Activity' })).toContainText('Completed')
      await expect(page.getByRole('article', { name: 'Result and evidence' })).toContainText('Passed')
      expect(
        await prisma.qualityJourneyExecutionRerunProposal.findUniqueOrThrow({ where: { id: proposal.id } }),
      ).toMatchObject({
        status: 'STARTED',
        successorExecutionCycleId: successor.id,
      })
      expect(
        await prisma.qualityJourneyExecutionEvidenceReceipt.findUniqueOrThrow({ where: { id: receipt.id } }),
      ).toMatchObject({
        testRunId: firstRunId,
        receiptHash: firstReceiptHash,
      })
      expect(
        await prisma.qualityJourneyExecutionEvidenceReceipt.count({ where: { executionCycleId: successor.id } }),
      ).toBe(1)
      expect(await prisma.qualityJourneyExecutionCycle.count({ where: { journeyId } })).toBe(2)
    }
    if (projectFramework && receiptPilot === 'native') {
      await page.goto(`/collaboration/export-ci?project=${targetProjectId}`)
      const download = page
        .getByRole('region', { name: 'Download tests' })
        .getByRole('link', { name: 'Download tests' })
      const href = await download.getAttribute('href')
      expect(href).toContain('review=')
      const zip = await page.request.get(href!)
      expect(zip.status()).toBe(200)
      expect(zip.headers()['content-type']).toContain('application/zip')
      await page.goto(chatUrl)
    }
    if (process.env.CF14_VERIFY_EXPORT === 'true') {
      const otherProjectId = randomUUID()
      const otherWorkspace = await mkdtemp(path.join(os.tmpdir(), 'appraise-chat-pilot-other-'))
      const exactRun = await prisma.testRun.findUniqueOrThrow({ where: { id: run.testRunId } })
      try {
        await createTargetProjectFixture(prisma, {
          id: otherProjectId,
          kind: 'LOCAL_WORKSPACE',
          canonicalIdentity: `e2e-pilot-other:${otherProjectId}`,
          canonicalPath: otherWorkspace,
          displayName: 'Other disposable project',
          fingerprint: hash(otherProjectId),
        })
        const otherTab = await context.newPage()
        try {
          await otherTab.goto(`/projects?project=${targetProjectId}`)
          await otherTab.getByRole('button', { name: 'Select Other disposable project' }).click()
          await expect
            .poll(async () => {
              const selected = (await context.cookies()).find(cookie => cookie.name === 'appraise-active-project')
              return selected?.value
            })
            .toBe(otherProjectId)
        } finally {
          await otherTab.close()
        }
        await page.goto(`/reports/${report.id}?project=${targetProjectId}`)
        const exportLink = page.getByRole('link', { name: 'Download recorded run artifacts' })
        await expect(exportLink).toHaveAttribute(
          'href',
          `/api/test-runs/${encodeURIComponent(exactRun.runId)}/download?targetProjectId=${targetProjectId}`,
        )
        const downloadPromise = page.waitForEvent('download')
        await exportLink.click()
        const download = await downloadPromise
        expect((await stat(await download.path())).size).toBeGreaterThan(0)
        const foreign = await page.request.get(
          `/api/test-runs/${encodeURIComponent(exactRun.runId)}/download?targetProjectId=${otherProjectId}`,
        )
        expect(foreign.status()).toBe(404)
        await page.goto(chatUrl)
      } finally {
        await rm(otherWorkspace, { recursive: true, force: true })
      }
    }
    const provider = page.getByRole('region', { name: 'Lookup provider' })
    await provider.getByRole('button', { name: 'Use ChatGPT for lookups' }).click()
    await expect(provider.getByText('Lookup provider · ChatGPT')).toBeVisible()
    await page.reload()
    await expect(resultCard).toContainText(variant === 'failed' ? 'Failed' : 'Passed')
    if (process.env.CF12_CLOSE_PILOT === 'true') {
      const published = fixture<{ reportRevisionId: string }>(
        'e2e/helpers/chat-first-checkout-pilot-fixture.ts',
        'triage',
        journeyId,
        targetProjectId,
        cycle.id,
      )
      expect(published.reportRevisionId).toBeTruthy()
      await page.reload()
      const closure = page.getByRole('region', { name: 'Terminal journey review' })
      const note = closure.getByRole('textbox', { name: 'Risk acceptance rationale' })
      if (variant === 'failed') {
        const close = closure.getByRole('button', { name: 'Accept risks and close journey' })
        await expect(close).toBeDisabled()
        await note.fill('The failed check is intentionally recorded by this disposable pilot.')
        await closure.getByRole('checkbox').check()
        await close.click()
      } else {
        await closure.getByRole('button', { name: 'Approve report and close journey' }).click()
      }
      await expect(page.getByRole('heading', { name: 'Journey Report', exact: true })).toBeVisible()
      await page.reload()
      await expect(page.getByRole('heading', { name: 'Journey Report', exact: true })).toBeVisible()
      await page.getByRole('link', { name: 'View Journey timeline' }).click()
      await expect(resultCard).toContainText(variant === 'failed' ? 'Failed' : 'Passed')
      if (variant === 'failed') {
        const accepted = await prisma.qualityJourneyClosure.findUniqueOrThrow({ where: { journeyId } })
        await resultCard.getByRole('link', { name: 'Release sign-off preview' }).click()
        await expect(page.getByRole('heading', { name: 'Release sign-off preview' })).toBeVisible()
        await expect(page.getByText(/Failed ·/)).toBeVisible()
        const risk = page.getByRole('heading', { name: 'Accepted risk' }).locator('..')
        await expect(risk).toContainText('The failed check is intentionally recorded by this disposable pilot.')
        await expect(risk).toContainText(accepted.id)
        await expect(risk).toContainText(accepted.reportRevisionId)
        await expect(page.getByText('No deployment approval recorded.')).toBeVisible()
        await page.reload()
        await expect(risk).toContainText(accepted.id)
        expect(await prisma.qualityJourneyClosure.findUniqueOrThrow({ where: { journeyId } })).toEqual(accepted)
      }
    } else {
      expect(
        fixture<{ operationalStatus: string }>(
          'e2e/helpers/chat-first-checkout-pilot-fixture.ts',
          'pause',
          journeyId,
          targetProjectId,
        ),
      ).toEqual({ operationalStatus: 'PAUSED' })
      await page.reload()
      await expect(resultCard).toContainText(variant === 'failed' ? 'Failed' : 'Passed')
      await expect(page.getByRole('article', { name: 'Activity' })).toContainText('The Journey is paused.')
    }
    expect(await prisma.qualityJourneyExecutionCycle.count({ where: { journeyId } })).toBe(
      process.env.CF13_VERIFY_RERUN === 'true' ? 2 : 1,
    )
    expect(await prisma.qualityJourneyExecutionConsent.count({ where: { journeyId } })).toBe(
      process.env.CF13_VERIFY_RERUN === 'true' ? 2 : 1,
    )
  } finally {
    await packaged?.dispose()
    abortHeldResponses()
    if (target.listening) await new Promise<void>(resolve => target.close(() => resolve()))
    await rm(workspace, { recursive: true, force: true })
  }
})
