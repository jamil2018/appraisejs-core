import { nativeAdvancedActionDefinitions } from '../src/lib/engine-native/native-action-catalog'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { parse as parseYaml } from 'yaml'
import { parsePlaywrightNativeResult } from '../src/lib/engine-native/playwright-result'
import { parseSeleniumNativeResult } from '../src/lib/engine-native/selenium-result'
import prisma from '../src/config/db-config'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'
import { ensureBuiltInStepDefinitionReadiness } from '../src/services/step-definition/built-in-readiness-service'
import { createTestCaseFromInputInTransaction } from '../src/services/test-case/test-case-service'
import { builtInStepDefinitions, computeStepReferenceHash } from '../packages/cucumber-runtime/src/step-definitions'

const throughChat = process.env.APPRAISE_E2E_NATIVE_CHAT_RUN === '1'
const independentHttps = process.env.APPRAISE_E2E_NATIVE_HTTPS_TARGET === '1'
const fullActionParity = process.env.APPRAISE_E2E_NATIVE_FULL_ACTION_PARITY === '1'
const advanced = process.env.APPRAISE_E2E_NATIVE_ADVANCED === '1'
const fileProof = process.env.APPRAISE_E2E_NATIVE_FILE === '1'
const independentReviewed = independentHttps || fullActionParity || advanced || fileProof
const fixtureContents = 'synthetic upload receipt 42'
const independentMutation = process.env.APPRAISE_E2E_NATIVE_INDEPENDENT_MUTATION === '1'
const fixtureUrl = (independentHttps ? 'https' : 'http') + '://127.0.0.1:43217'
for (const engine of ['PLAYWRIGHT', 'SELENIUM'] as const) {
  test(
    'review and run retained native ' + engine + ' source from ' + (throughChat ? 'Chat' : 'ordinary Create Run UI'),
    async ({ page, context, baseURL }) => {
      test.setTimeout(advanced || fileProof ? 360000 : 240000)
      if (
        !process.env.APPRAISE_E2E_CHAT_JOURNEY_DB ||
        process.env.DATABASE_URL !== 'file:' + process.env.APPRAISE_E2E_CHAT_JOURNEY_DB
      )
        throw Error('Require disposable test database.')
      const targetProjectId = randomUUID()
      // Selenium classifies viewport changes as requiring explicit activation.
      const requiresChanges = independentMutation || fileProof || (advanced && engine === 'SELENIUM')
      let writes = 0
      let wrongVisual = false
      let probeMutation = false
      const respond: import('node:http').RequestListener = (request, response) => {
        if (fileProof && request.url === '/forbidden' && request.method === 'POST') {
          writes += 1
          response.writeHead(200)
          return response.end('unexpected')
        }
        if ((advanced || fileProof) && request.url === '/api/order') {
          response.writeHead(200, {
            'Content-Type': 'application/json',
            ...(fileProof ? { 'Content-Disposition': 'attachment; filename="order.json"' } : {}),
          })
          return response.end(JSON.stringify({ total: fileProof && wrongVisual ? 43 : 42 }))
        }
        response.writeHead(200, { 'Content-Type': 'text/html' })
        if (advanced || fileProof)
          return response.end(
            '<!doctype html><html lang="en"><head><title>Native checkout</title><style>body{background:#fff;color:#000}#picture{width:32px;height:24px;background:' +
              (wrongVisual ? 'rgb(100,0,0)' : 'rgb(20,40,60)') +
              '}</style></head><body><main><div id="picture"></div><button id="audit" style="background:white;color:black;font:16px Arial;border:1px solid black">Checkout</button><a id="download" href="/api/order" download>Order JSON</a></main>' +
              (probeMutation ? "<script>fetch('/forbidden',{method:'POST'})</script>" : '') +
              '</body></html>',
          )
        if (independentMutation && request.method === 'POST' && request.url === '/checkout') {
          writes += 1
          request.resume()
          return response.end(
            '<!doctype html><title>Native checkout confirmed</title><h1>Native checkout confirmed</h1>' +
              (fullActionParity
                ? `<input id="test-file" type="file" onchange="this.files[0].text().then(t=>document.getElementById('file-content').textContent=t)"><p id="file-content"></p>`
                : ''),
          )
        }
        response.end(
          '<!doctype html><title>Native checkout</title><h1>Native checkout</h1>' +
            (independentMutation
              ? '<form method="POST" action="/checkout" onsubmit="event.preventDefault(); setTimeout(() => this.submit(), 300)"><button id="add">Add to cart</button></form>'
              : ''),
        )
      }
      const site = independentHttps
        ? createHttpsServer(
            {
              key: readFileSync(process.env.APPRAISE_E2E_TLS_KEY!),
              cert: readFileSync(process.env.APPRAISE_E2E_TLS_CERT!),
            },
            respond,
          )
        : createServer(respond)
      try {
        await new Promise<void>(resolve => site.listen(43217, '127.0.0.1', resolve))
        await ensureBuiltInStepDefinitionReadiness(prisma)
        await createTargetProjectFixture(prisma, {
          id: targetProjectId,
          kind: 'REMOTE_BLACK_BOX',
          canonicalIdentity: 'native-run-ui:' + targetProjectId,
          fingerprint: 'native:' + targetProjectId,
          displayName: 'Native ' + engine + ' UI fixture',
          automationFramework: engine,
        })
        await prisma.environment.create({
          data: { targetProjectId, name: 'Owned checkout', baseUrl: fixtureUrl },
        })
        const testModule = await prisma.module.create({ data: { targetProjectId, name: 'Checkout' } })
        const suite = await prisma.testSuite.create({
          data: { targetProjectId, moduleId: testModule.id, name: 'Native checkout suite' },
        })
        const locator = independentMutation
          ? await prisma.locator.create({ data: { targetProjectId, name: 'Add to cart', value: '#add' } })
          : undefined
        const parityFile = fullActionParity
          ? await prisma.locator.create({ data: { targetProjectId, name: 'Synthetic test file', value: '#test-file' } })
          : undefined
        const parityResult = fullActionParity
          ? await prisma.locator.create({
              data: { targetProjectId, name: 'Synthetic file result', value: '#file-content' },
            })
          : undefined
        let fixtureReference: string | undefined
        if (fullActionParity) {
          await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
          await page.goto('/projects?project=' + targetProjectId)
          const registered = await page.evaluate(
            async ({ targetProjectId, fixtureContents }) => {
              const params = new URLSearchParams({ project: targetProjectId, name: 'owned-fixture.txt' })
              const response = await fetch('/api/authoring/native-fixture?' + params, {
                method: 'POST',
                headers: { 'Content-Type': 'application/octet-stream' },
                body: fixtureContents,
              })
              return { status: response.status, payload: await response.json() }
            },
            { targetProjectId, fixtureContents },
          )
          expect(registered.status, JSON.stringify(registered.payload)).toBe(200)
          fixtureReference = registered.payload.reference
          expect(fixtureReference).toMatch(/^fixture:owned-fixture\.txt:sha256:[a-f0-9]{64}$/)
          expect(await prisma.engineNativeFixture.count({ where: { targetProjectId } })).toBe(1)
        }
        const advancedSteps: {
          order: number
          label: string
          gherkinStep: string
          icon: 'VALIDATION'
          parameters: []
          invocation: ReturnType<typeof invocation>
        }[] = []
        const add = (id: string, inputs: Record<string, string | number | boolean>) =>
          advancedSteps.push({
            order: 3 + advancedSteps.length,
            label: id,
            gherkinStep: 'When ' + id,
            icon: 'VALIDATION',
            parameters: [],
            invocation: invocation(id, inputs),
          })
        if (advanced) {
          await context.addCookies([{ name: 'appraise-active-project', value: targetProjectId, url: baseURL! }])
          await page.goto('/projects?project=' + targetProjectId)
          const registered = await page.evaluate(async targetProjectId => {
            const bytes = Uint8Array.from(
              atob(
                'iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAYAAACbU/80AAAAPklEQVR4AcXBAQEAIAyAME4GQxjC/rV8DLY5931CEpOYxCQmMYlJTGISk5jEJCYxiUlMYhKTmMQkJjGJSWwB4XoBp3i4kv8AAAAASUVORK5CYII=',
              ),
              c => c.charCodeAt(0),
            )
            const params = new URLSearchParams({ project: targetProjectId, name: 'baseline.png' })
            const result = await fetch('/api/authoring/native-fixture?' + params, {
              method: 'POST',
              headers: { 'Content-Type': 'application/octet-stream' },
              body: bytes,
            })
            return { status: result.status, payload: await result.json() }
          }, targetProjectId)
          expect(registered.status, JSON.stringify(registered.payload)).toBe(200)
          const picture = await prisma.locator.create({ data: { targetProjectId, name: 'Picture', value: '#picture' } })
          const audit = await prisma.locator.create({ data: { targetProjectId, name: 'Audit', value: '#audit' } })
          add('api.request.get', { path: '/api/order', headersJson: '{}', queryJson: '{}', responseName: 'order' })
          add('api.response.assert.json.equals', { responseName: 'order', pointer: '/total', expectedJson: '43' })
          add('browser.accessibility.scan', { elementName: audit.id, scanVariable: 'audit' })
          add('browser.accessibility.assert.scan', { scanVariable: 'audit', maxViolations: 0, maxIncomplete: 1000 })
          add('browser.viewport.set', { width: 800, height: 600 })
          add('browser.visual.capture.stable', {
            elementName: picture.id,
            variableName: 'picture',
            viewportWidth: 800,
            viewportHeight: 600,
            settleMs: 200,
          })
          add('browser.visual.compare.baseline', {
            variableName: 'picture',
            baselineRef: registered.payload.reference,
            comparisonVariable: 'comparison',
            diffVariable: 'diff',
            channelTolerance: 0,
          })
          add('browser.visual.assert.comparison', { comparisonVariable: 'comparison', maxDiffRatio: 0 })
        }
        if (fileProof) {
          const download = await prisma.locator.create({
            data: { targetProjectId, name: 'Order JSON download', value: '#download' },
          })
          add('browser.downloads.click.and.store.download', { elementName: download.id, variableName: 'order' })
          add('artifact.file.assert.json.equals', { variableName: 'order', pointer: '/total', expectedJson: '42' })
        }
        function invocation(id: string, inputs: Record<string, string | number | boolean>) {
          const definition = [...builtInStepDefinitions, ...nativeAdvancedActionDefinitions].find(
            d => d.identity.id === id,
          )!
          return {
            step: { id, version: definition.identity.version, definitionHash: computeStepReferenceHash(definition) },
            inputs,
          }
        }
        const authored = await prisma.$transaction(tx =>
          createTestCaseFromInputInTransaction(
            tx,
            {
              title: 'Checkout native title',
              description: 'Owned anonymous fixture',
              testSuiteIds: [],
              steps: [
                {
                  order: 1,
                  label: 'Open checkout',
                  gherkinStep: 'Given checkout is open',
                  icon: 'NAVIGATION',
                  parameters: [],
                  invocation: invocation('browser.navigation.goto', { url: '/' }),
                },
                ...(locator
                  ? [
                      {
                        order: 2,
                        label: 'Add to cart',
                        gherkinStep: 'When Add to cart is clicked',
                        icon: 'MOUSE' as const,
                        parameters: [],
                        invocation: invocation('browser.mouse.click', { target: locator.id }),
                      },
                    ]
                  : []),
                {
                  order: locator ? 3 : 2,
                  label: 'Check title',
                  gherkinStep: 'Then checkout title is Native checkout',
                  icon: 'VALIDATION',
                  parameters: [],
                  invocation: invocation('browser.browser.assertion.assert.page.title', {
                    expected: locator ? 'Native checkout confirmed' : 'Native checkout',
                  }),
                },
                ...advancedSteps,
                ...(fullActionParity && parityFile && parityResult && fixtureReference
                  ? [
                      {
                        order: 4,
                        label: 'Upload bound synthetic fixture',
                        gherkinStep: 'When the user uploads an explicitly bound fixture',
                        icon: 'MOUSE' as const,
                        parameters: [],
                        invocation: invocation('browser.forms.upload.file', {
                          elementName: parityFile.id,
                          filePath: fixtureReference,
                        }),
                      },
                      {
                        order: 5,
                        label: 'Check exact fixture bytes',
                        gherkinStep: 'Then the file contents are correct',
                        icon: 'VALIDATION' as const,
                        parameters: [],
                        invocation: invocation('browser.assertions.text', {
                          target: parityResult.id,
                          text: fixtureContents,
                        }),
                      },
                      {
                        order: 6,
                        label: 'Check exact URL',
                        gherkinStep: 'Then the complete URL is correct',
                        icon: 'VALIDATION' as const,
                        parameters: [],
                        invocation: invocation('browser.browser.assertion.assert.full.url', {
                          expected: fixtureUrl + '/checkout',
                        }),
                      },
                      {
                        order: 7,
                        label: 'Create synthetic variable',
                        gherkinStep: 'When the user generates a synthetic given name',
                        icon: 'DEBUG' as const,
                        parameters: [],
                        invocation: invocation('browser.random.data.generate.random.first.name.and.save.in.variable', {
                          variableName: 'syntheticName',
                        }),
                      },
                      {
                        order: 8,
                        label: 'Log synthetic variable',
                        gherkinStep: 'When the user logs a synthetic variable',
                        icon: 'DEBUG' as const,
                        parameters: [],
                        invocation: invocation('browser.data.diagnostics.log.stored.variable', {
                          variableName: 'syntheticName',
                        }),
                      },
                    ]
                  : []),
                ...(process.env.APPRAISE_E2E_NATIVE_CUSTODY === '1'
                  ? [
                      {
                        order: 3,
                        label: 'Capture owned screenshot',
                        gherkinStep: 'When the user captures a full page screenshot in variable "evidence"',
                        icon: 'DEBUG' as const,
                        parameters: [],
                        invocation: invocation('browser.data.diagnostics.capture.page.screenshot', {
                          variableName: 'evidence',
                        }),
                      },
                    ]
                  : []),
              ],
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
        if (advanced) {
          // Exercise the ordinary user authoring controls against actual published
          // native-only Action definitions, not only the scenario-seeding service.
          await page.goto('/test-cases/modify/' + authored.id + '?project=' + targetProjectId)
          await page.getByRole('button', { name: /Continue/ }).click()
          await page.getByRole('tab', { name: 'Linear' }).click()
          // JSON and variable inputs redact the sentence. Find the exact bound Action instead.
          const editor = page.getByRole('region', { name: 'Linear step editor' })
          async function editAction(signature: RegExp) {
            const binding = page.getByRole('region', { name: 'Action function' }).filter({
              has: page.locator(':scope > code').filter({ hasText: signature }),
            })
            const row = editor.getByRole('button', { name: 'Edit', exact: true }).locator('..').filter({ has: binding })
            await expect(row.getByText('Hidden value', { exact: true }).first()).toBeVisible()
            await row.getByRole('button', { name: 'Edit', exact: true }).click()
          }
          await editAction(/^api\.response\.assert\.json\.equals\(/)
          await expect(page.getByRole('dialog', { name: 'Configure step parameters' })).toBeVisible()
          await page.getByLabel('expectedJson', { exact: true }).fill('42')
          await page.getByRole('button', { name: 'Save step' }).click()
          await editAction(/^browser\.visual\.compare\.baseline\(/)
          await page.getByLabel('baselineRef', { exact: true }).setInputFiles({
            name: 'reviewed-baseline.png',
            mimeType: 'image/png',
            buffer: Buffer.from(
              'iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAYAAACbU/80AAAAPklEQVR4AcXBAQEAIAyAME4GQxjC/rV8DLY5931CEpOYxCQmMYlJTGISk5jEJCYxiUlMYhKTmMQkJjGJSWwB4XoBp3i4kv8AAAAASUVORK5CYII=',
              'base64',
            ),
          })
          await page.getByRole('button', { name: 'Bind selected fixture' }).click()
          await expect(page.getByRole('status').filter({ hasText: 'Bound fixture:' })).toContainText(
            'fixture:reviewed-baseline.png:',
          )
          await page.getByRole('button', { name: 'Save step' }).click()
          await page.getByRole('button', { name: 'Save test scenario' }).click()
          await expect.poll(() => new URL(page.url()).pathname).toBe('/test-cases')
          const saved = await prisma.testCase.findUniqueOrThrow({
            where: { id: authored.id },
            include: { steps: true },
          })
          const invocations = saved.steps.map(s => JSON.parse(s.invocationJson))
          expect(invocations.find(i => i.step.id === 'api.response.assert.json.equals').inputs.expectedJson).toBe('42')
          expect(invocations.find(i => i.step.id === 'browser.visual.compare.baseline').inputs.baselineRef).toMatch(
            /^fixture:reviewed-baseline\.png:sha256:[a-f0-9]{64}$/,
          )
        }
        let runName = 'Native reviewed run'
        if (throughChat) {
          await page.goto('/conversations/new?project=' + targetProjectId)
          const composer = page.getByRole('textbox', { name: 'Message the assistant' })
          await composer.fill('Run suite "Native checkout suite" on "Owned checkout"')
          await composer.press('Enter')
          const offer = page.getByRole('region', { name: 'Run saved tests' })
          await expect(offer.getByText('Checkout native title', { exact: true })).toBeVisible({ timeout: 60000 })
          expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(0)
          await offer.getByRole('button', { name: 'Review native source', exact: true }).click()
          const source = offer.getByRole('region', { name: 'Reviewed native source' })
          await expect(source.getByText('Native ' + engine.toLowerCase() + ' source')).toBeVisible()
          await expect(source.getByText('actions.cjs', { exact: true })).toBeVisible()
          expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(0)
          const retained = await prisma.engineNativeArtifact.findFirstOrThrow({ where: { targetProjectId } })
          expect(retained.engine).toBe(engine.toLowerCase())
          await source.getByText('actions.cjs', { exact: true }).click()
          const actionSource = JSON.parse(retained.artifactJson).files.find(
            (file: { path: string }) => file.path === 'actions.cjs',
          )
          expect(
            await source.getByText('actions.cjs', { exact: true }).locator('..').locator('pre').textContent(),
          ).toBe(actionSource.source)
          if (independentReviewed) {
            await expect(source.getByText('Reviewed target:', { exact: false })).toContainText(fixtureUrl)
            const allow = source.getByRole('checkbox', { name: /Allow these reviewed tests to change data/ })
            if (requiresChanges) {
              await expect(offer.getByRole('button', { name: 'Start reviewed native run', exact: true })).toBeDisabled()
              await allow.check()
            }
            await expect(offer.getByRole('button', { name: 'Start reviewed native run', exact: true })).toBeEnabled({
              timeout: 15000,
            })
            const env = await prisma.environment.findFirstOrThrow({ where: { targetProjectId } })
            await prisma.environment.update({ where: { id: env.id }, data: { scopeVersion: { increment: 1 } } })
            await expect(offer.getByRole('button', { name: 'Start reviewed native run', exact: true })).toBeEnabled({
              timeout: 15000,
            })
            await offer.getByRole('button', { name: 'Start reviewed native run', exact: true }).click()
            await expect(offer.getByRole('button', { name: 'Review native source', exact: true })).toBeVisible({
              timeout: 60000,
            })
            expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(0)
            expect(writes).toBe(0)
            await offer.getByRole('button', { name: 'Review native source', exact: true }).click()
            await expect(source).toBeVisible()
            if (requiresChanges) {
              await expect(allow).not.toBeChecked()
              await allow.check()
            }
          }
          await offer.getByRole('button', { name: 'Start reviewed native run', exact: true }).click()
          await expect(page.getByRole('region', { name: 'Saved test run' })).toBeVisible({ timeout: 60000 })
          runName = 'Native checkout suite'
        } else {
          await page.goto('/test-runs/create?project=' + targetProjectId)
          await page.getByLabel('Name', { exact: true }).fill('Native reviewed run')
          await page.getByRole('radio', { name: 'By Test Suites' }).click()
          await page.getByRole('button', { name: 'Select test suite(s)' }).click()
          const dialog = page.getByRole('dialog', { name: 'Select Test Suites' })
          const box = dialog.getByRole('checkbox', { name: 'Select suite Native checkout suite', exact: true })
          await expect(() => box.check({ timeout: 2000 })).toPass({ timeout: 15000 })
          await dialog.getByRole('button', { name: 'Save', exact: true }).click()
          await page.getByLabel('Environment', { exact: true }).click()
          await page.getByRole('option', { name: 'Owned checkout', exact: true }).click()
          const reviewButton = page.getByRole('button', { name: 'Review native source', exact: true })
          await expect(reviewButton, (await page.locator('main').innerText()).slice(0, 1800)).toBeEnabled({
            timeout: 30000,
          })
          await reviewButton.click()
          await expect(page.getByRole('button', { name: 'Start reviewed native run', exact: true })).toBeVisible({
            timeout: 60000,
          })
          await expect(page.getByText(new RegExp(engine.toLowerCase() + ' · 1 scenarios'))).toBeVisible()
          await expect(page.getByText('Download exact source', { exact: true })).toBeVisible()
          expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(0)
          const retained = await prisma.engineNativeArtifact.findFirstOrThrow({ where: { targetProjectId } })
          expect(retained.engine).toBe(engine.toLowerCase())
          if (independentReviewed) {
            await expect(page.getByText('Reviewed target:', { exact: false })).toContainText(fixtureUrl)
            if (requiresChanges) {
              await expect(page.getByRole('button', { name: 'Start reviewed native run', exact: true })).toBeDisabled()
              expect(writes).toBe(0)
              await page.getByRole('checkbox', { name: /Allow these reviewed tests to change data/ }).check()
            }
            await expect(page.getByRole('button', { name: 'Start reviewed native run', exact: true })).toBeEnabled({
              timeout: 15000,
            })
            const env = await prisma.environment.findFirstOrThrow({ where: { targetProjectId } })
            await prisma.environment.update({ where: { id: env.id }, data: { scopeVersion: { increment: 1 } } })
            await expect(page.getByRole('button', { name: 'Start reviewed native run', exact: true })).toBeEnabled({
              timeout: 15000,
            })
            await page.getByRole('button', { name: 'Start reviewed native run', exact: true }).click()
            await expect(page.getByRole('button', { name: 'Review native source', exact: true })).toBeVisible({
              timeout: 60000,
            })
            expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(0)
            await page.getByRole('button', { name: 'Review native source', exact: true }).click()
            await expect(page.getByRole('button', { name: 'Start reviewed native run', exact: true })).toBeVisible({
              timeout: 60000,
            })
            expect(await prisma.engineNativeArtifact.count({ where: { targetProjectId } })).toBe(1)
            expect(writes).toBe(0)
            if (requiresChanges) {
              await expect(
                page.getByRole('checkbox', { name: /Allow these reviewed tests to change data/ }),
              ).not.toBeChecked()
              await page.getByRole('checkbox', { name: /Allow these reviewed tests to change data/ }).check()
            }
          }
          await page.getByRole('button', { name: 'Start reviewed native run', exact: true }).click()
          await expect(page).toHaveURL(/\/test-runs\/(?!create)[^/]+/)
        }
        const retained = await prisma.engineNativeArtifact.findFirstOrThrow({ where: { targetProjectId } })
        await expect
          .poll(async () => (await prisma.testRun.findFirst({ where: { targetProjectId } }))?.status, {
            timeout: 180000,
          })
          .toBe('COMPLETED')
        const completed = await prisma.testRun.findFirstOrThrow({
          where: { targetProjectId },
          include: { engineNativeQualification: true },
        })
        expect(
          completed.result,
          JSON.stringify({
            writes,
            status: completed.engineNativeQualification?.status,
            error: completed.engineNativeQualification?.errorMessage,
            result: completed.engineNativeQualification?.resultJson?.slice(0, 1800),
          }),
        ).toBe('PASSED')
        const run = await prisma.testRun.findFirstOrThrow({
          where: { targetProjectId },
          include: { reports: true, engineNativeQualification: true },
        })
        expect(run.reports).toHaveLength(1)
        expect(run.engineNativeQualification?.artifactHash).toBe(retained.artifactHash)
        if (independentReviewed) {
          expect(run.engineNativeQualification?.policyScope).toBe('portable-independent-reviewed-target-v1')
          expect(JSON.parse(run.engineNativeQualification!.targetReviewJson!).baseUrl).toBe(fixtureUrl + '/')
          expect(run.engineNativeQualification?.targetReviewHash).toMatch(/^sha256:/)
          if (requiresChanges) {
            expect(JSON.parse(run.engineNativeQualification!.targetReviewJson!).allowDataChanges).toBe(true)
            expect(writes).toBe(independentMutation ? 1 : 0)
          }
        } else if (process.env.APPRAISE_ENGINE_NATIVE_MANAGED_POLICY === '1') {
          expect(run.engineNativeQualification?.policyScope).toBe(
            engine === 'PLAYWRIGHT' ? 'http-loopback-origin-method-v1' : 'http-loopback-get-head-v1',
          )
        }
        const captured =
          process.env.APPRAISE_E2E_NATIVE_CUSTODY === '1'
            ? await prisma.engineNativeRunArtifact.findMany({
                where: { qualificationReceiptId: run.engineNativeQualification!.id },
              })
            : []
        if (process.env.APPRAISE_E2E_NATIVE_CUSTODY === '1') {
          expect(captured).toHaveLength(1)
          expect(captured[0].kind).toBe('screenshot')
          expect(captured[0].size).toBeGreaterThan(24)
          expect(run.engineNativeQualification?.artifactManifestHash).toMatch(/^sha256:/)
          const step = await prisma.reportStep.findUniqueOrThrow({ where: { id: captured[0].reportStepId! } })
          expect(step.matchLocation).toBe('native:' + captured[0].stepId)
          const png = Buffer.from(captured[0].bytes)
          expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        }
        expect(await prisma.engineNativeArtifact.count({ where: { targetProjectId } })).toBe(1)
        expect(await prisma.runtimeCapsule.count({ where: { testRunId: run.id } })).toBe(0)
        if (throughChat) {
          const card = page.getByRole('region', { name: 'Saved test run' })
          await expect(card.getByText('Passed', { exact: true })).toBeVisible({ timeout: 60000 })
          await page.reload()
          await expect(
            page.getByRole('region', { name: 'Saved test run' }).getByText('Passed', { exact: true }),
          ).toBeVisible()
          expect(await prisma.testRun.count({ where: { targetProjectId } })).toBe(1)
          await page.goto('/test-runs/' + run.id + '?project=' + targetProjectId)
        } else await page.reload()
        await expect(page.getByText(runName, { exact: true })).toBeVisible()
        await expect(page.getByText(new RegExp('Native ' + engine.toLowerCase() + ' ·'))).toBeVisible()
        if (captured.length) {
          const section = page.getByRole('region', { name: 'Verified native artifacts' })
          const link = section.getByRole('link', { name: 'View ' + captured[0].fileName })
          await expect(link).toBeVisible()
          const href = await link.getAttribute('href')
          const file = await page.request.get(href!)
          expect(file.ok()).toBe(true)
          expect(file.headers()['content-type']).toContain('image/png')
          expect(await file.body()).toEqual(Buffer.from(captured[0].bytes))
        }
        if (advanced) {
          for (const [name, label] of [
            ['browser.visual.compare.baseline', 'Native visual comparison metric'],
            ['browser.accessibility.scan', 'Native accessibility scan metric'],
          ]) {
            const metric = await prisma.reportStep.findFirstOrThrow({
              where: { name, reportScenario: { reportFeature: { reportId: run.reports[0].id } } },
            })
            expect(metric.nativeAdvancedMetricJson).not.toBeNull()
            await page.goto('/reports/' + run.reports[0].id + '?project=' + targetProjectId + '&step=' + metric.id)
            await expect(page.getByLabel(label)).toBeVisible()
            await page.reload()
            await expect(page.getByLabel(label)).toBeVisible()
          }
          await page.goto('/test-runs/' + run.id + '?project=' + targetProjectId)
        }
        if (fileProof) {
          const artifacts = await prisma.engineNativeRunArtifact.findMany({
            where: { qualificationReceiptId: run.engineNativeQualification!.id },
          })
          expect(artifacts).toHaveLength(1)
          expect(artifacts[0].kind).toBe('download')
          expect(Buffer.from(artifacts[0].bytes).toString()).toBe('{"total":42}')
          const link = page
            .getByRole('region', { name: 'Verified native artifacts' })
            .getByRole('link', { name: 'Download order.json' })
          await expect(link).toBeVisible()
          await page.reload()
          await expect(link).toBeVisible()
        }
        if (process.env.APPRAISE_E2E_NATIVE_RETAINED_RUN_UI === '1') {
          const section = page.getByRole('region', { name: 'Native source' })
          await expect(section.getByText(/retained, not regenerated/)).toBeVisible()
          const downloadLink = section.getByRole('link', { name: 'Download exact native source' })
          const href = await downloadLink.getAttribute('href')
          expect(href).toBeTruthy()
          const response = await page.request.get(href!)
          expect(response.ok()).toBe(true)
          const dir = await mkdtemp(join(tmpdir(), 'native-run-download-'))
          try {
            const zip = join(dir, 'source.zip')
            await writeFile(zip, await response.body())
            const artifact = JSON.parse(retained.artifactJson)
            for (const f of artifact.files) {
              expect(execFileSync('unzip', ['-p', zip, f.path])).toEqual(Buffer.from(f.source))
            }
            const raw = await page.request.get(
              '/api/test-runs/' + run.runId + '/download?targetProjectId=' + targetProjectId,
            )
            expect(raw.ok()).toBe(true)
            await writeFile(zip, await raw.body())
            expect(execFileSync('unzip', ['-p', zip, engine.toLowerCase() + '-native-report.json']).toString()).toEqual(
              run.engineNativeQualification!.reportText,
            )
            if (captured.length) {
              const manifest = JSON.parse(
                execFileSync('unzip', ['-p', zip, 'native-artifacts/manifest.json']).toString(),
              )
              expect(manifest).toMatchObject([{ artifactId: captured[0].artifactId, sha256: captured[0].sha256 }])
              expect(
                execFileSync('unzip', [
                  '-p',
                  zip,
                  'native-artifacts/' + captured[0].artifactId + '/' + captured[0].fileName,
                ]),
              ).toEqual(Buffer.from(captured[0].bytes))
            }
          } finally {
            await rm(dir, { recursive: true, force: true })
          }
        }
        if (process.env.APPRAISE_E2E_NATIVE_CI === '1') {
          await page.goto('/collaboration/export-ci?project=' + targetProjectId)
          await page
            .getByRole('region', { name: 'Reviewed native CI packages' })
            .getByRole('link', { name: 'Review source and CI package' })
            .click()
          const link = page.getByRole('link', { name: 'Download exact native CI package' })
          const response = await page.request.get((await link.getAttribute('href'))!)
          expect(response.ok()).toBe(true)
          const dir = await mkdtemp(join(tmpdir(), 'native-ci-download-'))
          try {
            const archive = join(dir, 'ci.zip')
            await writeFile(archive, await response.body())
            execFileSync('unzip', ['-q', archive, '-d', dir])
            const artifact = JSON.parse(retained.artifactJson)
            const id = 'native-' + engine.toLowerCase() + '-' + retained.artifactHash.slice(7)
            const packageDir = join(dir, 'appraise-tests', id)
            const manifest = '.github/appraise-source/' + id + '.sha256'
            const workflow = parseYaml(await readFile(join(dir, '.github/workflows/appraise-' + id + '.yml'), 'utf8'))
            expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch'])
            expect(workflow.permissions).toEqual({ contents: 'read' })
            expect(workflow.jobs['native-tests'].env.APPRAISE_BASE_URL).toBe('${{ inputs.base_url }}')
            const guard = workflow.jobs['native-tests'].steps.find(
              (step: { name?: string }) => step.name === 'Require explicit data-changing execution approval',
            )
            if (requiresChanges) {
              expect(workflow.on.workflow_dispatch.inputs.allow_data_changes).toMatchObject({
                type: 'boolean',
                default: false,
              })
              expect(workflow.jobs['native-tests'].env.APPRAISE_ALLOW_CHANGES).toBe('${{ inputs.allow_data_changes }}')
              expect(guard.run).toBe('test "$APPRAISE_ALLOW_CHANGES" = true')
              expect(() =>
                execFileSync('bash', ['-c', guard.run], {
                  env: { ...process.env, APPRAISE_ALLOW_CHANGES: 'false' },
                  stdio: 'pipe',
                }),
              ).toThrow()
              expect(writes).toBe(independentMutation ? 1 : 0)
              execFileSync('bash', ['-c', guard.run], { env: { ...process.env, APPRAISE_ALLOW_CHANGES: 'true' } })
            } else {
              expect(workflow.jobs['native-tests'].env.APPRAISE_ALLOW_CHANGES).toBe('false')
              expect(guard).toBeUndefined()
            }

            for (const f of artifact.files)
              expect(await readFile(join(packageDir, f.path))).toEqual(Buffer.from(f.source))
            execFileSync('sha256sum', ['--check', '--strict', manifest], { cwd: dir })
            const actions = join(packageDir, 'actions.cjs')
            const bytes = await readFile(actions)
            await writeFile(actions, Buffer.concat([bytes, Buffer.from('\n// local edit')]))
            expect(() =>
              execFileSync('sha256sum', ['--check', '--strict', manifest], { cwd: dir, stdio: 'pipe' }),
            ).toThrow()
            await writeFile(actions, bytes)
            execFileSync('sha256sum', ['--check', '--strict', manifest], { cwd: dir })
            const env: NodeJS.ProcessEnv = {
              ...process.env,
              APPRAISE_BASE_URL: fixtureUrl,
              APPRAISE_ALLOW_CHANGES: requiresChanges ? 'true' : 'false',
              NODE_PATH: '',
              NODE_OPTIONS: '',
            }
            delete env.APPRAISE_NATIVE_POLICY
            execFileSync('npm', ['ci', '--ignore-scripts'], { cwd: packageDir, env, timeout: 120000, stdio: 'pipe' })
            // The owned fixture HTTP server is in this test process; do not
            // block its event loop while an external native browser requests it.
            const output = await promisify(execFile)('npm', ['test', '--silent'], {
              cwd: packageDir,
              env,
              timeout: 120000,
              encoding: 'utf8',
            })
              .then(value => value.stdout)
              .catch(error => {
                console.error(
                  'Owned native CI command failed:',
                  String(error.stdout ?? '').slice(0, 3000),
                  String(error.stderr ?? '').slice(0, 3000),
                )
                throw error
              })
            const expectedCases = artifact.cases.map((c: { caseId: string }) => ({
              caseId: c.caseId,
              stepIds: artifact.stepMappings
                .filter((s: { caseId: string }) => s.caseId === c.caseId)
                .map((s: { stepId: string }) => s.stepId),
            }))
            const result =
              engine === 'PLAYWRIGHT'
                ? parsePlaywrightNativeResult({
                    reportText: await readFile(join(packageDir, 'test-results/report.json'), 'utf8'),
                    exitCode: 0,
                    expectedCases,
                  })
                : parseSeleniumNativeResult({ reportText: output, exitCode: 0, expectedCases })
            expect(result.cases).toHaveLength(1)
            expect(result.cases[0].status).toBe('passed')
            expect(result.cases[0].steps.map(step => step.status)).toEqual(
              Array.from(
                { length: advanced ? 10 : fileProof ? 4 : fullActionParity ? 8 : independentMutation ? 3 : 2 },
                () => 'passed',
              ),
            )
            if (advanced || fileProof) {
              wrongVisual = true
              const counterexample = await promisify(execFile)('npm', ['test', '--silent'], {
                cwd: packageDir,
                env,
                timeout: 120000,
                encoding: 'utf8',
              })
                .then(() => {
                  throw Error('Changed fixture unexpectedly passed.')
                })
                .catch(error => {
                  if (typeof error.code !== 'number') throw error
                  return { stdout: String(error.stdout), code: error.code }
                })
              const changedResult =
                engine === 'PLAYWRIGHT'
                  ? parsePlaywrightNativeResult({
                      reportText: await readFile(join(packageDir, 'test-results/report.json'), 'utf8'),
                      exitCode: counterexample.code,
                      expectedCases,
                    })
                  : parseSeleniumNativeResult({
                      reportText: counterexample.stdout,
                      exitCode: counterexample.code,
                      expectedCases,
                    })
              expect(changedResult.cases[0].status).toBe('failed')
              expect(changedResult.cases[0].steps.at(-1)?.status).toBe('failed')
            }
            if (fileProof) {
              wrongVisual = false
              probeMutation = true
              await expect(
                promisify(execFile)('npm', ['test', '--silent'], {
                  cwd: packageDir,
                  env,
                  timeout: 120000,
                  encoding: 'utf8',
                }),
              ).rejects.toMatchObject({ code: 1 })
              expect(writes).toBe(0)
            }
            if (independentMutation) expect(writes).toBe(2)
            expect(await prisma.engineNativeArtifact.count({ where: { targetProjectId } })).toBe(1)
          } finally {
            await rm(dir, { recursive: true, force: true })
          }
        }
        if (fullActionParity) {
          const artifact = JSON.parse(retained.artifactJson)
          const manifest = JSON.parse(
            artifact.files.find((f: { path: string }) => f.path === 'native-fixtures.json').source,
          )
          expect(manifest).toHaveLength(1)
          expect(Buffer.from(manifest[0].base64, 'base64').toString()).toBe(fixtureContents)
          const log = await prisma.reportStep.findFirstOrThrow({
            where: {
              name: 'browser.data.diagnostics.log.stored.variable',
              reportScenario: { reportFeature: { reportId: run.reports[0].id } },
            },
          })
          const diagnostic = JSON.parse(log.nativeDiagnosticJson!)
          expect(diagnostic.type).toBe('synthetic')
          expect(diagnostic.value).not.toBe('[REDACTED]')
          await page.goto('/reports/' + run.reports[0].id + '?project=' + targetProjectId + '&step=' + log.id)
          await expect(page.getByLabel('Native variable diagnostic')).toContainText(diagnostic.value)
          await page.reload()
          await expect(page.getByLabel('Native variable diagnostic')).toContainText(diagnostic.value)
        }
        await page.goto('/reports/' + run.reports[0].id + '?project=' + targetProjectId)
        await expect(page.getByText('Checkout native title', { exact: true })).toBeVisible()
      } finally {
        site.closeAllConnections()
        if (site.listening) await new Promise<void>(resolve => site.close(() => resolve()))
      }
    },
  )
}
