import { disposableFlowProject, flowAction as action, replayReviewedFlow } from './helpers/native-flow-replay'
import { expect, type Page, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import prisma from '../src/config/db-config'
import { createTargetProjectFixture } from '../src/test/migrated-test-database'
import { ensureBuiltInStepDefinitionReadiness } from '../src/services/step-definition/built-in-readiness-service'
import { createTestCaseFromInputInTransaction } from '../src/services/test-case/test-case-service'

async function prepareMetricActions(page: Page, projectId: string, ids: string[]) {
  const metrics: {
    order: number
    nodeId: string
    label: string
    gherkinStep: string
    icon: 'VALIDATION'
    parameters: []
    invocation: ReturnType<typeof action>
  }[] = []

  await page.goto('/projects?project=' + projectId)
  const fixture = await page.request.post('/api/authoring/native-fixture?project=' + projectId + '&name=baseline.png', {
    headers: { 'Content-Type': 'application/octet-stream', Origin: new URL(page.url()).origin },
    data: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAYAAACbU/80AAAAPklEQVR4AcXBAQEAIAyAME4GQxjC/rV8DLY5931CEpOYxCQmMYlJTGISk5jEJCYxiUlMYhKTmMQkJjGJSWwB4XoBp3i4kv8AAAAASUVORK5CYII=',
      'base64',
    ),
  })
  expect(fixture.status(), await fixture.text()).toBe(200)
  const picture = await prisma.locator.create({
    data: { targetProjectId: projectId, name: 'Picture', value: '#picture' },
  })
  const audit = await prisma.locator.create({
    data: { targetProjectId: projectId, name: 'Audit', value: '#audit' },
  })
  const add = (id: string, inputs: Record<string, string | number>) =>
    metrics.push({
      order: 7 + metrics.length,
      nodeId: ids[7 + metrics.length],
      label: id,
      gherkinStep: 'When ' + id,
      icon: 'VALIDATION',
      parameters: [],
      invocation: action(id, inputs),
    })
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
    baselineRef: (await fixture.json()).reference,
    comparisonVariable: 'comparison',
    diffVariable: 'diff',
    channelTolerance: 0,
  })
  add('browser.visual.assert.comparison', { comparisonVariable: 'comparison', maxDiffRatio: 0 })
  add('browser.accessibility.scan', { elementName: audit.id, scanVariable: 'audit' })
  add('browser.accessibility.assert.scan', { scanVariable: 'audit', maxViolations: 0, maxIncomplete: 1000 })
  return metrics
}
async function verifyCaptures(
  qualificationReceiptId: string,
  records: { id: string; matchLocation: string | null }[],
  stepIds: string[],
) {
  const captures = await prisma.engineNativeRunArtifact.findMany({
    where: { qualificationReceiptId },
  })
  expect(captures).toHaveLength(stepIds.length)
  expect(new Set(captures.map(c => c.artifactId)).size).toBe(stepIds.length)
  expect(new Set(captures.map(c => c.stepId))).toEqual(new Set(stepIds))
  for (const capture of captures) {
    expect(capture.kind).toBe('screenshot')
    expect(capture.reportStepId).toBe(records.find(s => s.matchLocation === 'native:' + capture.stepId)?.id)
    expect(Buffer.from(capture.bytes).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  }
}

for (const [engine, cross] of [
  ['PLAYWRIGHT', false],
  ['PLAYWRIGHT', true],
  ['SELENIUM', false],
  ['SELENIUM', true],
] as const) {
  const title =
    'author, review, execute and reopen typed ' +
    (cross ? 'API-to-browser loop with visual and axe evidence in ' : 'flow in ') +
    engine
  test(title, async ({ page, context, baseURL }) => {
    test.setTimeout(420000)
    const projectId = disposableFlowProject()
    let cleanup = 0
    let apiWrites = 0
    const target = createServer((request, response) => {
      if (cross && request.url === '/api/mode' && request.method === 'POST') {
        apiWrites++
        request.resume()
        response.setHeader('Content-Type', 'application/json')
        return response.end(JSON.stringify({ mode: 'A' }))
      }
      response.setHeader('Content-Type', 'text/html')
      if (request.url === '/cleanup') {
        cleanup++
        return response.end('<!doctype html><title>Cleaned</title>')
      }
      if (request.url === '/favicon.ico') {
        response.statusCode = 204
        return response.end()
      }
      response.end(
        '<!doctype html><html lang="en"><title>Flow sample</title><main><p id="mode">A</p><p id="shipping">Free</p><div id="picture" style="width:32px;height:24px;background:rgb(20,40,60)"></div><button id="audit" style="background:white;color:black;font:16px Arial;border:1px solid black">Checkout</button></main></html>',
      )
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
      const testModule = await prisma.module.create({
        data: { targetProjectId: projectId, name: 'Native workflow' },
      })
      const suite = await prisma.testSuite.create({
        data: { targetProjectId: projectId, moduleId: testModule.id, name: 'Flow fixture suite' },
      })
      const mode = await prisma.locator.create({
        data: { targetProjectId: projectId, name: 'Fixture mode', value: '#mode' },
      })
      const shipping = await prisma.locator.create({
        data: { targetProjectId: projectId, name: 'Shipping status', value: '#shipping' },
      })
      const ids = Array.from({ length: cross ? 13 : 6 }, () => randomUUID())
      await context.addCookies([{ name: 'appraise-active-project', value: projectId, url: baseURL! }])
      const metrics = cross ? await prepareMetricActions(page, projectId, ids) : []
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
              ...(cross
                ? [
                    {
                      order: 2,
                      nodeId: ids[6],
                      label: 'Submit reviewed API mode',
                      gherkinStep: 'When submit owned fixture mode',
                      icon: 'VALIDATION' as const,
                      parameters: [],
                      invocation: action('api.request.post', {
                        path: '/api/mode',
                        queryJson: '{}',
                        headersJson: '{}',
                        responseName: 'reviewedMode',
                        bodyJson: '{}',
                      }),
                    },
                  ]
                : []),
              {
                order: cross ? 3 : 2,
                nodeId: ids[1],
                label: 'Read mode',
                gherkinStep: 'When read the mode',
                icon: 'STORE',
                parameters: [],
                invocation: cross
                  ? action('api.response.extract.json', {
                      responseName: 'reviewedMode',
                      pointer: '/mode',
                      outputName: 'mode',
                      outputType: 'string',
                    })
                  : action('browser.store.store.element.text', { elementName: mode.id, variableName: 'mode' }),
              },
              {
                order: cross ? 4 : 3,
                nodeId: ids[2],
                label: 'Free shipping',
                gherkinStep: 'Then free shipping is displayed',
                icon: 'VALIDATION',
                parameters: [],
                invocation: action('browser.assertions.text', { target: shipping.id, text: 'Free' }),
              },
              {
                order: cross ? 5 : 4,
                nodeId: ids[3],
                label: 'Paid shipping',
                gherkinStep: 'Then paid shipping is displayed',
                icon: 'VALIDATION',
                parameters: [],
                invocation: action('browser.assertions.text', { target: shipping.id, text: 'Paid' }),
              },
              {
                order: cross ? 6 : 5,
                nodeId: ids[4],
                label: 'Capture evidence',
                gherkinStep: 'When capture the page screenshot',
                icon: 'DEBUG',
                parameters: [],
                invocation: action('browser.data.diagnostics.capture.page.screenshot', {
                  variableName: 'loopShot',
                }),
              },
              ...metrics,
              {
                order: cross ? 13 : 6,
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
      await prisma.testSuite.update({
        where: { id: suite.id },
        data: { testCases: { connect: { id: authored.id } } },
      })
      const steps = await prisma.testCaseStep.findMany({
        where: { testCaseId: authored.id },
        orderBy: { order: 'asc' },
      })
      const n = (i: number, id: string) => ({
        kind: 'action',
        id,
        stepId: steps.find(step => step.flowNodeId === ids[i])!.id,
      })
      const flow = {
        version: 1,
        setup: [n(0, 'open'), ...(cross ? [n(6, 'apiMode')] : []), n(1, 'readMode')],
        body: [
          {
            kind: 'if',
            id: 'choose',
            condition: {
              kind: 'equal',
              left: { kind: 'reference', source: 'stored', name: 'mode', type: 'string' },
              right: { kind: 'literal', value: 'A' },
            },
            then: [
              { kind: 'repeat', id: 'repeat', count: 2, children: [n(2, 'checkFree'), n(4, 'capture')] },
              ...metrics.map((_, i) => n(7 + i, 'metric' + i)),
            ],
            else: [n(3, 'checkPaid')],
          },
        ],
        teardown: [n(5, 'cleanup')],
      }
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
      expect(artifact.cases[0].flow.steps).toHaveLength(cross ? 15 : 8)
      expect(artifact.files.find((f: { path: string }) => f.path.startsWith('tests/')).source).toContain(
        'if (flowArm === "then")',
      )
      expect(artifact.files.find((f: { path: string }) => f.path.startsWith('tests/')).source).toContain(
        'Shipping outcomes',
      )
      expect(cleanup).toBe(0)
      expect(apiWrites).toBe(0)
      await page.goto('/test-runs/create?project=' + projectId)
      await page.getByLabel('Name', { exact: true }).fill('Flow run ' + engine)
      await page.getByRole('radio', { name: 'By Test Suites' }).click()
      await page.getByRole('button', { name: 'Select test suite(s)' }).click()
      const dialog = page.getByRole('dialog', { name: 'Select Test Suites' })
      await expect(() =>
        dialog.getByRole('checkbox', { name: 'Select suite Flow fixture suite', exact: true }).check({ timeout: 2000 }),
      ).toPass({ timeout: 15000 })
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await page.getByLabel('Environment', { exact: true }).click()
      await page.getByRole('option', { name: 'Owned flow target', exact: true }).click()
      await page.getByRole('button', { name: 'Review native source', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Start reviewed native run', exact: true })).toBeVisible({
        timeout: 60000,
      })
      expect(await prisma.engineNativeArtifact.count({ where: { targetProjectId: projectId } })).toBe(1)
      expect(await prisma.testRun.count({ where: { targetProjectId: projectId } })).toBe(0)
      if (cross) {
        await expect(page.getByRole('button', { name: 'Start reviewed native run', exact: true })).toBeDisabled()
        expect(apiWrites).toBe(0)
        await page.getByRole('checkbox', { name: /Allow these reviewed tests to change data/ }).check()
        await expect(page.getByRole('button', { name: 'Start reviewed native run', exact: true })).toBeEnabled()
      }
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
      expect(apiWrites).toBe(cross ? 1 : 0)
      const records = await prisma.reportStep.findMany({
        where: { reportScenario: { reportFeature: { reportId: run.reports[0].id } } },
        orderBy: { order: 'asc' },
      })
      expect(records.map(s => s.status)).toEqual([
        ...(cross ? ['PASSED'] : []),
        'PASSED',
        'PASSED',
        'PASSED',
        'PASSED',
        'PASSED',
        'PASSED',
        ...metrics.map(() => 'PASSED'),
        'SKIPPED',
        'PASSED',
      ])
      const evidence = artifact.cases[0].flow.steps
      const producerIndexes = cross ? [4, 6, 8, 9] : [3, 5]
      await verifyCaptures(
        run.engineNativeQualification!.id,
        records,
        producerIndexes.map(i => evidence[i].stepId),
      )
      const skipped = records.at(-2)!
      expect(skipped.nativeFlowSkipReason).toBe('branch')
      expect(skipped.matchLocation).toBe('native:' + artifact.cases[0].flow.steps.at(-2).stepId)
      await page.goto('/reports/' + run.reports[0].id + '?project=' + projectId + '&step=' + skipped.id)
      await expect(
        page.getByLabel('Step evidence').getByText('Reviewed native flow scenario', { exact: true }),
      ).toBeVisible()
      await expect(
        page.getByLabel('Test outcomes in this run').getByText('Reviewed native flow scenario', { exact: true }),
      ).toBeVisible()
      await expect(page.getByLabel('Native flow skip reason')).toContainText('Not selected by the observed branch.')
      await page.reload()
      await expect(page.getByLabel('Native flow skip reason')).toContainText('Not selected by the observed branch.')
      if (cross) {
        for (const [index, label] of [
          [9, 'Native visual comparison metric'],
          [11, 'Native accessibility scan metric'],
        ] as const) {
          const metric = records[index]
          expect(metric.matchLocation).toBe('native:' + artifact.cases[0].flow.steps[index].stepId)
          expect(metric.nativeAdvancedMetricJson).not.toBeNull()
          const query = new URLSearchParams({ project: projectId, step: metric.id })
          await page.goto('/reports/' + run.reports[0].id + '?' + query)
          const displayed = page.getByLabel(label)
          await expect(displayed).toBeVisible()
          const summary = await displayed.innerText()
          await page.reload()
          await expect(displayed).toBeVisible()
          await expect(displayed).toHaveText(summary, { useInnerText: true })
        }
        await replayReviewedFlow(
          page,
          run.id,
          prepared,
          records.map(r => r.status),
        )
        expect(apiWrites).toBe(2)
        expect(cleanup).toBe(2)
      }
    } finally {
      target.closeAllConnections()
      if (target.listening) await new Promise<void>(resolve => target.close(() => resolve()))
    }
  })
}
