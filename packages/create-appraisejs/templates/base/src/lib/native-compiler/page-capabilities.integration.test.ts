import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { executeBrowserOperation } from '../../../packages/cucumber-runtime/src/operations/browser-handlers'
import { compileNativePlan, nativeOperation } from './compiler'
import { sealNativeExecution } from '@/lib/runtime-capsule/native-execution-receipt'
import { projectNativeReport, readNativeFailureObservation } from '@/lib/runtime-capsule/native-report'
import { parseCucumberReportText } from '@/lib/test-run/report-parser'
import { emitPageStep, pageCapabilities, viewportWidthExpectation } from './page-capabilities'

const overflow = pageCapabilities[0].id
const exec = promisify(execFile)

it('admits no configured tolerance or locator for the document-width assertion', () => {
  expect(() => emitPageStep(overflow, { tolerance: '1' }, 'selenium')).toThrow(/no inputs/)
  expect(() => emitPageStep(overflow, { target: 'root' }, 'playwright')).toThrow(/no inputs/)
})

async function verifyCanonicalFailure(emitted: ReturnType<typeof compileNativePlan>, stdout: string) {
  const approvedStepIds = ['open-page', 'layout-check', 'later-check']
  const steps = ['open', 'width', 'after'].map((id, i) => ({
    id,
    invocation: { inputs: {} },
    gherkinStep: i === 0 ? 'Given open the review fixture' : 'Then the page should have no horizontal overflow',
  }))
  const identity = { scenarioRevisionId: 'layout-v1', scenarioContentHash: digest(JSON.stringify(steps)) }
  const receipt = await sealNativeExecution(
    { ...emitted, approvedStepIds, operationIds: [nativeOperation.navigate, overflow, overflow] },
    { identity, selection: [{ testCase: { title: 'Checkout layout', steps } }] },
  )
  const context = {
    runId: 'layout-run',
    testRunId: 'layout-row',
    attemptId: 'layout-attempt',
    receiptHash: digest(JSON.stringify(receipt)),
  }
  const projected = projectNativeReport({
    ...context,
    receipt,
    stdout,
    exitCode: 1,
    selection: {
      correlationTagKind: 'case-id',
      expectedCases: [{ validationId: 'layout', caseId: 'case', suiteId: 'suite', scenarioId: 'scenario' }],
      expectedCaseCount: 1,
      expectedScenarioCount: 1,
      expectedIdentifierTags: ['@tc_case'],
      tagExpression: '@tc_case',
      browser: 'chromium',
      environmentId: 'loopback',
    },
  })
  const failed = parseCucumberReportText(JSON.stringify(projected)).features[0]?.scenarios[0]?.steps[1]
  expect(failed).toMatchObject({
    status: 'failed',
    name: 'the page should have no horizontal overflow',
    errorMessage: 'Expected: ' + viewportWidthExpectation + '\nObserved: The document width exceeded the viewport.',
  })
  const lineage = {
    ...context,
    ...identity,
    sourceHash: emitted.sourceHash,
    target: emitted.target,
    stepIndex: 1,
    approvedStepId: 'layout-check',
    selectedStepId: 'width',
  }
  const evidence = projected[0]!.appraiseNative
  expect(readNativeFailureObservation(evidence, lineage)).toEqual({
    expected: viewportWidthExpectation,
    observed: 'The document width exceeded the viewport.',
  })
  expect(readNativeFailureObservation(evidence, { ...lineage, attemptId: 'other-attempt' })).toBeUndefined()
}

function digest(text: string) {
  return 'sha256:' + createHash('sha256').update(text).digest('hex')
}

describe.skipIf(process.env.APPRAISE_NATIVE_PARITY !== '1')('document width against the catalog handler', () => {
  const server = createServer((req, res) => {
    // The application captures the first viewport before rendering. Resizing the browser after
    // navigation cannot repair the wrong layout, as on a page with a one-time responsive decision.
    const extra = req.url === '/overflow' ? 1 : 0
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(
      `<!doctype html><style>*{margin:0;padding:0}main{height:1px}</style><body><main></main><script>
      document.querySelector('main').style.width = (innerWidth === 1280 && innerHeight === 720 ? 1280 + ${extra} : 3000) + 'px';
      </script></body>`,
    )
  })
  let origin: string
  let directory: string
  beforeAll(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('Loopback page fixture unavailable.')
    origin = 'http://127.0.0.1:' + addr.port
    directory = await mkdtemp(path.join(tmpdir(), 'appraise-native-overflow-'))
  })
  afterAll(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  })
  it.each(['fits', 'overflow'])(
    'reproduces the %s boundary on both standalone runners',
    async scenario => {
      const baseUrl = origin + '/' + scenario
      const browser = await chromium.launch({
        executablePath: process.env.CHROME_BIN,
        chromiumSandbox: process.env.APPRAISE_QA_NO_SANDBOX !== '1',
      })
      const passes = scenario === 'fits'
      try {
        const page = await browser.newPage()
        await page.goto(baseUrl)
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        ).toBe(passes ? 0 : 1)
        const check = executeBrowserOperation(overflow + '@1', {
          world: { page },
          inputs: {},
          baseUrl,
          resolveLocator: () => {
            throw Error('unexpected locator lookup')
          },
        })
        if (passes) await check
        else await expect(check).rejects.toMatchObject({ code: 'operation_assertion_failed' })
      } finally {
        await browser.close()
      }
      for (const target of ['playwright', 'selenium'] as const) {
        const emitted = compileNativePlan(
          {
            version: 1,
            baseUrl,
            steps: [
              { stepId: 'open', operationId: nativeOperation.navigate, version: '1', inputs: {} },
              { stepId: 'width', operationId: overflow, version: '1', inputs: {} },
              { stepId: 'after', operationId: overflow, version: '1', inputs: {} },
            ],
          },
          target,
        )
        expect(emitted.compiler.version).toBe('3')
        const file = path.join(directory, emitted.filename)
        await writeFile(file, emitted.source)
        const result = await exec(process.execPath, [file], {
          timeout: 40000,
          env: {
            ...process.env,
            NODE_PATH: [path.join(process.cwd(), 'node_modules'), process.env.NODE_PATH]
              .filter(Boolean)
              .join(path.delimiter),
          },
        }).then(
          ({ stdout }) => ({ code: 0, stdout }),
          error => ({ code: error.code, stdout: error.stdout }),
        )
        expect(result.code, result.stdout).toBe(passes ? 0 : 1)
        if (!passes) await verifyCanonicalFailure(emitted, result.stdout)
        expect(JSON.parse(result.stdout)).toMatchObject({
          target,
          planHash: emitted.planHash,
          status: passes ? 'PASSED' : 'FAILED',
          steps: [
            { stepId: 'open', status: 'PASSED' },
            {
              stepId: 'width',
              status: passes ? 'PASSED' : 'FAILED',
              expected: viewportWidthExpectation,
              observed: passes
                ? 'The document width fit within the viewport.'
                : 'The document width exceeded the viewport.',
            },
            { stepId: 'after', status: passes ? 'PASSED' : 'SKIPPED' },
          ],
        })
      }
    },
    90000,
  )
})
