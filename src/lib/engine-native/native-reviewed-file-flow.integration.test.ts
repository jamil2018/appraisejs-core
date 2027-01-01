import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact } from './playwright'
import { prepareSeleniumArtifact } from './selenium'
import { sealNativeArtifact, type EngineNativePlan } from './artifact'
import { nativeCiPackageFiles } from './ci-package'
import {
  parsePlaywrightNativeResult,
  parsePlaywrightNativeArtifactEvidence,
  parsePlaywrightNativePolicyEvidence,
} from './playwright-result'
import {
  parseSeleniumNativeResult,
  parseSeleniumNativeArtifactEvidence,
  parseSeleniumNativePolicyEvidence,
} from './selenium-result'
import {
  expectedNativeArtifactSteps,
  validateNativeArtifactManifest,
} from '@/services/engine-native/native-artifact-custody'
import { type NativeScenarioFlow, type FlowNode } from './native-scenario-flow'

const sha = (bytes: Buffer | string) => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
const step = (stepId: string, operationId: string, inputs: Record<string, string | number | boolean>) => ({
  stepId,
  operationId,
  inputs,
  version: '1' as const,
  action: { id: operationId, version: '1', definitionHash: sha(operationId) },
})
const steps = [
  step('open', 'browser.navigation.goto', { url: '/' }),
  step('jsonDownload', 'browser.downloads.click.and.store.download', { elementName: '#json', variableName: 'order' }),
  step('jsonAssert', 'artifact.file.assert.json.equals', {
    variableName: 'order',
    pointer: '/total',
    expectedJson: '42',
  }),
  step('csvDownload', 'browser.downloads.click.and.wait.for.download', {
    elementName: '#csv',
    filenameVariable: 'csvName',
    pathVariable: 'csvPath',
  }),
  step('csvAssert', 'artifact.file.assert.csv.cell', {
    variableName: 'csvPath',
    row: 0,
    column: 'total',
    expected: '42',
  }),
  step('cleanup', 'browser.navigation.goto', { url: '/cleanup' }),
]
const n = (id: string): FlowNode => ({ kind: 'action', id, stepId: id })
const flow: NativeScenarioFlow = {
  version: 1,
  setup: [n('open')],
  body: [
    {
      kind: 'repeat',
      id: 'orders',
      count: 2,
      children: ['jsonDownload', 'jsonAssert', 'csvDownload', 'csvAssert'].map(n),
    },
  ],
  teardown: [n('cleanup')],
}
const plan: EngineNativePlan = {
  changesData: true,
  cases: [
    {
      caseId: 'owned-file-flow',
      scenarioRevisionId: 'revision-owned-file-flow',
      title: 'Reviewed file data flow',
      steps,
      flow,
    },
  ],
}

