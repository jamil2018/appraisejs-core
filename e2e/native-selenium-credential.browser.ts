import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import prisma from '../src/config/db-config'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'
import { ensureBuiltInStepDefinitionReadiness } from '../src/services/step-definition/built-in-readiness-service'
import { createTestCaseFromInputInTransaction } from '../src/services/test-case/test-case-service'
import { builtInStepDefinitions, computeStepReferenceHash } from '../packages/cucumber-runtime/src/step-definitions'

test('review actual Selenium credential source in Create Run and reopen verified no-write receipt', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(600000)
  if (
    !process.env.APPRAISE_E2E_CHAT_JOURNEY_DB ||
    process.env.DATABASE_URL !== 'file:' + process.env.APPRAISE_E2E_CHAT_JOURNEY_DB ||
    !process.env.APPRAISE_SE_OWNED_FIXTURE_PASSWORD?.startsWith('SYNTHETIC-')
  )
    throw Error('Owned disposable credential fixture required.')
  const password = process.env.APPRAISE_SE_OWNED_FIXTURE_PASSWORD
  let checksum = Array.from(password).reduce(
    (hash, ch) => Math.imul(hash ^ ch.charCodeAt(0), 16777619) >>> 0,
    2166136261,
  )
  let writes = 0
  let hold = false
  let held = false
  const site = createServer((request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') writes++
    if (hold) {
      held = true
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.write('<!doctype html><title>Held owned fixture</title>')
      return
    }
    response
      .writeHead(200, { 'Content-Type': 'text/html' })
      .end(
        '<!doctype html><h1 id="status">Waiting</h1><input type="password" id="field"><script>document.querySelector("#field").addEventListener("input",e=>{const h=Array.from(e.target.value).reduce((a,c)=>Math.imul(a^c.charCodeAt(0),16777619)>>>0,2166136261);document.querySelector("#status").textContent=h===' +
          checksum +
          '?"Owned checkout":"Rejected"})</script>',
      )
  })
  try {
    await new Promise<void>(resolve => site.listen(43217, '127.0.0.1', resolve))
    await ensureBuiltInStepDefinitionReadiness(prisma)
    const targetProjectId = randomUUID()
    await createTargetProjectFixture(prisma, {
      id: targetProjectId,
      kind: 'REMOTE_BLACK_BOX',
      canonicalIdentity: 'owned-credential:' + targetProjectId,
      fingerprint: 'owned:' + targetProjectId,
      displayName: 'Owned Selenium credential UI',
      automationFramework: 'SELENIUM',
    })
    await prisma.environment.create({
      data: {
        targetProjectId,
        name: 'Owned credential fixture',
        baseUrl: 'http://127.0.0.1:43217',
        credentialState: 'REFERENCE_CONFIGURED',
        passwordEnvironmentVariable: 'APPRAISE_SE_OWNED_FIXTURE_PASSWORD',
      },
    })
    const testModule = await prisma.module.create({ data: { targetProjectId, name: 'Checkout' } })
    const suite = await prisma.testSuite.create({
      data: { targetProjectId, moduleId: testModule.id, name: 'Owned credential suite' },
    })
    const field = await prisma.locator.create({ data: { targetProjectId, name: 'Configured field', value: '#field' } })
    const status = await prisma.locator.create({ data: { targetProjectId, name: 'Checkout status', value: '#status' } })
    const invoke = (id: string, inputs: Record<string, string | boolean>) => {
      const definition = builtInStepDefinitions.find(d => d.identity.id === id)!
      return {
        step: { id, version: definition.identity.version, definitionHash: computeStepReferenceHash(definition) },
        inputs,
      }
    }
    const authored = await prisma.$transaction(tx =>
      createTestCaseFromInputInTransaction(
        tx,
        {
          title: 'Owned credential fill',
          description: 'Disposable fixture only',
          testSuiteIds: [],
          steps: [
            {
              order: 1,
              label: 'Open checkout',
              gherkinStep: 'Given checkout is open',
              icon: 'NAVIGATION',
              parameters: [],
              invocation: invoke('browser.navigation.goto', { url: '/' }),
            },
            {
              order: 2,
              label: 'Fill configured field',
              gherkinStep: 'When configured field is filled',
              icon: 'INPUT',
              parameters: [],
              invocation: invoke('browser.forms.fill.configured.credential', { target: field.id }),
            },
            {
              order: 3,
              label: 'Check status',
              gherkinStep: 'Then status is Owned checkout',
              icon: 'VALIDATION',
              parameters: [],
              invocation: invoke('browser.text.assertion.assert.element.equals.text', {
                elementName: status.id,
                shouldEqual: true,
                elementText: 'Owned checkout',
              }),
            },
          ],
        },
        targetProjectId,
        'person',
      ),
    )
    await prisma.testSuite.update({ where: { id: suite.id }, data: { testCases: { connect: { id: authored.id } } } })
    await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
    for (const mode of ['correct', 'wrong', 'cancel'] as const) {
      const runName = 'Owned credential reviewed run ' + mode
      if (mode === 'wrong') checksum = (checksum + 1) >>> 0
      if (mode === 'cancel') hold = true
      const before = await prisma.testRun.count({ where: { targetProjectId } })
      await page.goto('/test-runs/create?project=' + targetProjectId)
      await page.getByLabel('Name', { exact: true }).fill(runName)
      await page.getByRole('radio', { name: 'By Test Suites' }).click()
      await page.getByRole('button', { name: 'Select test suite(s)' }).click()
      const dialog = page.getByRole('dialog', { name: 'Select Test Suites' })
      await expect(() =>
        dialog
          .getByRole('checkbox', { name: 'Select suite Owned credential suite', exact: true })
          .check({ timeout: 2000 }),
      ).toPass({ timeout: 15000 })
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await page.getByLabel('Environment', { exact: true }).click()
      await page.getByRole('option', { name: 'Owned credential fixture', exact: true }).click()
      await page.getByRole('button', { name: 'Review native source', exact: true }).click()
      const start = page.getByRole('button', { name: 'Start reviewed native run', exact: true })
      await expect(start).toBeVisible({ timeout: 60000 })
      await expect(page.getByText(/Managed credential preview: fill the configured credential/)).toBeVisible()
      expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(before)
      const retained = await prisma.engineNativeArtifact.findFirstOrThrow({ where: { targetProjectId } })
      expect(retained.artifactJson.includes(password)).toBe(false)
      await page.getByLabel('Review executable file').selectOption('actions.cjs')
      await expect(page.locator('pre').filter({ hasText: 'fillConfiguredCredential' })).toBeVisible()
      expect((await page.locator('body').innerText()).includes(password)).toBe(false)
      await start.click()
      await expect(page).toHaveURL(/\/test-runs\/(?!create)[^/]+/)
      if (mode === 'cancel') {
        await expect.poll(() => held, { timeout: 90000 }).toBe(true)
        await page.getByRole('button', { name: 'Cancel Run', exact: true }).click()
        await expect
          .poll(async () => (await prisma.testRun.findFirst({ where: { targetProjectId, name: runName } }))?.status, {
            timeout: 90000,
          })
          .toBe('CANCELLED')
        const cancelled = await prisma.testRun.findFirstOrThrow({
          where: { targetProjectId, name: runName },
          include: { engineNativeQualification: true, reports: true },
        })
        expect(cancelled.engineNativeQualification?.credentialIssueHash).toBeNull()
        expect(cancelled.reports).toHaveLength(0)
        expect(writes).toBe(0)
        continue
      }
      await expect
        .poll(async () => (await prisma.testRun.findFirst({ where: { targetProjectId, name: runName } }))?.result, {
          timeout: 180000,
        })
        .toBe(mode === 'correct' ? 'PASSED' : 'FAILED')
      const run = await prisma.testRun.findFirstOrThrow({
        where: { targetProjectId, name: runName },
        include: { reports: true, engineNativeQualification: true },
      })
      expect(run.engineNativeQualification?.credentialIssueHash).toMatch(/^sha256:/)
      expect(run.engineNativeQualification?.policyScope).toBe('http-loopback-credential-dom-v1')
      expect(run.engineNativeQualification?.artifactHash).toBe(retained.artifactHash)
      expect(JSON.stringify(run).includes(password)).toBe(false)
      expect(await prisma.runtimeCapsule.count({ where: { testRunId: run.id } })).toBe(0)
      expect(writes).toBe(0)
      await page.reload()
      await expect(page.getByText(runName, { exact: true })).toBeVisible()
      const source = page.getByRole('region', { name: 'Native source' })
      await expect(source.getByText(/retained, not regenerated/)).toBeVisible()
      const raw = await page.request.get('/api/test-runs/' + run.runId + '/download?targetProjectId=' + targetProjectId)
      expect(raw.ok()).toBe(true)
      expect((await raw.body()).includes(Buffer.from(password))).toBe(false)
      await page.goto('/reports/' + run.reports[0].id + '?project=' + targetProjectId)
      await expect(
        page.getByLabel('Test outcomes in this run').getByText('Owned credential fill', { exact: true }),
      ).toBeVisible()
      expect((await page.locator('body').innerText()).includes(password)).toBe(false)
    }
  } finally {
    site.closeAllConnections()
    if (site.listening) await new Promise<void>(resolve => site.close(() => resolve()))
  }
})
