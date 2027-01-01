import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact } from './playwright'
import { prepareSeleniumArtifact } from './selenium'
import { sealNativeArtifact, nativeArtifactFiles, nativeArtifactJson } from './artifact'
import { parsePlaywrightNativeResult, parsePlaywrightNativeArtifactEvidence } from './playwright-result'
import { parseSeleniumNativeResult, parseSeleniumNativeArtifactEvidence } from './selenium-result'
import {
  expectedNativeArtifactSteps,
  validateNativeArtifactManifest,
} from '@/services/engine-native/native-artifact-custody'
import { type NativeScenarioFlow, type FlowNode } from './native-scenario-flow'

const sha = (bytes: Buffer | string) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const baseline = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAYAAACbU/80AAAAPklEQVR4AcXBAQEAIAyAME4GQxjC/rV8DLY5931CEpOYxCQmMYlJTGISk5jEJCYxiUlMYhKTmMQkJjGJSWwB4XoBp3i4kv8AAAAASUVORK5CYII=',
  'base64',
)
const fixtures = [{ name: 'baseline.png', sha256: sha(baseline), base64: baseline.toString('base64') }]
const step = (stepId: string, operationId: string, inputs: Record<string, string | number | boolean>) => ({
  stepId,
  operationId,
  inputs,
  version: '1' as const,
  action: { id: operationId, version: '1', definitionHash: sha(operationId) },
})
const steps = [
  step('open', 'browser.navigation.goto', { url: '/' }),
  step('mode', 'browser.store.store.element.text', { elementName: '#mode', variableName: 'mode' }),
  step('viewport', 'browser.viewport.set', { width: 800, height: 600 }),
  step('capture', 'browser.visual.capture.stable', {
    elementName: '#picture',
    variableName: 'actual',
    viewportWidth: 800,
    viewportHeight: 600,
    settleMs: 200,
  }),
  step('compare', 'browser.visual.compare.baseline', {
    variableName: 'actual',
    baselineRef: 'fixture:baseline.png:' + fixtures[0].sha256,
    comparisonVariable: 'comparison',
    diffVariable: 'diff',
    channelTolerance: 0,
  }),
  step('visualAssert', 'browser.visual.assert.comparison', { comparisonVariable: 'comparison', maxDiffRatio: 0 }),
  step('scan', 'browser.accessibility.scan', { elementName: '#audit', scanVariable: 'audit' }),
  step('axeAssert', 'browser.accessibility.assert.scan', {
    scanVariable: 'audit',
    maxViolations: 0,
    maxIncomplete: 1000,
  }),
  step('cleanup', 'browser.navigation.goto', { url: '/cleanup' }),
]
const node = (id: string): FlowNode => ({ kind: 'action', id, stepId: id })
const flow: NativeScenarioFlow = {
  version: 1,
  setup: ['open', 'mode', 'viewport'].map(node),
  body: [
    {
      kind: 'if',
      id: 'modeSwitch',
      condition: {
        kind: 'equal',
        left: { kind: 'reference', source: 'stored', name: 'mode', type: 'string' },
        right: { kind: 'literal', value: 'visual' },
      },
      then: ['capture', 'compare', 'visualAssert'].map(node),
      else: ['scan', 'axeAssert'].map(node),
    },
  ],
  teardown: [node('cleanup')],
}
const plan = {
  cases: [{ caseId: 'metric-flow', scenarioRevisionId: 'rev-metric-flow', title: 'Reviewed metric flow', steps, flow }],
  fixtures,
  changesData: true,
}
const exec = promisify(execFile)
describe.skipIf(process.env.APPRAISE_NATIVE_ARTIFACT_FLOW_PROOF !== '1')('opaque visual and accessibility flow', () => {
  it.each(['playwright', 'selenium'] as const)(
    'retains exact selected branch metrics and staged receipts for %s',
    async engine => {
      if (engine === 'selenium' && (!process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH))
        throw Error('Require native WebDriver and Chrome.')
      const generated = (engine === 'playwright' ? preparePlaywrightArtifact : prepareSeleniumArtifact)(plan)
      const retained = sealNativeArtifact({ projectId: 'metric-flow', engine, plan, generated })
      const evidence = retained.artifact.cases[0].flow!
      const expectedCases = [{ caseId: 'metric-flow', stepIds: evidence.steps.map(s => s.stepId), flow: evidence }]
      const actual = (template: string) => evidence.steps.find(s => s.templateStepId === template)!.stepId
      const expectedAdvancedMetricSteps = [
        { caseId: 'metric-flow', stepId: actual('compare'), kind: 'visual' as const },
        { caseId: 'metric-flow', stepId: actual('scan'), kind: 'accessibility' as const },
      ]
      const expectedArtifactSteps = expectedNativeArtifactSteps(retained)
      expect(expectedArtifactSteps).toHaveLength(2)
      const source = nativeArtifactFiles({
        projectId: 'metric-flow',
        engine,
        artifactHash: retained.artifactHash,
        artifactJson: nativeArtifactJson(retained),
      })
      let mode = 'visual',
        damaged = false,
        cleanup = 0
      const server = createServer((req, res) => {
        if (req.url === '/cleanup') {
          cleanup++
          return res.end('clean')
        }
        if (req.url === '/favicon.ico') {
          res.statusCode = 204
          return res.end()
        }
        res.setHeader('Content-Type', 'text/html')
        res.end(
          '<!doctype html><html lang="en"><title>Metric fixture</title><style>body{background:#fff;color:#000}#picture{width:32px;height:24px;background:' +
            (damaged ? 'rgb(100,0,0)' : 'rgb(20,40,60)') +
            '}</style><main><p id="mode">' +
            mode +
            '</p><div id="picture"></div><button id="audit" style="background:white;color:black;font:16px Arial;border:1px solid black">Checkout</button></main></html>',
        )
      })
      const root = await mkdtemp(path.join(tmpdir(), 'native-metric-flow-'))
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(0, '127.0.0.1', resolve)
        })
        const address = server.address()
        if (!address || typeof address === 'string') throw Error('Missing fixture.')
        for (const f of source) {
          const filename = path.join(root, f.path)
          await mkdir(path.dirname(filename), { recursive: true })
          await writeFile(filename, f.bytes)
        }
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: root, timeout: 120000 })
        for (const variant of ['visual', 'axe', 'changed'] as const) {
          mode = variant === 'axe' ? 'axe' : 'visual'
          damaged = variant === 'changed'
          const prior = cleanup
          const run = await exec('npm', ['test', '--silent'], {
            cwd: root,
            env: {
              ...process.env,
              APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port,
              APPRAISE_ALLOW_CHANGES: 'true',
            },
            timeout: 120000,
            maxBuffer: 8 * 1024 * 1024,
          }).then(
            r => ({ ...r, code: 0 }),
            e => ({ stdout: String(e.stdout), stderr: String(e.stderr), code: e.code }),
          )
          const reportText =
            engine === 'playwright' ? await readFile(path.join(root, 'test-results/report.json'), 'utf8') : run.stdout
          const input = {
            reportText,
            exitCode: run.code,
            expectedCases,
            expectedArtifactSteps,
            expectedAdvancedMetricSteps,
          }
          const result = (engine === 'playwright' ? parsePlaywrightNativeResult : parseSeleniumNativeResult)(input)
          expect(result.cases[0].status, run.stdout.slice(-2000)).toBe(damaged ? 'failed' : 'passed')
          const by = (template: string) => result.cases[0].steps.find(s => s.stepId === actual(template))!
          if (mode === 'visual') {
            expect(by('compare').advancedMetric).toMatchObject({
              kind: 'visual',
              metrics: { changed: damaged ? 768 : 0, pixels: 768 },
            })
            expect(by('scan').skipReason).toBe('branch')
            expect(by('visualAssert').status).toBe(damaged ? 'failed' : 'passed')
          } else {
            expect(by('scan').advancedMetric).toMatchObject({ kind: 'accessibility', metrics: { violationCount: 0 } })
            expect(by('compare').skipReason).toBe('branch')
          }
          const receipts = (
            engine === 'playwright'
              ? parsePlaywrightNativeArtifactEvidence(input).cases
              : parseSeleniumNativeArtifactEvidence(input)
          ).flatMap(c => c.artifacts)
          const custody = validateNativeArtifactManifest(retained, result, receipts)
          expect(custody).toHaveLength(mode === 'visual' ? 2 : 0)
          if (mode === 'visual')
            expect(new Set(custody.map(r => r.stepId))).toEqual(new Set([actual('compare'), actual('capture')]))
          for (const receipt of custody)
            expect(sha(await readFile(path.join(root, receipt.relativePath)))).toBe(receipt.sha256)
          expect(by('cleanup').status).toBe('passed')
          expect(cleanup).toBe(prior + 1)
          for (const file of source) expect(await readFile(path.join(root, file.path))).toEqual(file.bytes)
        }
      } finally {
        server.closeAllConnections()
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    },
    600000,
  )
})
