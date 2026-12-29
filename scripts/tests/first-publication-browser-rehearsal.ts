import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'
import prisma from '@/config/db-config'
import {
  capsulePreflightResultSchema,
  hashCapsuleCommandReceipt,
  parseCanonicalCapsuleCommandReceipt,
} from '@/lib/runtime-capsule/command-receipt-contract'
import { ensureBuiltInStepDefinitionReadiness } from '@/services/step-definition/built-in-readiness-service'
import { TestRunArtifactAccessService } from '@/services/test-run/test-run-artifact-access-service'

const fixture = process.env.APPRAISE_PUBLICATION_SERVICE_FIXTURE
const app = process.env.APPRAISE_PUBLICATION_BROWSER_URL
assert.ok(fixture && app && new URL(app).hostname === '127.0.0.1')
assert.equal(process.env.DATABASE_URL, 'file:' + join(fixture, 'project.db'))
const scope = (path: string, project: string) => app + path + '?project=' + encodeURIComponent(project)
const expected = 'Disposable local receipt'
const wrong = 'Wrong local receipt'
const hash = (value: Uint8Array) => createHash('sha256').update(value).digest('hex')

let title = expected
let visits = 0
const target = createServer((request, response) => {
  if (request.method !== 'GET' || request.url !== '/') {
    response.writeHead(404).end()
    return
  }
  visits++
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(`<!doctype html><html><head><title>${title}</title></head><body><h1>Local receipt</h1></body></html>`)
})

