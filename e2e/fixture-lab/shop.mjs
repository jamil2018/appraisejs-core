import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { shopSite } from '../helpers/pen-shop.ts'

// Same positive UI decisions as journey-design.browser.ts, confined to this fresh, read-only shop.
export async function managed(fixture) {
  const { url, target, http, read, record, mark } = fixture
  const shop = await shopSite()
  let browser
  try {
    const { environment } = await http('environment_ensure', {
      target,
      allowCreate: true,
      proposal: { name: 'Pen shop', baseUrl: shop.origin },
    })
    assert.equal(environment.baseUrl, shop.origin)
    browser = await chromium.launch()
    const page = await browser.newPage({ baseURL: url })
    page.setDefaultTimeout(90000)
    const button = name => page.getByRole('button', { name, exact: true })
    mark('start managed Journey')
    await page.goto('/conversations/new?project=' + target)
    const composer = page.getByRole('textbox', { name: 'Message the assistant' })
    await composer.fill('Test the pen shop')
    await composer.press('Enter')
    const brief = 'Check shopping at ' + shop.origin + '/products, /cart/empty and /cart/full.'
    await page.getByRole('textbox', { name: 'What do you want to validate?' }).fill(brief)
    await button('Start journey').click()
    await page.waitForURL(/\/quality-journeys\/qjy_[^/?]+\?project=/)
    const scope = { target, journeyId: new URL(page.url()).pathname.split('/').at(-1) }
    mark('validate scripted criteria')
    await expect(button('Approve criteria')).toBeEnabled({ timeout: 90000 })
    await expect(page.getByRole('region', { name: 'Pages to check' }).getByRole('listitem')).toHaveText(
      ['/products', '/cart/empty', '/cart/full'].map(path => shop.origin + path),
    )
    const { journey } = await read('quality_journey_get', scope)
    assert.equal(journey.hostingMode, 'APP_SERVER_LOCAL_V1')
    assert.equal(journey.targetProjectId, target)
    assert(journey.currentCoordinatorSessionId)
    const {
      revisions: [analysis],
    } = await read('quality_journey_analysis_get', scope)
    assert.equal(analysis.publication.artifactHash, analysis.contentHash)
    assert.equal(analysis.decision, null)
    record('managed review', {
      ...scope,
      ownershipVersion: journey.ownershipVersion,
      stage: journey.stage,
      reviewHash: analysis.publication.reviewHash,
    })
    mark('review four shop scenarios')
    await button('Approve criteria').click()
    await button('Approve pending scenarios').waitFor()
    const discovery = await read('quality_journey_discovery_get', scope)
    const { portfolio } = await read('quality_journey_scenarios_get', scope)
    assert.equal(portfolio.discoveryRevisionId, discovery.activeDiscoveryRevisionId)
    assert.equal(portfolio.scenarios.length, 4)
    const scenarios = portfolio.scenarios.map(s => s.scenarioRevisionId).sort()
    assert.equal(new Set(scenarios).size, 4)
    assert.equal(portfolio.decisions.length, 0)
    record('scenario review', {
      discoveryId: discovery.activeDiscoveryRevisionId,
      portfolio: portfolio.artifactRevisionId,
      scenarios,
    })
    mark('prepare reviewed shop tests')
    await button('Approve pending scenarios').click()
    await button('Review run permission').waitFor()
    const context = await read('quality_journey_automation_context_get', scope)
    assert.deepEqual(context.scenarioRevisionIds.sort(), scenarios)
    assert.equal(context.materializations.length, 4)
    const prepared = context.materializations.map(item => item.preparedCapsule.id)
    assert.equal(new Set(prepared).size, 4)
    const before = await read('quality_journey_execution_get', scope)
    assert.equal(before.cycles.length, 0)
    assert.equal(before.consents.length, 0)
    mark('review exact run scope')
    await button('Review run permission').click()
    const allow = button('Allow and run these tests')
    await expect(allow).toBeEnabled({ timeout: 30000 })
    const region = page.getByRole('region', { name: 'Reviewed run scope' })
    await region.getByText('Exact reviewed scope').click()
    const pending = await read('quality_journey_execution_get', scope)
    assert.equal(pending.cycles.length, 0)
    assert.equal(pending.consents.length, 1)
    const consent = pending.consents[0]
    assert.equal(consent.status, 'REQUESTED')
    await expect(region).toContainText(consent.scopeHash)
    for (const id of prepared) await expect(region).toContainText(id)
    record('reviewed run scope', { prepared, scopeHash: consent.scopeHash })
    mark('run four reviewed shop tests')
    const visits = shop.visits.length
    await allow.click()
    await button('Approve report and close journey').waitFor({ timeout: 150000 })
    const execution = await read('quality_journey_execution_get', scope)
    assert.equal(execution.cycles.length, 1)
    const cycle = execution.cycles[0]
    assert.equal(cycle.environmentId, environment.id)
    assert.equal(cycle.status, 'COMPLETED')
    assert.equal(execution.consents[0].scopeHash, consent.scopeHash)
    assert.equal(execution.consents[0].executionCycleId, cycle.id)
    assert(execution.consents[0].usedAt)
    assert.equal(cycle.testRuns.length, 1)
    const run = cycle.testRuns[0]
    assert.deepEqual(run.scenarioRevisionIds.sort(), scenarios)
    assert.equal(run.result, 'PASSED')
    assert.equal(cycle.evidence.length, 1)
    const summary = await read('test_run_read', { target, runId: run.runId, responseMode: 'full' })
    assert.equal(summary.evidenceHealth, 'valid')
    assert.equal(summary.counts.matchedScenarios, 4)
    assert.equal(summary.executionRunId, run.runId)
    assert.equal(summary.result, 'PASSED')
    const runVisits = shop.visits.slice(visits)
    for (const path of ['/products', '/cart', '/cart/empty', '/cart/full']) assert(runVisits.includes(path))
    assert.deepEqual(shop.denied, [])
    record('bound execution', {
      cycleId: cycle.id,
      runId: run.runId,
      evidence: cycle.evidence,
      counts: summary.counts,
      runVisits,
    })
    const { authorizations, attempts } = await read('quality_journey_factory_evidence_inspect', scope)
    const state = await read('quality_journey_get', scope)
    const roles = attempts.map(attempt => {
      const item = state.workItems.find(i => i.id === attempt.workItemId)
      const authorization = authorizations.find(a => a.authorizationId === attempt.authorizationId)
      assert.equal(item.role, authorization.role)
      assert.equal(attempt.status, 'COMPLETED')
      assert(attempt.assignmentId && attempt.assignmentHash)
      const inputs = JSON.parse(item.inputArtifactRefsJson).map(ref => ref.kind)
      assert(inputs.length)
      return {
        role: item.role,
        attemptId: attempt.attemptId,
        assignmentId: attempt.assignmentId,
        status: attempt.status,
        inputs,
      }
    })
    assert.deepEqual(roles.map(r => r.role).sort(), [
      'AUTOMATOR',
      'REQUIREMENT_ANALYZER',
      'RESOURCE_EXPLORER',
      'SCOUT',
      'TEST_SCENARIO_DESIGNER',
      'TRIAGER',
    ])
    record('work history', { roles })
    const { assignments, reports } = await read('quality_journey_triage_get', scope)
    assert.equal(assignments.length, 1)
    assert.equal(assignments[0].executionCycleId, cycle.id)
    const sealed = assignments[0].input.runs
    assert.deepEqual(sealed.map(r => r.scenarioRevisionId).sort(), scenarios)
    assert.deepEqual(sealed.map(r => r.preparedCapsuleId).sort(), [...prepared].sort())
    for (const item of sealed) {
      assert.equal(item.evidenceReceiptId, cycle.evidence[0].id)
      assert.equal(item.receiptHash, cycle.evidence[0].receiptHash)
      assert.equal(item.testRunId, run.testRunId)
      assert.equal(item.runId, run.runId)
      assert.equal(item.evidence.result, 'PASSED')
    }
    assert.equal(reports.length, 1)
    const { report, contentHash, review } = reports[0]
    assert.equal(review, null)
    assert.equal(report.inputHash, assignments[0].inputHash)
    assert.equal(report.coverage.length, 4)
    assert(report.coverage.every(row => row.outcome === 'PASSED' && row.testRunIds.includes(run.testRunId)))
    assert.equal(state.journey.stage, 'REPORT_REVIEW')
    record('report ready', {
      contentHash,
      stage: state.journey.stage,
      receiptHash: cycle.evidence[0].receiptHash,
      verifiedScenarios: sealed.length,
    })
  } finally {
    shop.close()
    await browser?.close()
  }
}

