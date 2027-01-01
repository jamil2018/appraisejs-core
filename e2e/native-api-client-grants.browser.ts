import { verifyProtectedNativeCiExport } from './helpers/native-protected-ci-proof'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { expect, test } from '@playwright/test'
import prisma from '../src/config/db-config'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'
import { ensureBuiltInStepDefinitionReadiness } from '../src/services/step-definition/built-in-readiness-service'
import { createTestCaseFromInputInTransaction } from '../src/services/test-case/test-case-service'
import { nativeAdvancedActionDefinitions } from '../src/lib/engine-native/native-action-catalog'
import { computeStepReferenceHash } from '../packages/cucumber-runtime/src/step-definitions'
import { readLatestNativeQualification } from '../src/services/engine-native/qualification-history'
const selected = process.env.APPRAISE_NATIVE_API_CLIENT_ENGINE?.toUpperCase()
const engines = (selected === 'PLAYWRIGHT' || selected === 'SELENIUM' ? [selected] : ['PLAYWRIGHT', 'SELENIUM']) as (
  'PLAYWRIGHT' | 'SELENIUM'
)[]
const token = 'synthetic-owned-bearer-token-A42',
  username = 'review-user-owned',
  password = 'fixture-only-password-A42'
const encoded = Buffer.from(username + ':' + password).toString('base64')
const privateValues = [token, username, password, encoded]
const resources = [
  {
    name: 'bearerClient',
    identity: { ref: 'BEARER_TEST', kind: 'bearer' },
    requests: [{ method: 'GET', path: '/api/bearer', queryJson: '{}' }],
  },
  {
    name: 'basicClient',
    identity: { ref: 'BASIC_TEST', kind: 'basic' },
    requests: [{ method: 'POST', path: '/api/basic', queryJson: '{}' }],
  },
]
const actions: { id: string; inputs: Record<string, string | number> }[] = [
  {
    id: 'api.request.get',
    inputs: {
      path: '/api/bearer',
      queryJson: '{}',
      headersJson: '{}',
      clientRef: 'bearerClient',
      responseName: 'bearerResult',
    },
  },
  { id: 'api.response.assert.status', inputs: { responseName: 'bearerResult', expected: 200 } },
  {
    id: 'api.response.assert.json.equals',
    inputs: { responseName: 'bearerResult', pointer: '/outcome', expectedJson: '"accepted"' },
  },
  {
    id: 'api.request.post',
    inputs: {
      path: '/api/basic',
      queryJson: '{}',
      headersJson: '{}',
      clientRef: 'basicClient',
      responseName: 'basicResult',
      bodyJson: '{"amount":1}',
    },
  },
  { id: 'api.response.assert.status', inputs: { responseName: 'basicResult', expected: 201 } },
]
for (const engine of engines)
  test(
    'review and privately approve exact ' + engine + ' API clients, run and reopen value-free evidence',
    async ({ page, context, baseURL }) => {
      test.setTimeout(420000)
      page.setDefaultTimeout(30000)
      if (
        !process.env.APPRAISE_E2E_CHAT_JOURNEY_DB ||
        process.env.DATABASE_URL !== 'file:' + process.env.APPRAISE_E2E_CHAT_JOURNEY_DB
      )
        throw Error('Require disposable test database.')
      const targetProjectId = randomUUID(),
        hits: string[] = []
      let denied = 0
      const owned = createServer(async (req, res) => {
        const headers = { 'Content-Type': 'application/json', 'Set-Cookie': 'ambient=discard; Path=/' }
        if (req.headers.cookie) {
          denied++
          res.writeHead(400).end()
          return
        }
        if (req.url === '/api/bearer' && req.method === 'GET' && req.headers.authorization === 'Bearer ' + token) {
          hits.push('bearer')
          res.writeHead(200, headers).end('{"outcome":"accepted"}')
          return
        }
        if (req.url === '/api/basic' && req.method === 'POST' && req.headers.authorization === 'Basic ' + encoded) {
          const chunks = []
          for await (const chunk of req) chunks.push(Buffer.from(chunk))
          if (Buffer.concat(chunks).toString() === '{"amount":1}') {
            hits.push('basic')
            res.writeHead(201, headers).end('{"outcome":"accepted"}')
            return
          }
        }
        denied++
        res.writeHead(400).end()
      })
      const noPrivate = (value: unknown) => {
        const text = JSON.stringify(value)
        for (const secret of privateValues) expect(text.includes(secret)).toBe(false)
      }
      try {
        await new Promise<void>(resolve => owned.listen(0, '127.0.0.1', resolve))
        const address = owned.address()
        if (!address || typeof address === 'string') throw Error('Owned fixture unavailable.')
        const target = 'http://127.0.0.1:' + address.port + '/'
        await ensureBuiltInStepDefinitionReadiness(prisma)
        await createTargetProjectFixture(prisma, {
          id: targetProjectId,
          kind: 'REMOTE_BLACK_BOX',
          canonicalIdentity: 'native-api-client-ui:' + targetProjectId,
          fingerprint: targetProjectId,
          displayName: 'Native ' + engine + ' API clients',
          automationFramework: engine,
        })
        await prisma.environment.create({ data: { targetProjectId, name: 'Owned API fixture', baseUrl: target } })
        const testModule = await prisma.module.create({ data: { targetProjectId, name: 'API clients module' } })
        const suite = await prisma.testSuite.create({
          data: { targetProjectId, moduleId: testModule.id, name: 'Native API credential suite' },
        })
        const authored = await prisma.$transaction(tx =>
          createTestCaseFromInputInTransaction(
            tx,
            {
              title: 'Reviewed owned API credentials',
              description: 'Synthetic owned loopback fixture',
              testSuiteIds: [],
              steps: actions.map((step, index) => {
                const definition = nativeAdvancedActionDefinitions.find(d => d.identity.id === step.id)
                if (!definition) throw Error('Missing exact native Action definition')
                return {
                  order: index + 1,
                  label: step.id,
                  gherkinStep: 'Native ' + step.id,
                  icon: 'VALIDATION' as const,
                  parameters: [],
                  invocation: {
                    step: {
                      id: definition.identity.id,
                      version: definition.identity.version,
                      definitionHash: computeStepReferenceHash(definition),
                    },
                    inputs: step.inputs,
                  },
                }
              }),
            },
            targetProjectId,
            'person',
          ),
        )
        await prisma.testSuite.update({
          where: { id: suite.id },
          data: { testCases: { connect: { id: authored.id } } },
        })
        await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
        await page.goto('/test-cases/' + authored.id + '?project=' + targetProjectId)
        const editor = page.getByLabel('Reviewed API client declarations')
        await expect(editor).toBeVisible({ timeout: 30000 })
        await editor.fill(JSON.stringify(resources), { timeout: 15000 })
        await page.getByRole('button', { name: 'Save API clients', exact: true }).click()
        await expect
          .poll(
            async () =>
              !!(await prisma.testCase.findUnique({ where: { id: authored.id } }))?.nativeApiClientResourceJson,
            { timeout: 30000 },
          )
          .toBe(true)
        noPrivate(await prisma.testCase.findUnique({ where: { id: authored.id } }))
        await page.goto('/test-runs/create?project=' + targetProjectId)
        await page.getByLabel('Name', { exact: true }).fill('Private reviewed API run')
        await page.getByRole('radio', { name: 'By Test Suites' }).click()
        await page.getByRole('button', { name: 'Select test suite(s)' }).click()
        const dialog = page.getByRole('dialog', { name: 'Select Test Suites' })
        const box = dialog.getByRole('checkbox', { name: 'Select suite Native API credential suite', exact: true })
        await expect(() => box.check({ timeout: 2000 })).toPass({ timeout: 15000 })
        await dialog.getByRole('button', { name: 'Save', exact: true }).click()
        await page.getByLabel('Environment', { exact: true }).click()
        await page.getByRole('option', { name: 'Owned API fixture', exact: true }).click()
        const review = page.getByRole('button', { name: 'Review native source', exact: true })
        await expect(review).toBeEnabled({ timeout: 30000 })
        await review.click()
        const start = page.getByRole('button', { name: 'Start reviewed native run', exact: true })
        await expect(start).toBeVisible()
        await expect(start).toBeDisabled()
        await page.getByRole('checkbox', { name: /Allow these reviewed tests to change data/ }).check()
        await expect(start).toBeDisabled()
        expect(hits).toEqual([])
        expect(denied).toBe(0)
        expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(0)
        const fill = async () => {
          for (const [field, value] of [
            ['BEARER_TEST token', token],
            ['BASIC_TEST username', username],
            ['BASIC_TEST password', password],
          ]) {
            const input = page.getByLabel(field, { exact: true })
            await expect(input).toHaveAttribute('type', 'password')
            await input.fill(value)
          }
        }
        await fill()
        await page.getByRole('button', { name: 'Approve API clients for this exact run' }).click()
        await expect(start).toBeEnabled()
        await page.getByRole('button', { name: 'Discard API identity approval' }).click()
        await expect(start).toBeDisabled()
        for (const field of ['BEARER_TEST token', 'BASIC_TEST username', 'BASIC_TEST password'])
          await expect(page.getByLabel(field, { exact: true })).toHaveValue('')
        await fill()
        await page.getByRole('button', { name: 'Approve API clients for this exact run' }).click()
        await expect(start).toBeEnabled()
        const retained = await prisma.engineNativeArtifact.findFirstOrThrow({ where: { targetProjectId } })
        expect(retained.engine).toBe(engine.toLowerCase())
        noPrivate(retained)
        await start.click()
        await expect(page).toHaveURL(/\/test-runs\/(?!create)[^/]+/)
        await expect
          .poll(async () => (await prisma.testRun.findFirst({ where: { targetProjectId } }))?.status, {
            timeout: 180000,
          })
          .toBe('COMPLETED')
        const run = await prisma.testRun.findFirstOrThrow({
          where: { targetProjectId },
          include: { reports: true, engineNativeQualification: true },
        })
        expect(run.result, 'Owned API run must pass all reviewed assertions.').toBe('PASSED')
        const receipt = run.engineNativeQualification!
        expect(receipt.artifactHash).toBe(retained.artifactHash)
        expect(receipt.apiClientIdentityApprovalHash).toMatch(/^sha256:[a-f0-9]{64}$/)
        expect(JSON.parse(receipt.closureJson!).runtimeBrowserCleanup).toBe('CLOSE_ACKNOWLEDGED')
        expect(hits).toEqual(['bearer', 'basic'])
        expect(denied).toBe(0)
        expect(run.reports).toHaveLength(1)
        noPrivate(run)
        expect(await readLatestNativeQualification(prisma, targetProjectId, authored.id)).toMatchObject({
          status: 'COMPLETED',
        })
        await page.reload()
        await expect(page.getByText('Private reviewed API run', { exact: true })).toBeVisible()
        await expect(page.getByText(/Private API client identity approval: verified/)).toBeVisible()
        await expect(page.getByRole('link', { name: /Download.*CI package/ })).toHaveCount(0)
        await verifyProtectedNativeCiExport({
          page,
          artifactHash: receipt.artifactHash,
          artifactJson: retained.artifactJson,
          engine: engine.toLowerCase() as 'playwright' | 'selenium',
          target: target.endsWith('/') ? target : target + '/',
          privateValues,
          resolveAlias: alias =>
            alias.endsWith('_BEARER_TEST_TOKEN')
              ? token
              : alias.endsWith('_BASIC_TEST_USERNAME')
                ? username
                : alias.endsWith('_BASIC_TEST_PASSWORD')
                  ? password
                  : undefined,
        })
        await page.goto('/reports/' + run.reports[0].id + '?project=' + targetProjectId)
        await expect(page.getByText('Reviewed owned API credentials', { exact: true })).toBeVisible()
        expect(
          await prisma.reportStep.count({
            where: { status: 'PASSED', reportScenario: { reportFeature: { reportId: run.reports[0].id } } },
          }),
        ).toBe(actions.length)
      } finally {
        owned.closeAllConnections()
        if (owned.listening) await new Promise<void>(resolve => owned.close(() => resolve()))
      }
    },
  )
