import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { prepareSeleniumArtifact } from './selenium'
import { sealNativeArtifact, nativeArtifactFiles, nativeArtifactJson } from './artifact'
import { parsePlaywrightNativeResult, parsePlaywrightNativeArtifactEvidence } from './playwright-result'
import { parseSeleniumNativeResult, parseSeleniumNativeArtifactEvidence } from './selenium-result'
import {
  expectedNativeArtifactSteps,
  validateNativeArtifactManifest,
} from '@/services/engine-native/native-artifact-custody'
import { type NativeScenarioFlow } from './native-scenario-flow'

const exec = promisify(execFile)
const action = (
  stepId: string,
  operationId: string,
  inputs: PlaywrightArtifactStep['inputs'],
): PlaywrightArtifactStep => ({
  stepId,
  operationId,
  inputs,
  version: '1',
  action: {
    id: operationId,
    version: '1',
    definitionHash: 'sha256:' + createHash('sha256').update(operationId).digest('hex'),
  },
})
const steps = [
  action('open', 'browser.navigation.goto', { url: '/' }),
  action('get', 'api.request.get', { path: '/api/items', queryJson: '{}', headersJson: '{}', responseName: 'items' }),
  action('extract', 'api.response.extract.json', {
    responseName: 'items',
    pointer: '/names',
    outputName: 'names',
    outputType: 'string[]',
  }),
  action('mock', 'browser.network.mock.json', {
    mockName: 'itemsMock',
    path: '/api/items',
    queryJson: '{}',
    method: 'GET',
    hits: 1,
    status: 200,
    bodyJson: '{"names":["Mocked"]}',
    delayMs: 0,
  }),
  action('fetch', 'browser.mouse.click', { target: '#load' }),
  action('waitMock', 'browser.synchronization.wait.for.element.text', { elementName: '#mock', expectedText: 'Mocked' }),
  action('assertMock', 'browser.assertions.text', { target: '#mock', text: 'Mocked' }),
  action('mockHits', 'browser.network.mock.assert.hits', { mockName: 'itemsMock' }),
  action('mockRemove', 'browser.network.mock.remove', { mockName: 'itemsMock' }),
  action('assertName', 'browser.assertions.text', { target: '#names', text: 'placeholder' }),
  action('capture', 'browser.data.diagnostics.capture.page.screenshot', { variableName: 'listShot' }),
  action('cleanup', 'browser.navigation.goto', { url: '/cleanup' }),
]
const flow: NativeScenarioFlow = {
  version: 1,
  setup: ['open', 'get', 'extract', 'mock', 'fetch', 'waitMock', 'assertMock', 'mockHits', 'mockRemove'].map(
    stepId => ({
      kind: 'action',
      id: stepId,
      stepId,
    }),
  ),
  body: [
    {
      kind: 'foreachStored',
      id: 'apiItems',
      binding: 'item',
      source: 'names',
      maxItems: 3,
      children: [
        {
          kind: 'action',
          id: 'checkObservedName',
          stepId: 'assertName',
          inputs: { text: { kind: 'reference', source: 'binding', name: 'item', type: 'string' } },
        },
        { kind: 'action', id: 'captureOccurrence', stepId: 'capture' },
      ],
    },
  ],
  teardown: [{ kind: 'action', id: 'cleanup', stepId: 'cleanup' }],
}

/** This gate is intentionally enabled only after the other capabilities land
 * in the common native engine registry. It must not silently fall back to a
 * browser-only flow or a separate API-only emitter. */