async function exercise() {
  // App-owned built-in definitions are installed before any user projects are created.
  await ensureBuiltInStepDefinitionReadiness(prisma)
  assert.equal(await prisma.authoringScenarioDraft.count(), 0)
  assert.equal(await prisma.testCase.count(), 0)
  assert.equal(await prisma.testSuite.count(), 0)
  assert.equal(await prisma.testRun.count(), 0)
  await new Promise<void>(resolve => target.listen(0, '127.0.0.1', resolve))
  const address = target.address()
  assert.ok(address && typeof address !== 'string')
  const loopback = `http://127.0.0.1:${address.port}/`
  const workspace = join(fixture!, 'user-project')
  await mkdir(workspace, { recursive: true })
  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({ viewport: { width: 1450, height: 980 } })
  await context.route('**/*', route =>
    new URL(route.request().url()).origin === new URL(app!).origin ? route.continue() : route.abort(),
  )
  const page = await context.newPage()
  page.setDefaultTimeout(30_000)
  const main = page.getByRole('main')
  try {
    await page.goto(app + '/projects')
    await page.getByRole('button', { name: 'Register project', exact: true }).click()
    const register = page.getByRole('dialog', { name: 'Register target' })
    await register.getByLabel('Absolute workspace path', { exact: true }).fill(workspace)
    await register.getByLabel('Display name', { exact: true }).fill('Receipt rehearsal')
    await register.getByRole('button', { name: 'Register project', exact: true }).press('Enter')
    await expect(register).toBeHidden()
    const project = await prisma.targetProject.findFirstOrThrow({ where: { canonicalPath: workspace } })
    const ownership = { targetProjectId: project.id }
    await page.goto(scope('/authoring', project.id))
    await page.getByRole('button', { name: 'New module', exact: true }).click()
    const createPopup = page.getByRole('dialog', { name: 'New module' })
    await createPopup.getByLabel('Name', { exact: true }).fill('Catalog')
    await createPopup.getByRole('button', { name: 'Save', exact: true }).click()
    await page.getByRole('list', { name: 'Catalog', exact: true }).getByRole('link', { name: 'Test suites' }).click()
    await main.getByRole('link', { name: 'New suite' }).click()
    await main.getByPlaceholder('Enter name for your test suite').fill('Smoke')
    await main.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(main.getByRole('link', { name: 'Add scenario to Smoke', exact: true })).toBeVisible()
    const suite = await prisma.testSuite.findFirstOrThrow({ where: { ...ownership, name: 'Smoke' } })
    await page.goto(scope('/authoring', project.id) + '&module=' + suite.moduleId)
    await main.getByRole('link', { name: 'New guided draft' }).click()
    await main.getByRole('combobox', { name: 'Test Suites', exact: true }).click()
    await page.getByRole('option', { name: 'Catalog / Smoke', exact: true }).click()
    await page.keyboard.press('Escape')
    await main.getByRole('textbox', { name: 'Title', exact: true }).fill('Local receipt title')
    await main.getByRole('button', { name: /Continue/ }).click()

    async function step(label: RegExp, literal?: string) {
      await page.getByRole('button', { name: 'Open step details' }).click()
      await page.getByRole('combobox', { name: 'Step Definition results' }).click()
      await page.getByRole('option', { name: label }).click()
      if (literal !== undefined) await page.getByRole('textbox', { name: 'expected', exact: true }).fill(literal)
      await page.getByRole('button', { name: 'Save step' }).click()
      await expect(page.getByRole('button', { name: 'Close step details' })).toBeHidden()
    }
    await step(/navigate to environment base url/i)
    await step(/assert page title/i, expected)
    await main.getByRole('button', { name: 'Save draft', exact: true }).click()
    await page.getByRole('link', { name: 'Local receipt title', exact: true }).click()
    const draft = await prisma.authoringScenarioDraft.findFirstOrThrow({ where: ownership })
    assert.equal(draft.suiteId, suite.id)
    const content = JSON.parse(draft.contentJson)
    console.log('AUTHORED_STEPS', JSON.stringify(content.steps))
    const publish = page.getByRole('button', { name: 'Publish exact draft', exact: true })
    await publish.click()
    const output = page.getByText(/^Published receipt /)
    await expect(output).toBeVisible({ timeout: 30_000 })
    const first = await output.innerText()
    const receipt = await prisma.scenarioDraftPublicationReceiptV2.findFirstOrThrow({ where: ownership })
    assert.ok(first.includes(receipt.id))
    await publish.click()
    await expect(publish).toBeEnabled({ timeout: 30_000 })
    await expect(output).toHaveText(first)
    assert.equal(await prisma.scenarioDraftPublicationReceiptV2.count({ where: ownership }), 1)
    assert.equal(await prisma.testCase.count({ where: ownership }), 1)
    assert.equal(await prisma.testRun.count({ where: ownership }), 0)
    assert.equal(await prisma.report.count({ where: ownership }), 0)
    assert.equal(visits, 0)
    console.log(
      'PUBLICATION',
      JSON.stringify({
        project: project.id,
        suite: suite.id,
        draft: draft.id,
        draftVersion: draft.version,
        case: receipt.testCaseId,
        receipt: receipt.id,
        proof: receipt.proofDigest,
      }),
    )

    await page.goto(scope('/environments/create', project.id))
    await main.getByLabel('Name', { exact: true }).fill('Local receipt environment')
    await main.getByLabel('Base URL', { exact: true }).fill(loopback)
    await main.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(() => prisma.environment.count({ where: ownership })).toBe(1)
    const environment = await prisma.environment.findFirstOrThrow({ where: ownership })

    async function run(name: string, wanted: 'PASSED' | 'FAILED') {
      await page.goto(scope('/test-runs/create', project.id))
      await main.getByRole('radio', { name: 'By Test Suites' }).click()
      await main.getByRole('button', { name: 'Select test suite(s)' }).click()
      const picker = page.getByRole('dialog', { name: 'Select Test Suites' })
      await picker.getByRole('checkbox', { name: 'Select suite Smoke', exact: true }).click()
      await picker.getByRole('button', { name: 'Save', exact: true }).click()
      await main.getByLabel('Name', { exact: true }).fill(name)
      await main.getByLabel('Environment', { exact: true }).click()
      await page.getByRole('option', { name: 'Local receipt environment' }).click()
      assert.equal(await prisma.testRun.count({ where: { ...ownership, name } }), 0)
      await main.getByRole('button', { name: 'Start', exact: true }).click()
      await expect(page).toHaveURL(/\/test-runs\/[a-f0-9-]{36}/)
      await expect
        .poll(async () => (await prisma.testRun.findFirst({ where: { ...ownership, name } }))?.status, {
          timeout: 90_000,
        })
        .toBe('COMPLETED')
      const saved = await prisma.testRun.findFirstOrThrow({
        where: { ...ownership, name },
        include: {
          runtimeCapsuleExecutionAttempt: true,
          runtimeCapsule: true,
          testCases: true,
          reports: { include: { features: { include: { scenarios: { include: { steps: true } } } } } },
        },
      })
      console.log(
        'RUN_STATE',
        JSON.stringify({
          id: saved.id,
          result: saved.result,
          health: saved.evidenceHealth,
          attempt: saved.runtimeCapsuleExecutionAttempt?.state,
          failure: saved.runtimeCapsuleExecutionAttempt?.failure,
        }),
      )
      assert.equal(saved.result, wanted)
      assert.equal(saved.evidenceHealth, 'valid')
      assert.equal(saved.environmentId, environment.id)
      assert.equal(saved.testCases.length, 1)
      assert.equal(saved.testCases[0].testCaseId, receipt.testCaseId)
      assert.equal(saved.reports.length, 1)
      assert.ok(saved.runtimeCapsule && saved.runtimeCapsuleExecutionAttempt)
      const preflight = capsulePreflightResultSchema.parse(
        JSON.parse(saved.runtimeCapsuleExecutionAttempt.preflightResultJson),
      )
      assert.equal(preflight.status, 'ready')
      assert.equal(preflight.resolved.environmentId, environment.id)
      assert.equal(preflight.resolved.selectedScenarioCount, 1)
      assert.ok(saved.runtimeCapsuleExecutionAttempt.startedAt)
      const manifest = JSON.parse(saved.runtimeCapsule.manifestJson)
      const commandReceipt = parseCanonicalCapsuleCommandReceipt(
        await readFile(
          join('.appraise', 'projects', project.id, saved.runtimeCapsule.storagePath, manifest.commandReceipt.path),
          'utf8',
        ),
      )
      assert.equal(commandReceipt.selection.environmentId, environment.id)
      const baseUrlEntry = commandReceipt.environment.entries.find(entry => entry.key === 'APPRAISE_BASE_URL')
      assert.ok(baseUrlEntry?.source === 'literal')
      assert.equal(baseUrlEntry.value, loopback)
      assert.equal(commandReceipt.nativeExecution, undefined)
      assert.equal(hashCapsuleCommandReceipt(commandReceipt), saved.runtimeCapsuleExecutionAttempt.receiptHash)
      const report = saved.reports[0]
      const steps = report.features
        .flatMap(feature => feature.scenarios.flatMap(scenario => scenario.steps))
        .sort((left, right) => left.order - right.order)
      assert.deepEqual(
        steps.filter(step => !step.hidden).map(step => step.status),
        ['PASSED', wanted],
      )
      if (wanted === 'FAILED') {
        assert.match(steps.at(-1)?.errorMessage ?? '', /Wrong local receipt/)
        assert.match(steps.at(-1)?.errorMessage ?? '', /Disposable local receipt/)
      }
      await page.reload()
      await page.getByRole('link', { name: 'View Report', exact: true }).click()
      await expect(page).toHaveURL(new RegExp('/reports/' + report.id))
      await page.reload()
      await expect(page.getByRole('heading', { name: /test scenario|tests|check/i }).first()).toBeVisible()
      const bytes = await new TestRunArtifactAccessService().readBytes({
        kind: 'report',
        runId: saved.runId,
        expectedTestRunId: saved.id,
        expectedTargetProjectId: project.id,
      })
      console.log(
        'REPORT_EVIDENCE',
        JSON.stringify({
          name,
          result: wanted,
          run: saved.id,
          runId: saved.runId,
          environment: environment.id,
          report: report.id,
          attempt: saved.runtimeCapsuleExecutionAttempt.id,
          capsule: saved.runtimeCapsule.id,
          receiptSha256: saved.runtimeCapsuleExecutionAttempt.receiptHash,
          preflightSha256: saved.runtimeCapsuleExecutionAttempt.preflightResultHash,
          reportSha256: hash(bytes.bytes),
          steps: steps.map(({ name, status, errorMessage }) => ({ name, status, errorMessage })),
        }),
      )
    }

    await run('Correct receipt title', 'PASSED')
    title = wrong
    await run('Wrong receipt title', 'FAILED')
    assert.equal(visits, 2)
    assert.equal(await prisma.qualityJourneyExecutionConsent.count({ where: ownership }), 0)
  } catch (error) {
    await page.screenshot({ path: join(fixture!, 'rehearsal-failure.png'), fullPage: true }).catch(() => {})
    console.error((await main.innerText({ timeout: 1000 }).catch(() => '')).slice(0, 3000))
    throw error
  } finally {
    await browser.close()
  }
}

exercise()
  .catch(error => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    target.close()
    await prisma.$disconnect()
  })