describe('reviewed owned file flow admission', () => {
  it.each(['playwright', 'selenium'] as const)(
    'seals exact %s file-flow source and narrowly scoped CI copy; refuses incompatible resources',
    engine => {
      const prepare = engine === 'playwright' ? preparePlaywrightArtifact : prepareSeleniumArtifact
      const generated = prepare(plan)
      const retained = sealNativeArtifact({ projectId: 'file-flow', engine, plan, generated })
      expect(retained.artifact.cases[0].flow?.steps).toHaveLength(10)
      expect(expectedNativeArtifactSteps(retained)).toHaveLength(4)
      const source = retained.artifact.files
        .filter(f => f.path.startsWith('tests/'))
        .map(f => f.source)
        .join('\n')
      expect(source).toContain('Reviewed download flow requires its activated owning policy.')
      expect(source).toContain('Reviewed native file assertions require owned HTTP IPv4 loopback.')
      const ci = nativeCiPackageFiles(retained, { allowDataChanges: true })
      expect(ci.find(f => f.name.startsWith('.github/workflows/'))!.bytes.toString()).toContain(
        'Require owned HTTP loopback download target',
      )
      for (const file of retained.artifact.files)
        expect(ci.find(f => f.name.endsWith('/' + file.path))!.bytes).toEqual(Buffer.from(file.source))
      const bad = structuredClone(plan)
      const repeated = bad.cases[0].flow!.body[0] as Extract<FlowNode, { kind: 'repeat' }>
      repeated.children = [n('csvAssert'), n('csvDownload'), n('jsonDownload'), n('jsonAssert')]
      expect(() => prepare(bad)).toThrow(/definitely assigned/)
      for (const [operationId, expected] of [
        ['api.request.get', 'direct API requests'],
        ['browser.network.mock.json', 'browser mocks'],
        ['browser.forms.upload.file', 'file uploads'],
        ['browser.random.data.generate.random.password.and.save.in.variable', 'generated passwords'],
        ['browser.session.open', 'named browser sessions'],
      ] as const) {
        const mixed = structuredClone(plan)
        mixed.cases[0].steps.push(step('incompatible', operationId, {}))
        mixed.cases[0].flow!.body.push(n('incompatible'))
        expect(() => prepare(mixed)).toThrow(expected)
      }
      const journey = structuredClone(plan)
      journey.cases[0].steps[0].locatorMode = 'journey'
      expect(() => prepare(journey)).toThrow(/managed Journey/)
    },
  )
})
const exec = promisify(execFile)
describe.skipIf(process.env.APPRAISE_NATIVE_FILE_FLOW_PROOF !== '1')('physical owned download flow', () => {
  it.each(['playwright', 'selenium'] as const)(
    'executes exact CI-copied %s file loop, retains partial failure custody, blocks unauthorized network paths',
    async engine => {
      if (engine === 'selenium' && (!process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH))
        throw Error('Require native Chrome and WebDriver.')
      const generated = (engine === 'playwright' ? preparePlaywrightArtifact : prepareSeleniumArtifact)(plan)
      const retained = sealNativeArtifact({ projectId: 'file-flow', engine, plan, generated })
      const evidence = retained.artifact.cases[0].flow!
      const expectedCases = [{ caseId: 'owned-file-flow', stepIds: evidence.steps.map(s => s.stepId), flow: evidence }]
      const expectedArtifactSteps = expectedNativeArtifactSteps(retained)
      const ci = nativeCiPackageFiles(retained, { allowDataChanges: true })
      const root = await mkdtemp(path.join(tmpdir(), 'native-file-flow-'))
      let variant: 'pass' | 'fail' | 'redirect' | 'post' = 'pass',
        jsonHits = 0,
        csvHits = 0,
        cleanup = 0,
        pages = 0,
        writes = 0,
        foreignHits = 0
      const foreign = createServer((_req, res) => {
        foreignHits++
        res.end('unexpected')
      })
      const server = createServer((req, res) => {
        if (req.url === '/cleanup') {
          cleanup++
          return res.end('clean')
        }
        if (req.url === '/favicon.ico') {
          res.statusCode = 204
          return res.end()
        }
        if (req.url === '/write') {
          writes++
          return res.end('unexpected')
        }
        if (req.url === '/json') {
          jsonHits++
          if (variant === 'redirect') {
            const addr = foreign.address()
            if (!addr || typeof addr === 'string') throw Error('No secondary fixture')
            res.writeHead(307, { Location: 'http://127.0.0.1:' + addr.port + '/foreign' })
            return res.end()
          }
          const bytes = JSON.stringify({ total: variant === 'fail' && jsonHits === 2 ? 7 : 42 })
          res.writeHead(200, {
            'Content-Type': 'application/json',
            'Content-Disposition': 'attachment; filename="order.json"',
          })
          return res.end(bytes)
        }
        if (req.url === '/csv') {
          csvHits++
          res.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="order.csv"' })
          return res.end('total\n42\n')
        }
        pages++
        res.setHeader('Content-Type', 'text/html')
        res.end(
          '<!doctype html><title>Orders</title><a id="json" href="/json" download>JSON order</a><a id="csv" href="/csv" download>CSV order</a>' +
            (variant === 'post' ? '<script>fetch("/write",{method:"POST"}).catch(()=>{})</script>' : ''),
        )
      })
      try {
        await new Promise<void>((resolve, reject) => {
          foreign.once('error', reject)
          foreign.listen(0, '127.0.0.1', resolve)
        })
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(0, '127.0.0.1', resolve)
        })
        const address = server.address()
        if (!address || typeof address === 'string') throw Error('Missing fixture')
        for (const file of ci) {
          const dest = path.join(root, file.name)
          await mkdir(path.dirname(dest), { recursive: true })
          await writeFile(dest, file.bytes)
        }
        const dir = path.join(root, 'appraise-tests', 'native-' + engine + '-' + retained.artifactHash.slice(7))
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dir, timeout: 120000 })
        const env = {
          ...process.env,
          APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port,
          APPRAISE_ALLOW_CHANGES: 'true',
        }
        const run = (runEnv: NodeJS.ProcessEnv = env) =>
          exec('npm', ['test', '--silent'], {
            cwd: dir,
            env: runEnv,
            timeout: 120000,
            maxBuffer: 8 * 1024 * 1024,
          }).then(
            r => ({ ...r, code: 0 }),
            e => ({ stdout: String(e.stdout), stderr: String(e.stderr), code: e.code }),
          )
        for (const selected of ['pass', 'fail', 'redirect', 'post'] as const) {
          variant = selected
          jsonHits = csvHits = cleanup = pages = 0
          const resultRun = await run()
          if (selected === 'redirect' || selected === 'post') {
            expect(resultRun.code, resultRun.stdout.slice(-1500)).not.toBe(0)
            expect(pages).toBeGreaterThan(0)
            if (selected === 'redirect') expect(jsonHits).toBeGreaterThan(0)
            expect(foreignHits).toBe(0)
            expect(writes).toBe(0)
            continue
          }
          const reportText =
            engine === 'playwright'
              ? await readFile(path.join(dir, 'test-results/report.json'), 'utf8')
              : resultRun.stdout
          const input = { reportText, exitCode: resultRun.code, expectedCases, expectedArtifactSteps }
          const result = (engine === 'playwright' ? parsePlaywrightNativeResult : parseSeleniumNativeResult)(input)
          expect(result.cases[0].status, resultRun.stdout.slice(-2000)).toBe(selected === 'pass' ? 'passed' : 'failed')
          expect(result.cases[0].steps.map(s => s.status)).toEqual(
            selected === 'pass'
              ? Array(10).fill('passed')
              : ['passed', 'passed', 'passed', 'passed', 'passed', 'passed', 'failed', 'skipped', 'skipped', 'passed'],
          )
          if (selected === 'fail')
            expect(result.cases[0].steps.slice(7, 9).map(s => s.skipReason)).toEqual(['blocked', 'blocked'])
          const receipt =
            engine === 'playwright'
              ? parsePlaywrightNativePolicyEvidence({ ...input, requireManagedPolicy: true }).cases[0].policyReceipt
              : parseSeleniumNativePolicyEvidence(input)[0].policy
          expect(receipt?.scope).toBe(
            engine === 'playwright' ? 'http-loopback-origin-method-v1' : 'http-loopback-get-head-v1',
          )
          expect(receipt?.continuedReadRequests).toBeGreaterThan(0)
          if (receipt && 'mutationAllowed' in receipt) {
            expect(receipt.mutationAllowed).toBe(false)
            expect(receipt.continuedMutationRequests).toBe(0)
            expect(receipt.proxiedMutationAttempts).toBe(0)
          }
          const receipts = (
            engine === 'playwright'
              ? parsePlaywrightNativeArtifactEvidence(input).cases
              : parseSeleniumNativeArtifactEvidence(input)
          ).flatMap(c => c.artifacts)
          const custody = validateNativeArtifactManifest(retained, result, receipts)
          expect(custody).toHaveLength(selected === 'pass' ? 4 : 3)
          expect(new Set(custody.map(r => r.artifactId)).size).toBe(custody.length)
          expect(new Set(custody.map(r => r.stepId)).size).toBe(custody.length)
          const expectedPassedProducers = expectedArtifactSteps.filter(
            s => result.cases[0].steps.find(p => p.stepId === s.stepId)?.status === 'passed',
          )
          expect(new Set(custody.map(r => r.stepId))).toEqual(new Set(expectedPassedProducers.map(s => s.stepId)))
          for (const descriptor of custody)
            expect(sha(await readFile(path.join(dir, descriptor.relativePath)))).toBe(descriptor.sha256)
          expect(() => validateNativeArtifactManifest(retained, result, custody.slice(1))).toThrow()
          expect(jsonHits).toBe(2)
          expect(csvHits).toBe(selected === 'pass' ? 2 : 1)
          expect(cleanup).toBe(1)
          expect(writes).toBe(0)
          expect(foreignHits).toBe(0)
        }
        const before = pages
        expect((await run({ ...env, APPRAISE_ALLOW_CHANGES: 'false' })).code).not.toBe(0)
        expect((await run({ ...env, APPRAISE_NATIVE_ALLOW_MUTATIONS: 'true' })).code).not.toBe(0)
        expect(pages).toBe(before)
        for (const file of retained.artifact.files)
          expect(await readFile(path.join(dir, file.path))).toEqual(Buffer.from(file.source))
      } finally {
        foreign.closeAllConnections()
        server.closeAllConnections()
        if (foreign.listening) await new Promise<void>(resolve => foreign.close(() => resolve()))
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    },
    600000,
  )
})