describe.skipIf(process.env.APPRAISE_NATIVE_FLOW_API_PROOF !== '1')(
  'composed API, network, flow and evidence with exact native source',
  () => {
    it.each(['playwright', 'selenium'] as const)(
      'executes reviewed API list, observed assertions, mock and screenshot in %s',
      async engine => {
        if (engine === 'selenium' && (!process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH))
          throw Error('Require matching Chrome and WebDriver.')
        const plan = {
          changesData: true,
          cases: [
            {
              caseId: 'api-catalogue',
              scenarioRevisionId: 'api-catalogue-v1',
              title: 'API catalogue with mock and observed items',
              steps,
              flow,
            },
          ],
        }
        const generated = engine === 'playwright' ? preparePlaywrightArtifact(plan) : prepareSeleniumArtifact(plan)
        const retained = sealNativeArtifact({ projectId: 'api-fixture', engine, plan, generated })
        const evidence = retained.artifact.cases[0].flow!
        const expectedCases = [{ caseId: 'api-catalogue', stepIds: evidence.steps.map(s => s.stepId), flow: evidence }]
        const expectedArtifactSteps = expectedNativeArtifactSteps(retained)
        expect(expectedArtifactSteps).toHaveLength(3)
        const source = nativeArtifactFiles({
          projectId: 'api-fixture',
          engine,
          artifactHash: retained.artifactHash,
          artifactJson: nativeArtifactJson(retained),
        })
        const root = await mkdtemp(path.join(tmpdir(), 'native-flow-api-'))
        const observedSentinel = 'observed-order-number-782901'
        let names = ['Ada', 'Ben'],
          apiHits = 0,
          cleanup = 0
        const site = createServer((request, response) => {
          if (request.url === '/api/items') {
            apiHits++
            response.setHeader('Content-Type', 'application/json')
            return response.end(JSON.stringify({ names }))
          }
          if (request.url === '/cleanup') {
            cleanup++
            return response.end('<title>Clean</title>')
          }
          if (request.url === '/favicon.ico') {
            response.statusCode = 204
            return response.end()
          }
          response.setHeader('Content-Type', 'text/html')
          response.end(
            '<!doctype html><title>API catalogue</title><p id="names">Ada Ben</p><p id="mock"></p><button id="load" onclick="fetch(\'/api/items\').then(r=>r.json()).then(v=>document.getElementById(\'mock\').textContent=v.names.join(\' \'))">Load</button>',
          )
        })
        try {
          await new Promise<void>((resolve, reject) => {
            site.once('error', reject)
            site.listen(0, '127.0.0.1', resolve)
          })
          const addr = site.address()
          if (!addr || typeof addr === 'string') throw Error('Fixture address missing.')
          const env = {
            ...process.env,
            APPRAISE_BASE_URL: 'http://127.0.0.1:' + addr.port,
            APPRAISE_ALLOW_CHANGES: 'true',
          }
          for (const file of source) {
            const target = path.join(root, file.path)
            await mkdir(path.dirname(target), { recursive: true })
            await writeFile(target, file.bytes)
          }
          await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: root, timeout: 120000 })
          for (const variant of ['pass', 'reversed', 'mismatch', 'oversized'] as const) {
            names =
              variant === 'pass'
                ? ['Ada', 'Ben']
                : variant === 'reversed'
                  ? ['Ben', 'Ada']
                  : variant === 'mismatch'
                    ? ['Ada', observedSentinel]
                    : ['Ada', 'Ben', 'Cathy', 'Don']
            const beforeApi = apiHits,
              beforeCleanup = cleanup
            const run = await exec('npm', ['test', '--silent'], {
              cwd: root,
              env,
              timeout: 120000,
              maxBuffer: 8 * 1024 * 1024,
            }).then(
              r => ({ code: 0, stdout: r.stdout, stderr: r.stderr }),
              e => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }),
            )
            const reportText =
              engine === 'playwright' ? await readFile(path.join(root, 'test-results/report.json'), 'utf8') : run.stdout
            const input = { reportText, exitCode: run.code, expectedCases, expectedArtifactSteps }
            const result =
              engine === 'playwright' ? parsePlaywrightNativeResult(input) : parseSeleniumNativeResult(input)
            expect(result.cases[0].status, String(run.stdout).slice(-2000)).toBe(
              variant === 'mismatch' ? 'failed' : variant === 'oversized' ? 'error' : 'passed',
            )
            const receipts = (
              engine === 'playwright'
                ? parsePlaywrightNativeArtifactEvidence(input).cases
                : parseSeleniumNativeArtifactEvidence(input)
            ).flatMap(c => c.artifacts)
            const verified = validateNativeArtifactManifest(retained, result, receipts)
            expect(verified).toHaveLength(variant === 'mismatch' ? 1 : variant === 'oversized' ? 0 : 2)
            const byTemplate = (id: string) =>
              result.cases[0].steps
                .filter(s => evidence.steps.find(e => e.stepId === s.stepId)?.templateStepId === id)
                .map(s => [s.status, s.skipReason ?? null])
            expect(byTemplate('assertName')).toEqual(
              variant === 'oversized'
                ? [
                    ['skipped', 'blocked'],
                    ['skipped', 'blocked'],
                    ['skipped', 'blocked'],
                  ]
                : variant === 'mismatch'
                  ? [
                      ['passed', null],
                      ['failed', null],
                      ['skipped', 'blocked'],
                    ]
                  : [
                      ['passed', null],
                      ['passed', null],
                      ['skipped', 'branch'],
                    ],
            )
            expect(byTemplate('cleanup')).toEqual([['passed', null]])
            // Native browser mock must not accidentally send the real browser request.
            expect(apiHits).toBe(beforeApi + 1)
            expect(cleanup).toBe(beforeCleanup + 1)
            if (variant === 'mismatch') {
              expect(reportText).not.toContain(observedSentinel)
              expect(String(run.stdout) + String(run.stderr)).not.toContain(observedSentinel)
            }
            for (const file of source) expect(await readFile(path.join(root, file.path))).toEqual(file.bytes)
          }
        } finally {
          site.closeAllConnections()
          if (site.listening) await new Promise<void>(resolve => site.close(() => resolve()))
          await rm(root, { recursive: true, force: true })
        }
      },
      240000,
    )
  },
)