// A separate, empty project exercises the Dashboard's first test without any Journey or provider.
export async function independent({ url, target, db, stdio, http, read, record, mark }) {
  const shop = await shopSite()
  let browser
  try {
    const { environment } = await stdio('environment_ensure', {
      target,
      allowCreate: true,
      proposal: { name: 'Independent shop', baseUrl: shop.origin },
    })
    mark('dashboard first test')
    browser = await chromium.launch()
    const page = await browser.newPage({ baseURL: url })
    await page.goto('/dashboard?project=' + target)
    await page.getByRole('textbox', { name: 'Web address' }).fill(shop.origin + '/cart')
    await page.getByRole('button', { name: 'Create and run test' }).click()
    await page.getByRole('heading', { name: 'Run passed' }).waitFor({ timeout: 90000 })
    const source = await db.testRun.findFirstOrThrow({
      where: { targetProjectId: target },
      include: { testCases: true },
    })
    assert.equal(source.intent, 'INDEPENDENT')
    assert.equal(source.testCases.length, 1)
    const { testSuiteId, testCaseId } = source.testCases[0]
    const first = await read('test_run_read', { target, runId: source.runId, responseMode: 'full' })
    assert.equal(first.result, 'PASSED')
    assert.equal(first.evidenceHealth, 'valid')
    assert(shop.visits.includes('/cart'))
    record('dashboard first test', { runId: source.runId, testSuiteId, testCaseId })
    const before = shop.visits.length
    const { runId } = await http('test_run_start', {
      target,
      name: 'Repeat the cart heading check',
      environmentId: environment.id,
      browserEngine: 'CHROMIUM',
      source: { sourceKind: 'AUTHORED_TEST_SNAPSHOT', selections: [{ testSuiteId, testCaseId }] },
      responseMode: 'full',
    })
    assert.notEqual(runId, source.runId)
    mark('independent execution')
    await expect
      .poll(async () => (await db.testRun.findUniqueOrThrow({ where: { runId }, select: { status: true } })).status, {
        timeout: 90000,
      })
      .toEqual('COMPLETED')
    const repeated = await read('test_run_read', { target, runId, responseMode: 'full' })
    assert.equal(repeated.result, 'PASSED')
    assert.equal(repeated.evidenceHealth, 'valid')
    assert.equal(repeated.counts.matchedScenarios, 1)
    assert(shop.visits.slice(before).includes('/cart'))
    const runs = await db.testRun.findMany({
      where: { targetProjectId: target },
      select: { intent: true, qualityJourneyExecutionBinding: true, qualityJourneyExecutionEvidence: true },
    })
    assert.equal(runs.length, 2)
    assert(
      runs.every(
        run =>
          run.intent === 'INDEPENDENT' && !run.qualityJourneyExecutionBinding && !run.qualityJourneyExecutionEvidence,
      ),
    )
    assert.deepEqual(shop.denied, [])
    record('independent repeat', { runId, counts: repeated.counts, health: repeated.evidenceHealth })
  } finally {
    shop.close()
    await browser?.close()
  }
}
