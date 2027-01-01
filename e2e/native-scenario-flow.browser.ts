import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import prisma from '../src/config/db-config'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'
import { ensureBuiltInStepDefinitionReadiness } from '../src/services/step-definition/built-in-readiness-service'
import { createTestCaseFromInputInTransaction } from '../src/services/test-case/test-case-service'
import { builtInStepDefinitions, computeStepReferenceHash } from '../packages/cucumber-runtime/src/step-definitions'

for (const engine of ['PLAYWRIGHT', 'SELENIUM'] as const) {
  test('author, review, execute and reopen typed flow in ' + engine, async ({ page, context, baseURL }) => {
    test.setTimeout(240000)
    if (
      !process.env.APPRAISE_E2E_CHAT_JOURNEY_DB ||
      process.env.DATABASE_URL !== 'file:' + process.env.APPRAISE_E2E_CHAT_JOURNEY_DB
    )
      throw Error('Require disposable test database.')
    const projectId = randomUUID()
    let cleanup = 0
    const target = createServer((request, response) => {
      response.setHeader('Content-Type', 'text/html')
      if (request.url === '/cleanup') {
        cleanup++
        return response.end('<!doctype html><title>Cleaned</title>')
      }
      if (request.url === '/favicon.ico') {
        response.statusCode = 204
        return response.end()
      }
      response.end('<!doctype html><title>Flow sample</title><p id="mode">A</p><p id="shipping">Free</p>')
    })
    try {
      await new Promise<void>((resolve, reject) => {
        target.once('error', reject)
        target.listen(43217, '127.0.0.1', resolve)
      })
      await ensureBuiltInStepDefinitionReadiness(prisma)
      await createTargetProjectFixture(prisma, {
        id: projectId,
        kind: 'REMOTE_BLACK_BOX',
        canonicalIdentity: 'flow:' + projectId,
        displayName: 'Flow ' + engine,
        fingerprint: 'sha256:' + projectId,
        automationFramework: engine,
      })
      await prisma.environment.create({
        data: { targetProjectId: projectId, name: 'Owned flow target', baseUrl: 'http://127.0.0.1:43217' },
      })
      const testModule = await prisma.module.create({ data: { targetProjectId: projectId, name: 'Native workflow' } })
      const suite = await prisma.testSuite.create({
        data: { targetProjectId: projectId, moduleId: testModule.id, name: 'Flow fixture suite' },
      })
      const mode = await prisma.locator.create({
        data: { targetProjectId: projectId, name: 'Fixture mode', value: '#mode' },
      })
      const shipping = await prisma.locator.create({
        data: { targetProjectId: projectId, name: 'Shipping status', value: '#shipping' },
      })
      const action = (id: string, inputs: Record<string, string>) => {
        const d = builtInStepDefinitions.find(d => d.identity.id === id)!
        return { step: { id, version: d.identity.version, definitionHash: computeStepReferenceHash(d) }, inputs }
      }
      const ids = Array.from({ length: 6 }, () => randomUUID())
      const authored = await prisma.$transaction(tx =>
        createTestCaseFromInputInTransaction(
          tx,
          {
            title: 'Reviewed native flow scenario',
            description: 'Independent operational flow',
            testSuiteIds: [],
            steps: [
              {
                order: 1,
                nodeId: ids[0],
                label: 'Open',
                gherkinStep: 'Given checkout opens',
                icon: 'NAVIGATION',
                parameters: [],
                invocation: action('browser.navigation.goto', { url: '/' }),
              },
              {
                order: 2,
                nodeId: ids[1],
                label: 'Read mode',
                gherkinStep: 'When read the mode',
                icon: 'STORE',
                parameters: [],
                invocation: action('browser.store.store.element.text', { elementName: mode.id, variableName: 'mode' }),
              },
              {
                order: 3,
                nodeId: ids[2],
                label: 'Free shipping',
                gherkinStep: 'Then free shipping is displayed',
                icon: 'VALIDATION',
                parameters: [],
                invocation: action('browser.assertions.text', { target: shipping.id, text: 'Free' }),
              },
              {
                order: 4,
                nodeId: ids[3],
                label: 'Paid shipping',
                gherkinStep: 'Then paid shipping is displayed',
                icon: 'VALIDATION',
                parameters: [],
                invocation: action('browser.assertions.text', { target: shipping.id, text: 'Paid' }),
              },
              {
                order: 5,
                nodeId: ids[4],
                label: 'Capture evidence',
                gherkinStep: 'When capture the page screenshot',
                icon: 'DEBUG',
                parameters: [],
                invocation: action('browser.data.diagnostics.capture.page.screenshot', { variableName: 'loopShot' }),
              },
              {
                order: 6,
                nodeId: ids[5],
                label: 'Cleanup',
                gherkinStep: 'When navigate to cleanup',
                icon: 'NAVIGATION',
                parameters: [],
                invocation: action('browser.navigation.goto', { url: '/cleanup' }),
              },
            ],
            flowBlocks: [{ id: randomUUID(), name: 'Shipping outcomes', nodeIds: ids.slice(2, 4) }],
          },
          projectId,
          'person',
        ),
      )
      await prisma.testSuite.update({ where: { id: suite.id }, data: { testCases: { connect: { id: authored.id } } } })
      const steps = await prisma.testCaseStep.findMany({
        where: { testCaseId: authored.id },
        orderBy: { order: 'asc' },
      })
      const n = (i: number, id: string) => ({ kind: 'action', id, stepId: steps[i].id })
      const flow = {
        version: 1,
        setup: [n(0, 'open'), n(1, 'readMode')],
        body: [
          {
            kind: 'if',
            id: 'choose',
            condition: {
              kind: 'equal',
              left: { kind: 'reference', source: 'stored', name: 'mode', type: 'string' },
              right: { kind: 'literal', value: 'A' },
            },
            then: [{ kind: 'repeat', id: 'repeat', count: 2, children: [n(2, 'checkFree'), n(4, 'capture')] }],
            else: [n(3, 'checkPaid')],
          },
        ],
        teardown: [n(5, 'cleanup')],
      }
      await context.addCookies([{ name: 'appraise-active-project', value: projectId, url: baseURL! }])
      await page.goto('/test-cases/' + authored.id + '?project=' + projectId)
      const editor = page.getByRole('textbox', { name: 'Native flow JSON' })
      await expect(editor).toBeVisible()
      await expect(editor).toBeEnabled()
      const authoredFlowText = JSON.stringify(flow, null, 2)
      await editor.fill(authoredFlowText)
      await expect(editor).toHaveValue(authoredFlowText)
      await page.getByRole('button', { name: 'Save executable flow', exact: true }).click()
      const restored = page.getByRole('button', { name: 'Restore linear execution', exact: true })
      const authoringAlert = page.locator('main [role="alert"]')
      await expect(restored.or(authoringAlert).first()).toBeVisible({ timeout: 60000 })
      expect(await authoringAlert.allTextContents(), 'Flow authoring error').toEqual([])
      await expect
        .poll(async () => (await prisma.testCase.findUniqueOrThrow({ where: { id: authored.id } })).nativeFlowJson, {
          timeout: 15000,
        })
        .not.toBeNull()
      await expect(restored).toBeVisible({ timeout: 15000 })
      expect(await prisma.testRun.count({ where: { targetProjectId: projectId } })).toBe(0)
      const saved = await prisma.testCase.findUniqueOrThrow({ where: { id: authored.id } })
      expect(JSON.parse(saved.nativeFlowJson!)).toEqual(flow)
      // The exact authored source is visible before a run is authorized.
      await page.getByRole('button', { name: 'Prepare native source', exact: true }).click()
      await expect(page.getByRole('link', { name: 'Download exact source', exact: true })).toBeVisible({
        timeout: 60000,
      })
      const prepared = await prisma.engineNativeArtifact.findFirstOrThrow({ where: { targetProjectId: projectId } })
      const artifact = JSON.parse(prepared.artifactJson)
      expect(artifact.cases[0].flow.steps).toHaveLength(8)
      expect(artifact.files.find((f: { path: string }) => f.path.startsWith('tests/')).source).toContain(
        'if (flowArm === "then")',
      )
      expect(artifact.files.find((f: { path: string }) => f.path.startsWith('tests/')).source).toContain(
        'Shipping outcomes',
      )
      expect(cleanup).toBe(0)
      await page.goto('/test-runs/create?project=' + projectId)
      await page.getByLabel('Name', { exact: true }).fill('Flow run ' + engine)
      await page.getByRole('radio', { name: 'By Test Suites' }).click()
      await page.getByRole('button', { name: 'Select test suite(s)' }).click()
      const dialog = page.getByRole('dialog', { name: 'Select Test Suites' })
      await expect(() => dialog.getByRole('checkbox', { name: 'Select suite Flow fixture suite', exact: true }).check({ timeout: 2000 })).toPass({ timeout: 15000 })
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await page.getByLabel('Environment', { exact: true }).click()
      await page.getByRole('option', { name: 'Owned flow target', exact: true }).click()
      await page.getByRole('button', { name: 'Review native source', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Start reviewed native run', exact: true })).toBeVisible({
        timeout: 60000,
      })
      expect(await prisma.engineNativeArtifact.count({ where: { targetProjectId: projectId } })).toBe(1)
      expect(await prisma.testRun.count({ where: { targetProjectId: projectId } })).toBe(0)
      await page.getByRole('button', { name: 'Start reviewed native run', exact: true }).click()
      await expect(page).toHaveURL(/\/test-runs\/(?!create)[^/]+/)
      await expect
        .poll(async () => (await prisma.testRun.findFirst({ where: { targetProjectId: projectId } }))?.status, {
          timeout: 180000,
        })
        .toBe('COMPLETED')
      const run = await prisma.testRun.findFirstOrThrow({
        where: { targetProjectId: projectId },
        include: { reports: true, engineNativeQualification: true },
      })
      expect(run.result, JSON.stringify(run.engineNativeQualification?.resultJson)).toBe('PASSED')
      expect(run.engineNativeQualification?.artifactHash).toBe(prepared.artifactHash)
      expect(cleanup).toBe(1)
      const records = await prisma.reportStep.findMany({
        where: { reportScenario: { reportFeature: { reportId: run.reports[0].id } } },
        orderBy: { order: 'asc' },
      })
      expect(records.map(s => s.status)).toEqual([
        'PASSED',
        'PASSED',
        'PASSED',
        'PASSED',
        'PASSED',
        'PASSED',
        'SKIPPED',
        'PASSED',
      ])
      const captures = await prisma.engineNativeRunArtifact.findMany({
        where: { qualificationReceiptId: run.engineNativeQualification!.id },
      })
      expect(captures).toHaveLength(2)
      expect(new Set(captures.map(c => c.artifactId)).size).toBe(2)
      expect(new Set(captures.map(c => c.stepId))).toEqual(
        new Set([artifact.cases[0].flow.steps[3].stepId, artifact.cases[0].flow.steps[5].stepId]),
      )
      for (const capture of captures) {
        expect(capture.kind).toBe('screenshot')
        expect(capture.reportStepId).toBe(records.find(s => s.matchLocation === 'native:' + capture.stepId)?.id)
        expect(Buffer.from(capture.bytes).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      }
      const skipped = records[6]
      expect(skipped.nativeFlowSkipReason).toBe('branch')
      expect(skipped.matchLocation).toBe('native:' + artifact.cases[0].flow.steps[6].stepId)
      await page.goto('/reports/' + run.reports[0].id + '?project=' + projectId + '&step=' + skipped.id)
      await expect(page.getByLabel('Step evidence').getByText('Reviewed native flow scenario', { exact: true })).toBeVisible()
      await expect(page.getByLabel('Test outcomes in this run').getByText('Reviewed native flow scenario', { exact: true })).toBeVisible()
      await expect(page.getByLabel('Native flow skip reason')).toContainText('Not selected by the observed branch.')
      await page.reload()
      await expect(page.getByLabel('Native flow skip reason')).toContainText('Not selected by the observed branch.')
    } finally {
      target.closeAllConnections()
      if (target.listening) await new Promise<void>(resolve => target.close(() => resolve()))
    }
  })
}
