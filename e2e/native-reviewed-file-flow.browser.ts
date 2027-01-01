import { expect, test } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import prisma from '../src/config/db-config'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'
import { ensureBuiltInStepDefinitionReadiness } from '../src/services/step-definition/built-in-readiness-service'
import { createTestCaseFromInputInTransaction } from '../src/services/test-case/test-case-service'
import { builtInStepDefinitions, computeStepReferenceHash } from '../packages/cucumber-runtime/src/step-definitions'
import { nativeAdvancedActionDefinitions } from '../src/lib/engine-native/native-action-catalog'

for (const engine of ['PLAYWRIGHT', 'SELENIUM'] as const) {
  test(
    'author reviewed owned file loop, authorize and retain downloaded occurrences in ' + engine,
    async ({ page, context, baseURL }) => {
      test.setTimeout(360000)
      if (
        !process.env.APPRAISE_E2E_CHAT_JOURNEY_DB ||
        process.env.DATABASE_URL !== 'file:' + process.env.APPRAISE_E2E_CHAT_JOURNEY_DB
      )
        throw Error('Require disposable test database.')
      const projectId = randomUUID()
      let downloads = 0,
        cleanup = 0,
        wrong = false
      const server = createServer((req, res) => {
        if (req.url === '/favicon.ico') {
          res.statusCode = 204
          return res.end()
        }
        if (req.url === '/cleanup') {
          cleanup++
          return res.end('clean')
        }
        if (req.url === '/order') {
          downloads++
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Content-Disposition': 'attachment; filename="order.json"',
          })
          return res.end(JSON.stringify({ total: wrong && downloads === 2 ? 7 : 42 }))
        }
        res.setHeader('Content-Type', 'text/html')
        res.end('<!doctype html><title>Owned orders</title><a id="download" href="/order" download>Order</a>')
      })
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(43217, '127.0.0.1', resolve)
        })
        await ensureBuiltInStepDefinitionReadiness(prisma)
        await createTargetProjectFixture(prisma, {
          id: projectId,
          kind: 'REMOTE_BLACK_BOX',
          canonicalIdentity: 'file-flow:' + projectId,
          fingerprint: 'native:' + projectId,
          displayName: 'Reviewed file flow ' + engine,
          automationFramework: engine,
        })
        await prisma.environment.create({
          data: { targetProjectId: projectId, name: 'Owned order file', baseUrl: 'http://127.0.0.1:43217' },
        })
        const module = await prisma.module.create({ data: { targetProjectId: projectId, name: 'Orders' } })
        const suite = await prisma.testSuite.create({
          data: { targetProjectId: projectId, moduleId: module.id, name: 'Owned file flow suite' },
        })
        const locator = await prisma.locator.create({
          data: { targetProjectId: projectId, name: 'Order download', value: '#download' },
        })
        const invoke = (id: string, inputs: Record<string, string | number | boolean>) => {
          const d = [...builtInStepDefinitions, ...nativeAdvancedActionDefinitions].find(d => d.identity.id === id)!
          return { step: { id, version: d.identity.version, definitionHash: computeStepReferenceHash(d) }, inputs }
        }
        const authored = await prisma.$transaction(tx =>
          createTestCaseFromInputInTransaction(
            tx,
            {
              title: 'Reviewed order file loop',
              description: 'Owned file loop; no other origin or uploads',
              testSuiteIds: [],
              steps: [
                {
                  order: 1,
                  label: 'Open order fixture',
                  gherkinStep: 'Given orders open',
                  icon: 'NAVIGATION',
                  parameters: [],
                  invocation: invoke('browser.navigation.goto', { url: '/' }),
                },
                {
                  order: 2,
                  label: 'Download order',
                  gherkinStep: 'When download order',
                  icon: 'VALIDATION',
                  parameters: [],
                  invocation: invoke('browser.downloads.click.and.store.download', {
                    elementName: locator.id,
                    variableName: 'order',
                  }),
                },
                {
                  order: 3,
                  label: 'Validate owned order',
                  gherkinStep: 'Then verify total',
                  icon: 'VALIDATION',
                  parameters: [],
                  invocation: invoke('artifact.file.assert.json.equals', {
                    variableName: 'order',
                    pointer: '/total',
                    expectedJson: '42',
                  }),
                },
                {
                  order: 4,
                  label: 'Cleanup',
                  gherkinStep: 'When cleanup opens',
                  icon: 'NAVIGATION',
                  parameters: [],
                  invocation: invoke('browser.navigation.goto', { url: '/cleanup' }),
                },
              ],
            },
            projectId,
            'person',
          ),
        )
        await prisma.testSuite.update({
          where: { id: suite.id },
          data: { testCases: { connect: { id: authored.id } } },
        })
        const savedSteps = await prisma.testCaseStep.findMany({
          where: { testCaseId: authored.id },
          orderBy: { order: 'asc' },
        })
        const n = (i: number, id: string) => ({ kind: 'action', id, stepId: savedSteps[i].id })
        const flow = {
          version: 1,
          setup: [n(0, 'open')],
          body: [{ kind: 'repeat', id: 'orders', count: 2, children: [n(1, 'download'), n(2, 'assert')] }],
          teardown: [n(3, 'cleanup')],
        }
        await context.addCookies([{ name: 'appraise-active-project', value: projectId, url: baseURL! }])
        await page.goto('/test-cases/' + authored.id + '?project=' + projectId)
        const editor = page.getByRole('textbox', { name: 'Native flow JSON' })
        await expect(editor).toBeEnabled()
        const text = JSON.stringify(flow, null, 2)
        await editor.fill(text)
        await expect(editor).toHaveValue(text)
        await page.getByRole('button', { name: 'Save executable flow', exact: true }).click()
        const restored = page.getByRole('button', { name: 'Restore linear execution', exact: true })
        const alert = page.locator('main [role="alert"]')
        await expect(restored.or(alert).first()).toBeVisible({ timeout: 60000 })
        expect(await alert.allTextContents(), 'File flow authoring error').toEqual([])
        await expect(restored).toBeVisible()
        expect(
          JSON.parse((await prisma.testCase.findUniqueOrThrow({ where: { id: authored.id } })).nativeFlowJson!),
        ).toEqual(flow)
        expect(downloads).toBe(0)
        await page.getByRole('button', { name: 'Prepare native source', exact: true }).click()
        await expect(page.getByRole('link', { name: 'Download exact source', exact: true })).toBeVisible({
          timeout: 60000,
        })
        const prepared = await prisma.engineNativeArtifact.findFirstOrThrow({ where: { targetProjectId: projectId } })
        const artifact = JSON.parse(prepared.artifactJson)
        const evidence = artifact.cases[0].flow.steps
        expect(evidence).toHaveLength(6)
        expect(
          artifact.files
            .filter((f: { path: string }) => f.path.startsWith('tests/'))
            .map((f: { source: string }) => f.source)
            .join('\n'),
        ).toContain('Reviewed download flow requires its activated owning policy.')
        for (const variant of ['pass', 'fail'] as const) {
          downloads = cleanup = 0
          wrong = variant === 'fail'
          const runName = 'Owned flow ' + engine + ' ' + variant
          await page.goto('/test-runs/create?project=' + projectId)
          await page.getByLabel('Name', { exact: true }).fill(runName)
          await page.getByRole('radio', { name: 'By Test Suites' }).click()
          await page.getByRole('button', { name: 'Select test suite(s)' }).click()
          const dialog = page.getByRole('dialog', { name: 'Select Test Suites' })
          await expect(() =>
            dialog
              .getByRole('checkbox', { name: 'Select suite Owned file flow suite', exact: true })
              .check({ timeout: 2000 }),
          ).toPass({ timeout: 15000 })
          await dialog.getByRole('button', { name: 'Save', exact: true }).click()
          await page.getByLabel('Environment', { exact: true }).click()
          await page.getByRole('option', { name: 'Owned order file', exact: true }).click()
          await page.getByRole('button', { name: 'Review native source', exact: true }).click()
          const start = page.getByRole('button', { name: 'Start reviewed native run', exact: true })
          await expect(start).toBeVisible({ timeout: 60000 })
          await expect(start).toBeDisabled()
          expect(downloads).toBe(0)
          const consent = page.getByRole('checkbox', { name: /Allow these reviewed tests to change data/ })
          await expect(consent).not.toBeChecked()
          await consent.check()
          await expect(start).toBeEnabled()
          await start.click()
          await expect(page).toHaveURL(/\/test-runs\/(?!create)[^/]+/)
          await expect
            .poll(
              async () =>
                (await prisma.testRun.findFirst({ where: { targetProjectId: projectId, name: runName } }))?.status,
              { timeout: 180000 },
            )
            .toBe('COMPLETED')
          const run = await prisma.testRun.findFirstOrThrow({
            where: { targetProjectId: projectId, name: runName },
            include: { reports: true, engineNativeQualification: true },
          })
          expect(run.result, JSON.stringify(run.engineNativeQualification?.resultJson)).toBe(
            wrong ? 'FAILED' : 'PASSED',
          )
          expect(run.engineNativeQualification?.artifactHash).toBe(prepared.artifactHash)
          expect(downloads).toBe(2)
          expect(cleanup).toBe(1)
          const report = run.reports[0]
          const rows = await prisma.reportStep.findMany({
            where: { reportScenario: { reportFeature: { reportId: report.id } } },
            orderBy: { order: 'asc' },
          })
          expect(rows.map(s => s.status)).toEqual([
            'PASSED',
            'PASSED',
            'PASSED',
            'PASSED',
            wrong ? 'FAILED' : 'PASSED',
            'PASSED',
          ])
          const receipts = await prisma.engineNativeRunArtifact.findMany({
            where: { qualificationReceiptId: run.engineNativeQualification!.id },
          })
          expect(receipts).toHaveLength(2)
          expect(new Set(receipts.map(r => r.artifactId)).size).toBe(2)
          for (const i of [1, 3]) {
            const receipt = receipts.find(r => r.stepId === evidence[i].stepId)!
            expect(receipt.kind).toBe('download')
            expect(receipt.reportStepId).toBe(rows[i].id)
            const bytes = Buffer.from(receipt.bytes)
            expect(JSON.parse(bytes.toString())).toEqual({ total: wrong && i === 3 ? 7 : 42 })
            expect('sha256:' + createHash('sha256').update(bytes).digest('hex')).toBe(receipt.sha256)
          }
          await page.goto('/reports/' + report.id + '?project=' + projectId + '&step=' + rows[4].id)
          await expect(
            page.getByLabel('Step evidence').getByText('Reviewed order file loop', { exact: true }),
          ).toBeVisible()
          await page.reload()
          await expect(
            page.getByLabel('Step evidence').getByText('Reviewed order file loop', { exact: true }),
          ).toBeVisible()
          expect(await prisma.engineNativeArtifact.count({ where: { targetProjectId: projectId } })).toBe(1)
        }
      } finally {
        server.closeAllConnections()
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
      }
    },
  )
}
