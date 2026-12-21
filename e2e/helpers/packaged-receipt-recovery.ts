import { createHash } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import prisma from '../../src/config/db-config'
import { type packagedReceiptServer, type ReceiptBoundary } from './packaged-receipt-server'

type Server = Awaited<ReturnType<typeof packagedReceiptServer>>
type Scope = { journeyId: string; targetProjectId: string }
const journeyPath = (scope: Scope) => '/quality-journeys/' + scope.journeyId + '?project=' + scope.targetProjectId

async function assertStageFinding(page: Page, server: Server, scope: Scope, finding: string) {
  await expect
    .poll(
      async () => {
        await page.goto(server.origin + journeyPath(scope))
        return page
          .getByRole('region', { name: 'Pinned Journey stage' })
          .textContent({ timeout: 1500 })
          .catch(() => null)
      },
      { timeout: 30_000, intervals: [500, 1_000, 2_000] },
    )
    .toContain(finding)
}

export async function verifyPendingReceiptStage(page: Page, server: Server, scope: Scope, chatPath: string) {
  await assertStageFinding(page, server, scope, 'Test preparation is pending.')
  await expect(page.getByRole('status').filter({ hasText: 'Execution requires verified preparation' })).toBeVisible()
  await page.goto(server.origin + chatPath)
  await expect(page.getByRole('button', { name: 'Review run permission' })).toHaveCount(0)
  expect(await effects(scope)).toEqual([0, 0, 0])
  expect(await executionUses(scope)).toEqual([])
}

function executionUses(scope: Scope) {
  return prisma.qualityJourneySharedResourceUse.findMany({
    where: { ...scope, sourceKind: 'EXECUTION_CYCLE' },
    select: { id: true, sourceKind: true, sourceOwnerId: true },
  })
}

function effects(scope: Scope) {
  return Promise.all([
    prisma.qualityJourneyExecutionConsent.count({ where: scope }),
    prisma.qualityJourneyExecutionCycle.count({ where: scope }),
    prisma.testRun.count({ where: { targetProjectId: scope.targetProjectId } }),
  ])
}

async function publishRequiredStage(page: Page, server: Server, scope: Scope, kind: 'preparation' | 'results') {
  const preparation = kind === 'preparation'
  const title = preparation ? 'Receipt readiness' : 'Verified receipt result'
  await page.goto(server.origin + journeyPath(scope))
  await page.getByRole('link', { name: 'Journey stages', exact: true }).click()
  await page
    .getByRole('combobox', { name: 'Insertion point' })
    .selectOption({ label: preparation ? 'Before execution' : 'After results' })
  await page.getByRole('textbox', { name: 'Stage key' }).fill(preparation ? 'receipt-readiness' : 'receipt-result')
  await page.getByRole('textbox', { name: 'Stage name' }).fill(title)
  await page.getByRole('combobox', { name: 'Stage requirement' }).selectOption({
    label: preparation ? 'Require approved preparation before execution' : 'Require passing results before closure',
  })
  await page.getByRole('button', { name: 'Preview stage' }).click()
  await page.getByRole('button', { name: 'Publish version' }).click()
  const version = page
    .getByRole('article')
    .filter({ has: page.getByRole('heading', { name: title + ' v1', exact: true }) })
  await version.getByRole('button', { name: 'Use this version' }).click()
  await expect(version).toContainText('Used by this Journey')
  return prisma.journeyStagePin.findFirstOrThrow({
    where: { ...scope, insertionPoint: preparation ? 'BEFORE_EXECUTION' : 'AFTER_RESULTS' },
  })
}

export async function pinRequiredReceiptStage(page: Page, server: Server, scope: Scope, chatPath: string) {
  const pin = await publishRequiredStage(page, server, scope, 'preparation')
  await page.goto(server.origin + chatPath)
  await expect(page.getByRole('button', { name: 'Review run permission' })).toHaveCount(0)
  expect(await effects(scope)).toEqual([0, 0, 0])
  return pin
}

