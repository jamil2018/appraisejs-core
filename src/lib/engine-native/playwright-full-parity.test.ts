import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import stock from '../../../packages/cucumber-runtime/src/operations/definitions.json'
import { nativePlaywrightOperationIds, preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { parsePlaywrightNativeResult, parsePlaywrightNativeArtifactEvidence } from './playwright-result'

const exec = promisify(execFile)
type Action = [string, PlaywrightArtifactStep['inputs']]
const open: Action = ['browser.navigation.goto', { url: '/' }]
const bytes = Buffer.from('reviewed test fixture bytes!\n')
const fixture = {
  name: 'sample.txt',
  sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
  base64: bytes.toString('base64'),
}
const ref = 'fixture:' + fixture.name + ':' + fixture.sha256
const upload: Action = ['browser.forms.upload.file', { elementName: '#file', filePath: ref }]
const capture: Action = [
  'browser.downloads.click.and.store.download',
  { elementName: '#download', variableName: 'savedDownload' },
]
const save: Action = [
  'browser.downloads.save.download.to.path',
  { downloadVariable: 'savedDownload', targetPath: 'artifact:renamed.txt' },
]
const generate: Action = [
  'browser.random.data.generate.random.password.and.save.in.variable',
  { variableName: 'generatedPassword' },
]
const fill: Action = [
  'browser.input.fill.input.with.stored.value',
  { fieldName: '#password', variableName: 'generatedPassword' },
]
const log = (variableName: string): Action => ['browser.data.diagnostics.log.stored.variable', { variableName }]
const equals = (id: string, elementText: string): Action => [
  'browser.text.assertion.assert.element.equals.text',
  { elementName: id, elementText, shouldEqual: true },
]
function scenario(actions: Action[]) {
  return {
    caseId: 'case',
    scenarioRevisionId: 'review',
    title: 'Native full parity',
    steps: actions.map(([operationId, inputs], i) => ({
      operationId,
      inputs,
      version: '1' as const,
      stepId: 'step-' + i,
      action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
    })),
  }
}
const prepare = (actions: Action[], fixtures = [fixture]) =>
  preparePlaywrightArtifact({ cases: [scenario(actions)], fixtures })
it('maps all 127 stock IDs, emits exact reviewed fixtures, rejects ambient paths and hash mismatches', () => {
  expect([...nativePlaywrightOperationIds].sort()).toEqual(stock.map(s => s.id).sort())
  const artifact = prepare([open, upload, capture, save, log('savedDownload')])
  expect(artifact).toEqual(prepare([open, upload, capture, save, log('savedDownload')]))
  expect(JSON.parse(artifact.files.find(f => f.path === 'native-fixtures.json')!.source)).toEqual([fixture])
  for (const action of [
    ['browser.forms.upload.file', { elementName: '#file', filePath: '/tmp/file' }],
    ['browser.forms.upload.file', { elementName: '#file', filePath: ref.replace('sample.txt', 'unknown.txt') }],
    ['browser.downloads.save.download.to.path', { downloadVariable: 'saved', targetPath: 'artifact:../bad.txt' }],
    ['browser.downloads.save.download.to.path', { downloadVariable: 'saved', targetPath: 'artifact:CON.txt' }],
  ] as Action[])
    expect(() => prepare([open, action])).toThrow()
  expect(() => prepare([open, upload], [])).toThrow()
  expect(() => prepare([open, upload], [{ ...fixture, base64: 'YmFk' }])).toThrow()
  expect(() => prepare([open, generate, upload])).toThrow()
  expect(
    prepare([open, generate, log('generatedPassword'), fill]).files.some(f => f.path === 'credential-reporter.cjs'),
  ).toBe(true)
})

describe.skipIf(process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF !== '1')(
  'actual Chromium native missing Action proofs',
  () => {
    it('replays byte-identical fixture upload, renamed download, redacted diagnostics, password fill and mismatch across owned targets', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'native-pw-full-parity-'))
      const observed: string[] = []
      async function scanSecrets(cwd: string) {
        for (const file of await readdir(cwd, { recursive: true, withFileTypes: true })) {
          if (!file.isFile()) continue
          const content = await readFile(path.join(file.parentPath, file.name))
          for (const secret of observed.filter(v => v.length >= 36))
            expect(content.includes(Buffer.from(secret)), 'Generated value leaked in ' + file.name).toBe(false)
        }
      }
      const server = createServer((req, res) => {
        if (req.url === '/download') {
          res.setHeader('Content-Disposition', 'attachment; filename="original.txt"')
          res.end('download proof')
          return
        }
        if (req.url === '/password-observed' && req.method === 'POST') {
          let value = ''
          req.on('data', d => (value += d))
          req.on('end', () => {
            observed.push(value)
            res.end('ok')
          })
          return
        }
        res.setHeader('Content-Type', 'text/html')
        res.end(`<!doctype html><title>Parity</title>
      <input id="file" type="file" onchange="this.files[0].text().then(t=>document.querySelector('#uploaded').textContent=this.files[0].name+':'+t)">
      <p id="uploaded"></p><a id="download" href="/download">Download</a>
      <input id="password" type="password" oninput="fetch('/password-observed',{method:'POST',body:this.value}).then(()=>document.querySelector('#status').textContent=this.value.length>=32?'valid':'invalid');document.getElementById('echo').textContent=this.value"><p id="status"></p><p id="echo"></p>
      <input id="plain"><p id="expected">correct</p>`)
      })
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(0, '127.0.0.1', resolve)
        })
        const addr = server.address()
        if (!addr || typeof addr === 'string') throw Error('Fixture unavailable')
        const env = {
          ...process.env,
          NODE_PATH: path.resolve('node_modules'),
          APPRAISE_ALLOW_CHANGES: 'true',
          APPRAISE_BASE_URL: 'http://127.0.0.1:' + addr.port,
        }
        const fileActions = [
          open,
          upload,
          equals('#uploaded', 'sample.txt:' + bytes.toString()),
          capture,
          log('savedDownload'),
          save,
        ]
        const secretActions = [open, generate, log('generatedPassword'), fill, equals('#status', 'valid')]
        async function run(name: string, actions: Action[], code: number, artifact = prepare(actions)) {
          const cwd = path.join(root, name)
          for (const f of artifact.files) {
            const p = path.join(cwd, f.path)
            await mkdir(path.dirname(p), { recursive: true })
            await import('node:fs/promises').then(m => m.writeFile(p, f.source))
          }
          const execution = await exec(
            process.execPath,
            [path.resolve('node_modules/@playwright/test/cli.js'), 'test'],
            { cwd, timeout: 90000, env },
          ).then(
            r => ({ code: 0, ...r }),
            e => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }),
          )
          for (const value of observed.filter(v => v.length >= 36)) {
            expect((execution.stdout + execution.stderr).includes(value), 'Generated value leaked in stdio').toBe(false)
          }
          expect(execution.code, name + ' failed before expected exit').toBe(code)
          const reportText = await readFile(path.join(cwd, 'test-results/report.json'), 'utf8')
          const input = {
            reportText,
            exitCode: code,
            expectedCases: [{ caseId: 'case', stepIds: scenario(actions).steps.map(s => s.stepId) }],
          }
          const result = parsePlaywrightNativeResult(input)
          for (const f of artifact.files) expect(await readFile(path.join(cwd, f.path), 'utf8')).toBe(f.source)
          return { cwd, result, input, output: reportText + execution.stdout + execution.stderr }
        }
        const fileArtifact = prepare(fileActions)
        for (const name of ['file-app', 'file-export']) {
          const file = await run(name, fileActions, 0, fileArtifact)
          expect(file.result.cases[0].status).toBe('passed')
          expect(file.result.cases[0].steps[4].diagnostic).toEqual({ type: 'download', value: '[REDACTED]' })
          const receipts = parsePlaywrightNativeArtifactEvidence({
            ...file.input,
            expectedArtifactSteps: [
              { caseId: 'case', stepId: 'step-3', kind: 'download' },
              { caseId: 'case', stepId: 'step-5', kind: 'download' },
            ],
          }).cases[0].artifacts
          expect(receipts.map(r => r.fileName).sort()).toEqual(['original.txt', 'renamed.txt'])
          for (const receipt of receipts)
            expect(await readFile(path.join(file.cwd, receipt.relativePath), 'utf8')).toBe('download proof')
        }
        const secretArtifact = prepare(secretActions)
        for (const name of ['secret-app', 'secret-export']) {
          const secret = await run(name, secretActions, 0, secretArtifact)
          expect(secret.result.cases[0].status).toBe('passed')
          await scanSecrets(secret.cwd)
          expect(secret.result.cases[0].steps[2].diagnostic).toEqual({ type: 'sensitive', value: '[REDACTED]' })
          expect(/^[A-Za-z0-9_-]{32}Aa1!$/.test(observed.at(-1) ?? ''), 'Generated password contract').toBe(true)
          for (const value of observed.filter(v => v.length >= 36))
            expect(secret.output.includes(value), 'Generated secret leaked').toBe(false)
          expect(
            (await readdir(path.join(secret.cwd, 'test-results'))).filter(
              n => n.endsWith('.png') || n.endsWith('.zip'),
            ),
          ).toEqual([])
        }
        expect(new Set(observed.filter(v => v.length >= 36)).size).toBe(2)
        const wrong = await run(
          'secret-wrong-target',
          [
            open,
            generate,
            log('generatedPassword'),
            ['browser.input.fill.input.with.stored.value', { fieldName: '#plain', variableName: 'generatedPassword' }],
          ],
          1,
        )
        expect(wrong.result.cases[0].status).toBe('error')
        await scanSecrets(wrong.cwd)
        const taint = await run(
          'secret-derived-storage',
          [
            ...secretActions.slice(0, 4),
            ['browser.store.store.element.text', { elementName: '#echo', variableName: 'plainEcho' }],
          ],
          1,
        )
        expect(taint.result.cases[0].status).toBe('error')
        await scanSecrets(taint.cwd)
        const changed = await run('secret-mismatch', [...secretActions.slice(0, 4), equals('#status', 'wrong')], 1)
        expect(changed.result.cases[0].status).toBe('failed')
        await scanSecrets(changed.cwd)
        for (const value of observed.filter(v => v.length >= 36))
          expect(changed.output.includes(value), 'Generated secret leaked').toBe(false)
      } finally {
        server.closeAllConnections()
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    }, 300000)
  },
)