export async function qualifyPackagedReceiptRecovery(input: {
  server: Server
  page: Page
  boundary: ReceiptBoundary
  chatPath: string
  scope: Scope
  preparedId: string
  traffic: () => { visits: number; nonGet: number }
  holdCheckout: () => void
  closure?: {
    result: 'PASSED' | 'FAILED'
    verifyUnavailable: boolean
    publish: (cycleId: string) => { reportRevisionId: string }
  }
  pin: Awaited<ReturnType<typeof pinRequiredReceiptStage>>
}) {
  const { server, page, boundary, chatPath, scope, pin } = input
  const { targetProjectId } = scope
  const url = (relative: string) => server.origin + relative
  const sealedResult = input.closure?.result ?? 'PASSED'
  const sealed = boundary === 'before-seal'
  const dispatched = boundary === 'after-claim'
  const unclaimed = boundary === 'before-claim'
  await server.stop()
  const beforePid = await server.start(dispatched ? undefined : boundary)
  await assertStageFinding(page, server, scope, 'Approved test preparation is available.')
  await page.goto(url(chatPath))
  const baseline = input.traffic()
  const uses = () => executionUses(scope)
  expect(await effects(scope)).toEqual([0, 0, 0])
  expect(await uses()).toEqual([])
  await page.getByRole('button', { name: 'Review run permission' }).click()
  const review = page.getByRole('article', { name: 'Run permission' })
  await expect(review).toContainText(input.preparedId)
  await expect(review.getByText('Typed v1', { exact: true })).toBeVisible()
  const consent = await prisma.qualityJourneyExecutionConsent.findFirstOrThrow({
    where: { ...scope, status: 'REQUESTED' },
  })
  expect(await effects(scope)).toEqual([1, 0, 0])
  expect(await uses()).toEqual([])
  expect(input.traffic()).toEqual(baseline)
  if (dispatched) input.holdCheckout()
  const confirmation = review.getByRole('button', { name: 'Allow and run these tests' }).click()
  void confirmation.catch(() => {})
  const location = dispatched ? null : await server.waitForBoundary()
  if (dispatched) await expect.poll(() => input.traffic().visits).toBe(baseline.visits + 1)
  const cycle = await prisma.qualityJourneyExecutionCycle.findFirstOrThrow({
    where: scope,
    include: { testRuns: true },
  })
  expect(cycle.testRuns).toHaveLength(1)
  const binding = cycle.testRuns[0]!
  const run = () =>
    prisma.testRun.findUniqueOrThrow({
      where: { id: binding.testRunId },
      include: { runtimeCapsuleExecutionAttempt: true },
    })
  const reports = () => prisma.report.findMany({ where: { targetProjectId, testRunId: binding.testRunId } })
  const receipts = () =>
    prisma.qualityJourneyExecutionEvidenceReceipt.findMany({ where: { executionCycleId: cycle.id } })
  const grant = () => prisma.qualityJourneyExecutionConsent.findUniqueOrThrow({ where: { id: consent.id } })
  if (dispatched) {
    await expect.poll(async () => (await run()).runtimeCapsuleExecutionAttempt?.state).toBe('RUNNING')
  }
  const frozen = await run()
  expect(await grant()).toMatchObject({ status: 'CONSUMED', scopeHash: consent.scopeHash, executionCycleId: cycle.id })
  expect(await receipts()).toEqual([])
  const originalReports = await reports()
  const expectedTraffic = { ...baseline, visits: baseline.visits + (unclaimed ? 0 : 1) }
  expect(input.traffic()).toEqual(expectedTraffic)
  if (sealed) {
    expect(frozen).toMatchObject({ status: 'COMPLETED', result: sealedResult })
    expect(frozen.runtimeCapsuleExecutionAttempt?.startedAt).toBeTruthy()
    expect(frozen.runtimeCapsuleExecutionAttempt?.outputCompletedAt).toBeTruthy()
    expect(originalReports).toHaveLength(1)
  } else if (dispatched) {
    expect(['LAUNCHING', 'RUNNING']).toContain(binding.status)
    expect(frozen).toMatchObject({ status: 'RUNNING', result: 'PENDING' })
    expect(frozen.runtimeCapsuleExecutionAttempt?.startedAt).toBeTruthy()
    expect(frozen.runtimeCapsuleExecutionAttempt?.outputCompletedAt).toBeNull()
    expect(frozen.reportPath).toBeTruthy()
    await expect(readFile(frozen.reportPath!)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(originalReports).toEqual([])
  } else {
    expect(binding.status).toBe('RESERVED')
    expect(frozen.result).toBe('PENDING')
    expect(frozen.runtimeCapsuleExecutionAttempt).toBeNull()
    expect(originalReports).toEqual([])
  }
  const reportHash = async () =>
    sealed && frozen.reportPath
      ? 'sha256:' +
        createHash('sha256')
          .update(await readFile(frozen.reportPath))
          .digest('hex')
      : null
  const originalHash = await reportHash()
  const originalUses = await uses()
  expect(originalUses.every(use => use.sourceOwnerId === cycle.id)).toBe(true)
  await server.stop()
  await confirmation
  expect(await fetch(url(chatPath)).catch(() => null)).toBeNull()
  const afterPid = await server.start()
  expect(afterPid).not.toBe(beforePid)
  await page.goto(url(chatPath))
  await expect(page.getByRole('button', { name: 'Allow and run these tests' })).toHaveCount(0)
  await page.goto(url(journeyPath(scope) + '#execution'))
  const checkForResults = (tab: Page) => tab.getByRole('button', { name: 'Check for results', exact: true })
  const check = checkForResults(page)
  const isResultCheck = (request: { method(): string; url(): string; postData(): string | null }) =>
    request.method() === 'POST' &&
    request.url().startsWith(url(journeyPath(scope))) &&
    request.postData()?.includes('"reconcile"') === true
  let resultChecks = 1
  if (sealed && process.env.APPRAISE_RECEIPT_RACE_RESULTS === '1') {
    const peer = await page.context().newPage()
    const path = new URL(journeyPath(scope), server.origin).pathname
    const matches = (requestUrl: URL) => requestUrl.origin === server.origin && requestUrl.pathname === path
    let submitted = 0
    const returned: { status: number; success: boolean }[] = []
    let release!: () => void
    const bothSubmitted = new Promise<void>(resolve => {
      release = resolve
    })
    try {
      await peer.goto(url(journeyPath(scope) + '#execution'))
      await expect(checkForResults(peer)).toBeEnabled()
      await page.context().route(matches, async route => {
        if (!isResultCheck(route.request())) {
          await route.continue()
          return
        }
        submitted++
        if (submitted === 2) release()
        await bothSubmitted
        const response = await route.fetch()
        returned.push({ status: response.status(), success: (await response.text()).includes('"success":true') })
        await route.fulfill({ response })
      })
      const responses = [page, peer].map(tab => tab.waitForResponse(response => isResultCheck(response.request())))
      await Promise.all([page, peer].map(tab => checkForResults(tab).click()))
      await Promise.all(responses)
      expect(returned).toEqual([
        { status: 200, success: true },
        { status: 200, success: true },
      ])
      expect(submitted).toBe(2)
      resultChecks = submitted
    } finally {
      release()
      await page.context().unroute(matches)
      await peer.close()
    }
  } else {
    const reconciled = page.waitForResponse(response => isResultCheck(response.request()))
    await check.click()
    expect((await reconciled).ok()).toBe(true)
  }
  if (sealed) {
    await expect.poll(async () => (await receipts()).length).toBe(1)
    const receipt = (await receipts())[0]!
    expect(receipt.testRunId).toBe(binding.testRunId)
    expect(JSON.parse(receipt.evidenceJson).attemptId).toBe(frozen.runtimeCapsuleExecutionAttempt!.id)
    expect(JSON.parse(receipt.evidenceJson).artifacts).toContainEqual(
      expect.objectContaining({ kind: 'report', contentHash: originalHash }),
    )
  } else {
    await expect(check).toBeEnabled()
    expect(await receipts()).toEqual([])
  }
  const cancellations = () =>
    prisma.qualityJourneyExecutionCancellationReceipt.findMany({
      where: { journeyId: scope.journeyId, executionCycleId: cycle.id },
    })
  expect(await cancellations()).toEqual([])
  const activity = page.getByRole('article', { name: 'Activity' })
  if (dispatched) {
    await expect(activity.getByRole('alert')).toContainText('cannot confirm whether the original run is still active')
    expect(await run()).toMatchObject({ status: 'RUNNING', result: 'PENDING' })
  }
  if (unclaimed) {
    expect(await run()).toMatchObject({ status: 'QUEUED', result: 'PENDING' })
    expect(await receipts()).toEqual([])
    expect(input.traffic()).toEqual(expectedTraffic)
    const cancel = activity.getByRole('button', { name: 'Cancel run', exact: true })
    const submission = page.waitForRequest(
      request => request.method() === 'POST' && request.url().startsWith(url(journeyPath(scope))),
    )
    await cancel.click()
    const original = await submission
    await expect.poll(async () => (await run()).status).toBe('CANCELLED')
    const first = await cancellations()
    expect(first).toHaveLength(1)
    const headers = original.headers()
    const actionHeaders = Object.fromEntries(
      Object.entries(headers).filter(([key]) =>
        ['accept', 'content-type', 'next-action', 'next-router-state-tree', 'next-url', 'origin'].includes(key),
      ),
    )
    const body = original.postDataBuffer()
    expect(body).toBeTruthy()
    const retry = await page.request.post(original.url(), { headers: actionHeaders, data: body! })
    expect(retry.ok()).toBe(true)
    expect(await cancellations()).toEqual(first)
  }
  await page.goto(url('/conversations/new?project=' + targetProjectId))
  const composer = page.getByRole('textbox', { name: 'Message' })
  await composer.fill('What happened to run ' + binding.testRunId + '?')
  await composer.press('Enter')
  const answer = page.getByRole('list', { name: 'Messages' }).locator('li[data-role="APPRAISE"]').last()
  await expect(answer).toContainText(
    sealed
      ? 'Recorded result: ' + sealedResult.toLowerCase() + '.'
      : unclaimed
        ? 'Run status: cancelled.'
        : /evidence.*pending/i,
  )
  if (dispatched) {
    await expect(answer).toContainText(frozen.runtimeCapsuleExecutionAttempt!.id)
    if (process.env.APPRAISE_RECEIPT_EXPECT_UNKNOWN === '1') {
      await expect(answer).toContainText('Appraise cannot confirm whether the original run is still active.')
    }
  }
  if (sealed) {
    await expect(answer.getByRole('link', { name: 'Report Open report', exact: true })).toHaveAttribute(
      'href',
      '/reports/' + originalReports[0]!.id + '?project=' + targetProjectId,
    )
  }
  const runPath = '/test-runs/' + binding.testRunId + '?project=' + targetProjectId
  const runLink = answer.getByRole('link', { name: /^Test run Open run/i })
  await expect(runLink).toHaveAttribute('href', runPath)
  await runLink.click()
  await expect(page).toHaveURL(url(runPath))
  await expect(page.getByRole('heading', { name: 'Test Run Details' })).toBeVisible()
  if (dispatched) {
    const outcome = page.getByRole('region', { name: 'Run result pending' })
    await expect(
      outcome.getByText(frozen.runtimeCapsuleExecutionAttempt!.id + ' · running', { exact: true }),
    ).toBeVisible()
    if (process.env.APPRAISE_RECEIPT_EXPECT_UNKNOWN === '1') {
      await expect(
        page
          .getByRole('status')
          .filter({ hasText: 'Appraise cannot confirm whether the original run is still active.' }),
      ).toBeVisible()
    }
  }
  await page.goto(url('/test-runs?project=' + targetProjectId))
  if (dispatched && process.env.APPRAISE_RECEIPT_EXPECT_UNKNOWN === '1') {
    const row = page.getByRole('row').filter({ has: page.getByText(frozen.name, { exact: true }) })
    await expect(row).toContainText('Live status unconfirmed')
  }
  await page.getByRole('button', { name: 'Actions for ' + frozen.name, exact: true }).press('Enter')
  await page.getByRole('menuitem', { name: 'View', exact: true }).press('Enter')
  await expect(page).toHaveURL(url(runPath))
  await page.goto(url('/reports?project=' + targetProjectId))
  const reportRow = page.getByRole('row').filter({ has: page.getByText(frozen.name, { exact: true }) })
  const reportId = originalReports[0]?.id
  if (reportId) {
    const reportPath = '/reports/' + reportId + '?project=' + targetProjectId
    const view = reportRow.getByRole('link', { name: 'View' })
    await expect(view).toHaveAttribute('href', reportPath)
    await view.click()
    await expect(page).toHaveURL(url(reportPath))
    await expect(page.getByRole('heading', { name: /Test Run Report/ })).toBeVisible()
  } else {
    await expect(reportRow.getByRole('link', { name: 'View' })).toHaveCount(0)
  }
  expect(await effects(scope)).toEqual([1, 1, 1])
  expect(await grant()).toMatchObject({ id: consent.id, scopeHash: consent.scopeHash, executionCycleId: cycle.id })
  const current = await run()
  expect(current.result).toBe(sealed ? sealedResult : unclaimed ? 'CANCELLED' : 'PENDING')
  expect(current.status).toBe(sealed ? 'COMPLETED' : unclaimed ? 'CANCELLED' : 'RUNNING')
  if (dispatched) {
    expect(await receipts()).toEqual([])
    await expect(readFile(frozen.reportPath!)).rejects.toMatchObject({ code: 'ENOENT' })
  }
  if (unclaimed) {
    expect((await receipts()).map(receipt => JSON.parse(receipt.evidenceJson))).toMatchObject([
      { attemptId: null, result: 'CANCELLED', status: 'CANCELLED', artifacts: [] },
    ])
  }
  expect(current.runtimeCapsuleExecutionAttempt?.id ?? null).toBe(frozen.runtimeCapsuleExecutionAttempt?.id ?? null)
  expect(input.traffic()).toEqual(expectedTraffic)
  expect(await reports()).toEqual(originalReports)
  expect(await reportHash()).toBe(originalHash)
  expect(await prisma.journeyStagePin.findUniqueOrThrow({ where: { id: pin.id } })).toEqual(pin)
  const closure = input.closure
    ? await verifyRequiredReceiptClosure(
        page,
        server,
        scope,
        () => input.closure!.publish(cycle.id),
        sealedResult,
        input.closure.verifyUnavailable ? frozen.reportPath! : undefined,
      )
    : undefined
  expect(await reportHash()).toBe(originalHash)
  expect(await reports()).toEqual(originalReports)
  await test.info().attach('packaged-receipt-' + boundary, {
    contentType: 'application/json',
    body: JSON.stringify({
      build: server.build,
      beforePid,
      afterPid,
      location,
      boundary,
      ...scope,
      pin: pin.stageVersionId,
      consent: consent.id,
      scopeHash: consent.scopeHash,
      cycle: cycle.id,
      binding: binding.id,
      statusAtKill: binding.status,
      run: binding.testRunId,
      attempt: frozen.runtimeCapsuleExecutionAttempt?.id ?? null,
      result: current.result,
      statusAfterRecovery: current.status,
      closure,
      cancellationReceipts: (await cancellations()).map(receipt => receipt.id),
      usesAtKill: originalUses,
      receipt: (await receipts())[0]?.id ?? null,
      reportId: reportId ?? null,
      reportHash: originalHash,
      resultChecks,
      checkoutRequests: input.traffic().visits - baseline.visits,
      nonGetRequests: input.traffic().nonGet,
    }),
  })
}

async function verifyRequiredReceiptClosure(
  page: Page,
  server: Server,
  scope: Scope,
  publish: () => { reportRevisionId: string },
  result: 'PASSED' | 'FAILED',
  unavailablePath?: string,
) {
  const pin = await publishRequiredStage(page, server, scope, 'results')
  const report = publish()
  await page.goto(server.origin + journeyPath(scope))
  const stage = page.getByRole('region', { name: 'Pinned Journey stage' })
  await expect(stage).toContainText('The recorded test ' + result.toLowerCase() + '.')
  const review = page.getByRole('region', { name: 'Terminal journey review' })
  const closure = () => prisma.qualityJourneyClosure.findUnique({ where: { journeyId: scope.journeyId } })
  expect(await closure()).toBeNull()
  if (unavailablePath) {
    const reviewUrl = server.origin + journeyPath(scope)
    const original = await readFile(unavailablePath)
    const stash = unavailablePath + '.qualification-original'
    for (const fault of ['missing', 'stale'] as const) {
      const observer = await page.context().newPage()
      await page.goto(reviewUrl)
      const approve = review.getByRole('button', { name: 'Approve report and close journey' })
      await expect(approve).toBeEnabled()
      await rename(unavailablePath, stash)
      try {
        if (fault === 'stale') {
          const changed = Buffer.from(original.toString('utf8').replace('LOCAL-123', 'LOCAL-124'))
          expect(changed).toHaveLength(original.length)
          expect(changed).not.toEqual(original)
          await writeFile(unavailablePath, changed, { flag: 'wx' })
        }
        const submitted = page.waitForResponse(
          response =>
            response.request().method() === 'POST' && new URL(response.url()).pathname === new URL(reviewUrl).pathname,
        )
        await approve.click()
        await submitted
        expect(await closure()).toBeNull()
        await expect(review).toContainText('valid passing evidence')
        await observer.goto(reviewUrl)
        await expect(observer.getByRole('region', { name: 'Pinned Journey stage' })).toContainText(
          'Run evidence is unavailable.',
        )
        await expect(observer.getByRole('button', { name: 'Approve report and close journey' })).toBeDisabled()
        expect(await readFile(stash)).toEqual(original)
      } finally {
        if (fault === 'stale') await rm(unavailablePath, { force: true })
        await rename(stash, unavailablePath)
        await observer.close()
      }
    }
    await page.goto(reviewUrl)
    const restoredApproval = review.getByRole('button', { name: 'Approve report and close journey' })
    await expect(restoredApproval).toBeEnabled()
    expect(await closure()).toBeNull()
    await restoredApproval.click()
    await expect(page.getByRole('heading', { name: 'Journey Report', exact: true })).toBeVisible()
    await expect(page.getByText('Journey closed', { exact: true })).toBeVisible()
    const closed = await closure()
    expect(closed).toMatchObject({ reportRevisionId: report.reportRevisionId })
    return { pin: pin.stageVersionId, review: report.reportRevisionId, id: closed!.id, faults: ['missing', 'stale'] }
  }
  if (result === 'PASSED') {
    await review.getByRole('button', { name: 'Approve report and close journey' }).click()
    await expect(page.getByRole('heading', { name: 'Journey Report', exact: true })).toBeVisible()
    await expect(page.getByText('Journey closed', { exact: true })).toBeVisible()
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Journey Report', exact: true })).toBeVisible()
    await expect(page.getByText('Journey closed', { exact: true })).toBeVisible()
    expect(await closure()).toMatchObject({ reportRevisionId: report.reportRevisionId })
  } else {
    await expect(review).toContainText('requires valid passing evidence for every run before closure')
    await review.getByRole('textbox', { name: 'Risk acceptance rationale' }).fill('Retain this failed fixture result.')
    await review.getByRole('checkbox').check()
    await expect(review.getByRole('button', { name: 'Accept risks and close journey' })).toBeDisabled()
    expect(await closure()).toBeNull()
  }
  expect(await prisma.journeyStagePin.findUniqueOrThrow({ where: { id: pin.id } })).toEqual(pin)
  return { pin: pin.stageVersionId, review: report.reportRevisionId, id: (await closure())?.id ?? null }
}
