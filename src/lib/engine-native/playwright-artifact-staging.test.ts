import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import net from 'node:net'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile, stat, lstat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { artifactStagingFunctions } from './playwright-artifact-staging'
import {
  parsePlaywrightNativeResult,
  parsePlaywrightNativeArtifactEvidence,
  type PlaywrightNativeArtifactReceipt,
} from './playwright-result'

const exec = promisify(execFile)
type Action = [string, PlaywrightArtifactStep['inputs']]
const open: Action = ['browser.navigation.goto', { url: '/' }]
const clickDownload: Action = [
  'browser.downloads.click.and.wait.for.download',
  { elementName: '#download', filenameVariable: 'filename', pathVariable: 'filePath' },
]
const clickAndStore: Action = [
  'browser.downloads.click.and.store.download',
  { elementName: '#download', variableName: 'downloadObject' },
]
const waitEvent: Action = ['browser.downloads.wait.for.download.event', { variableName: 'downloadObject' }]
const storedFilename: Action = [
  'browser.download.assertion.assert.stored.download.filename',
  { variableName: 'downloadObject', expected: 'sample.txt' },
]
const assertFilename: Action = [
  'browser.download.assertion.assert.downloaded.filename',
  { variableName: 'filename', expected: 'sample.txt' },
]
const assertPath: Action = ['browser.download.assertion.assert.download.path.available', { variableName: 'filePath' }]
const upload: Action = ['browser.forms.upload.stored.file', { elementName: '#upload', variableName: 'filePath' }]
const screenshot: Action = ['browser.data.diagnostics.capture.page.screenshot', { variableName: 'pageCapture' }]
const elementShot: Action = [
  'browser.pointer.capture.element.screenshot',
  { elementName: '#content', variableName: 'elementCapture' },
]
const correct: Action[] = [
  open,
  clickDownload,
  assertFilename,
  assertPath,
  upload,
  [
    'browser.text.assertion.assert.element.equals.text',
    { elementName: '#uploaded', elementText: 'sample.txt:12:hello bytes!', shouldEqual: true },
  ],
  clickAndStore,
  storedFilename,
  ['browser.mouse.click', { target: '#later' }],
  waitEvent,
  storedFilename,
  screenshot,
  elementShot,
  ['browser.data.diagnostics.log.stored.variable', { variableName: 'filePath' }],
  ['browser.data.diagnostics.log.stored.variable', { variableName: 'pageCapture' }],
]
function scenario(caseId: string, actions: Action[]) {
  return {
    caseId,
    scenarioRevisionId: 'rev-1',
    title: 'Native bounded artifact staging',
    steps: actions.map(([operationId, inputs], i) => ({
      operationId,
      inputs,
      version: '1' as const,
      stepId: 'step-' + i,
      action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
    })),
  }
}
it('emits only reviewed native functions and per-case output paths, refuses arbitrary uploads and saves', () => {
  const a = preparePlaywrightArtifact({ cases: [scenario('good', correct)] })
  const actions = a.files.find(x => x.path === 'actions.cjs')!.source
  const spec = a.files.find(x => x.path.endsWith('.spec.cjs'))!.source
  for (const d of Object.values(artifactStagingFunctions).filter(
    d => !['uploadReviewedFixture', 'saveDownloadToOwnedDestination'].includes(d.name),
  ))
    expect(actions).toContain('async function ' + d.name)
  expect(spec).toContain('test.info().outputPath(...segments)')
  expect(actions).toContain("state.outputPath('native-artifacts',artifactId,filename)")
  expect(spec).not.toContain('input.filePath')
  expect(spec).not.toContain('input.targetPath')
  for (const [id, inputs] of [
    ['browser.forms.upload.file', { elementName: '#upload', filePath: '/unowned.txt' }],
    ['browser.downloads.save.download.to.path', { downloadVariable: 'downloadObject', targetPath: '../escape.txt' }],
    [
      'browser.downloads.click.and.wait.for.download',
      { elementName: '#download', filenameVariable: 'same', pathVariable: 'same' },
    ],
    [
      'browser.downloads.click.and.wait.for.download',
      { elementName: '#download', filenameVariable: 'secret', pathVariable: 'safe' },
    ],
  ] as Action[])
    expect(() => preparePlaywrightArtifact({ cases: [scenario('bad', [open, [id, inputs]])] })).toThrow()
})
it('validates exact case/step/ID/path/size/hash shape and rejects forged or missing native artifact manifests', () => {
  const artifactId = randomUUID()
  const receipt: PlaywrightNativeArtifactReceipt = {
    caseId: 'case',
    stepId: 'capture',
    artifactId,
    kind: 'screenshot',
    relativePath: 'test-results/case-dir/native-artifacts/' + artifactId + '/screenshot.png',
    fileName: 'screenshot.png',
    size: 8,
    sha256: 'sha256:' + 'a'.repeat(64),
  }
  const expectedCases = [{ caseId: 'case', stepIds: ['capture'] }]
  const expectedArtifactSteps = [{ caseId: 'case', stepId: 'capture', kind: 'screenshot' as const }]
  const make = (receipts: unknown[], passed = true) => {
    const annotations = [
      { type: 'appraise.caseId', description: 'case' },
      ...receipts.map(value => ({ type: 'appraise.artifactReceipt', description: JSON.stringify(value) })),
    ]
    const error = { message: 'synthetic capture failure' }
    const reportText = JSON.stringify({
      errors: [],
      suites: [
        {
          specs: [
            {
              title: 'case: fixture',
              tests: [
                {
                  annotations,
                  expectedStatus: 'passed',
                  status: passed ? 'expected' : 'unexpected',
                  results: [
                    {
                      status: passed ? 'passed' : 'failed',
                      retry: 0,
                      duration: 1,
                      annotations,
                      errors: passed ? [] : [error],
                      ...(passed ? {} : { error }),
                      steps: [{ title: 'capture', duration: 1, ...(passed ? {} : { error }) }],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    })
    return { reportText, exitCode: passed ? 0 : 1, expectedCases, expectedArtifactSteps }
  }
  expect(parsePlaywrightNativeArtifactEvidence(make([receipt])).cases).toEqual([
    { caseId: 'case', artifacts: [receipt] },
  ])
  expect(parsePlaywrightNativeArtifactEvidence(make([], false)).cases).toEqual([{ caseId: 'case', artifacts: [] }])
  for (const bad of [
    { ...receipt, caseId: 'other' },
    { ...receipt, stepId: 'unknown' },
    { ...receipt, relativePath: '/tmp/file' },
    { ...receipt, relativePath: 'test-results/../native-artifacts/' + artifactId + '/screenshot.png' },
    { ...receipt, artifactId: randomUUID() },
    { ...receipt, relativePath: 'test-results/case-dir/native-artifacts/' + artifactId + '/different.png' },
    { ...receipt, size: 17 * 1024 * 1024 },
    { ...receipt, sha256: 'wrong' },
    {
      ...receipt,
      kind: 'download',
      fileName: 'NUL.txt',
      relativePath: 'test-results/case-dir/native-artifacts/' + artifactId + '/NUL.txt',
    },
    {
      ...receipt,
      kind: 'download',
      fileName: 'tail.',
      relativePath: 'test-results/case-dir/native-artifacts/' + artifactId + '/tail.',
    },
    { ...receipt, kind: 'download' },
  ])
    expect(() => parsePlaywrightNativeArtifactEvidence(make([bad]))).toThrow()
  expect(() => parsePlaywrightNativeArtifactEvidence(make([receipt, receipt]))).toThrow()
  expect(() => parsePlaywrightNativeArtifactEvidence(make([]))).toThrow()
  expect(() => parsePlaywrightNativeArtifactEvidence(make([receipt], false))).toThrow()
})

async function walkFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const files: string[] = []
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) files.push(...(await walkFiles(p)))
    else if (e.isFile()) files.push(p)
  }
  return files
}
describe.skipIf(process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF !== '1')(
  'physical bounded native artifacts',
  () => {
    it('stages real native download bytes/screenshots, uploads only their owned path, rejects wrong filename, arbitrary text and oversize', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-pw-native-files-'))
      const content = 'hello bytes!'
      const server = createServer((req, res) => {
        if (req.url === '/file' || req.url === '/large') {
          res.setHeader('Content-Type', 'application/octet-stream')
          res.setHeader(
            'Content-Disposition',
            'attachment; filename="' + (req.url === '/large' ? 'large.bin' : 'sample.txt') + '"',
          )
          res.end(req.url === '/large' ? Buffer.alloc(17 * 1024 * 1024, 65) : content)
          return
        }
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(`<!doctype html><title>Artifact fixture</title>
      <a id="download" href="/file" download>Download</a><a id="large" href="/large" download>Oversize</a>
      <button id="later" onclick="setTimeout(()=>document.getElementById('download').click(),1200)">Later</button>
      <p id="content">Fixture content</p><p id="unowned">../not-owned.txt</p>
      <input id="upload" type="file" onchange="const f=this.files[0];f.text().then(t=>document.getElementById('uploaded').textContent=f.name+':'+f.size+':'+t)">
      <p id="uploaded"></p>`)
      })
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(0, '127.0.0.1', resolve)
        })
        const addr = server.address()
        if (!addr || typeof addr === 'string') throw Error('Missing fixture address')
        const cases = [
          scenario('correct', correct),
          scenario('wrong-filename', [
            open,
            clickDownload,
            [
              'browser.download.assertion.assert.downloaded.filename',
              { variableName: 'filename', expected: 'wrong.txt' },
            ],
          ]),
          scenario('unowned', [
            open,
            ['browser.store.store.element.text', { elementName: '#unowned', variableName: 'filePath' }],
            upload,
          ]),
          scenario('oversize', [
            open,
            [
              'browser.downloads.click.and.wait.for.download',
              { elementName: '#large', filenameVariable: 'filename', pathVariable: 'filePath' },
            ],
          ]),
          scenario('typed-screenshot', [
            open,
            screenshot,
            ['browser.input.fill.input.with.stored.value', { fieldName: '#upload', variableName: 'pageCapture' }],
          ]),
        ]
        const artifact = preparePlaywrightArtifact({ cases })
        const expectedArtifactSteps = cases.flatMap(c =>
          c.steps.flatMap<{ caseId: string; stepId: string; kind: 'screenshot' | 'download' }>(s => {
            if (
              [
                'browser.downloads.click.and.wait.for.download',
                'browser.downloads.click.and.store.download',
                'browser.downloads.wait.for.download.event',
              ].includes(s.operationId)
            )
              return [{ caseId: c.caseId, stepId: s.stepId, kind: 'download' as const }]
            if (
              [
                'browser.data.diagnostics.capture.page.screenshot',
                'browser.pointer.capture.element.screenshot',
              ].includes(s.operationId)
            )
              return [{ caseId: c.caseId, stepId: s.stepId, kind: 'screenshot' as const }]
            return []
          }),
        )
        for (const mode of ['managed', 'exported']) {
          const cwd = path.join(root, mode)
          for (const f of artifact.files) {
            const p = path.join(cwd, f.path)
            await mkdir(path.dirname(p), { recursive: true })
            await writeFile(p, f.source)
          }
          const execution = await exec(
            process.execPath,
            [path.resolve('node_modules/@playwright/test/cli.js'), 'test'],
            {
              cwd,
              timeout: 90000,
              env: {
                ...process.env,
                NODE_PATH: path.resolve('node_modules'),
                APPRAISE_ALLOW_CHANGES: 'true',
                APPRAISE_BASE_URL: 'http://127.0.0.1:' + addr.port,
                APPRAISE_NATIVE_POLICY: mode === 'managed' ? '1' : '',
                APPRAISE_NATIVE_PERMISSION_MODE: '',
              },
            },
          ).then(
            result => ({ code: 0, ...result }),
            error => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
          )
          expect(execution.code, execution.stdout + '\n' + execution.stderr).toBe(1)
          const reportText = await readFile(path.join(cwd, 'test-results/report.json'), 'utf8')
          const input = {
            reportText,
            exitCode: 1,
            expectedCases: cases.map(c => ({ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) })),
            expectedArtifactSteps,
            requireManagedPolicy: mode === 'managed',
          }
          const projected = parsePlaywrightNativeResult(input)
          const evidence = parsePlaywrightNativeArtifactEvidence(input)
          expect(projected.cases.map(c => c.status)).toEqual(['passed', 'failed', 'error', 'error', 'error'])
          expect(projected.cases[0].steps.every(s => s.status === 'passed')).toBe(true)
          expect(projected.cases[0].steps.slice(-2).map(s => s.diagnostic)).toEqual([
            { type: 'artifactPath', value: '[REDACTED]' },
            { type: 'screenshot', value: '[REDACTED]' },
          ])
          expect(projected.cases.slice(1).every(c => c.steps.slice(0, -1).every(s => s.status === 'passed'))).toBe(true)
          const files = (await walkFiles(path.join(cwd, 'test-results'))).filter(p =>
            p.includes(path.sep + 'native-artifacts' + path.sep),
          )
          expect(files.filter(p => path.basename(p) === 'sample.txt')).toHaveLength(4)
          expect(files.filter(p => path.basename(p) === 'screenshot.png')).toHaveLength(3)
          expect(files.some(p => path.basename(p) === 'large.bin')).toBe(false)
          for (const p of files) {
            expect((await stat(p)).size).toBeLessThanOrEqual(16 * 1024 * 1024)
            const bytes = await readFile(p)
            if (path.basename(p) === 'sample.txt') expect(bytes.toString()).toBe(content)
            else expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
          }
          expect(evidence.cases.map(c => c.artifacts.length)).toEqual([5, 1, 0, 0, 1])
          const receipts = evidence.cases.flatMap(c => c.artifacts)
          expect(receipts.map(r => path.resolve(cwd, r.relativePath)).sort()).toEqual(files.sort())
          for (const receipt of receipts) {
            const p = path.join(cwd, receipt.relativePath)
            const info = await lstat(p)
            expect(info.isSymbolicLink()).toBe(false)
            expect(info.nlink).toBe(1)
            expect(info.size).toBe(receipt.size)
            const bytes = await readFile(p)
            expect('sha256:' + createHash('sha256').update(bytes).digest('hex')).toBe(receipt.sha256)
          }
          for (const f of artifact.files) expect(await readFile(path.join(cwd, f.path), 'utf8')).toBe(f.source)
        }
      } finally {
        server.closeAllConnections()
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    }, 180000)
  },
)

describe.skipIf(process.platform === 'win32' || process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF !== '1')(
  'cancelled native staged output custody',
  () => {
    it('never emits a completed file receipt while an actual download is still partial', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-pw-cancel-file-'))
      const cancelFile = path.join(root, 'cancel.signal'),
        socketPath = path.join(root, 'life.sock')
      const events: Array<{ type: string; id: string }> = []
      let partialHit = false
      let signalComplete = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const lifecycle = net.createServer(socket => {
        let text = ''
        socket.setEncoding('utf8')
        socket.on('data', chunk => {
          text += chunk
          if (text.endsWith('\n')) {
            const event = JSON.parse(text)
            events.push(event)
            socket.end(JSON.stringify({ type: 'ack', id: event.id }) + '\n')
          }
        })
      })
      const server = createServer((req, res) => {
        if (req.url === '/slow') {
          partialHit = true
          res.writeHead(200, {
            'content-type': 'application/octet-stream',
            'content-disposition': 'attachment; filename="partial.bin"',
          })
          res.write(Buffer.alloc(1024, 65))
          timer = setTimeout(() => {
            void writeFile(cancelFile, '').then(() => {
              signalComplete = true
            })
          }, 200)
          return
        }
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end('<!doctype html><a id="slow" href="/slow" download>Partial</a>')
      })
      try {
        await Promise.all([
          new Promise<void>((resolve, reject) => {
            lifecycle.once('error', reject)
            lifecycle.listen(socketPath, resolve)
          }),
          new Promise<void>((resolve, reject) => {
            server.once('error', reject)
            server.listen(0, '127.0.0.1', resolve)
          }),
        ])
        const addr = server.address()
        if (!addr || typeof addr === 'string') throw Error('Missing fixture address')
        const c = scenario('cancelled', [
          open,
          ['browser.downloads.click.and.store.download', { elementName: '#slow', variableName: 'downloadObject' }],
          storedFilename,
        ])
        const artifact = preparePlaywrightArtifact({ cases: [c] })
        const cwd = path.join(root, 'artifact')
        for (const f of artifact.files) {
          const p = path.join(cwd, f.path)
          await mkdir(path.dirname(p), { recursive: true })
          await writeFile(p, f.source)
        }
        const execution = await exec(process.execPath, [path.resolve('node_modules/@playwright/test/cli.js'), 'test'], {
          cwd,
          timeout: 30000,
          env: {
            ...process.env,
            NODE_PATH: path.resolve('node_modules'),
            APPRAISE_ALLOW_CHANGES: 'true',
            APPRAISE_BASE_URL: 'http://127.0.0.1:' + addr.port,
            APPRAISE_NATIVE_POLICY: '1',
            APPRAISE_NATIVE_PERMISSION_MODE: '',
            APPRAISE_NATIVE_CANCEL_FILE: cancelFile,
            APPRAISE_NATIVE_LIFECYCLE_SOCKET: socketPath,
          },
        }).then(
          r => ({ code: 0, ...r }),
          error => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
        )
        expect(execution.code, execution.stdout + '\n' + execution.stderr).toBe(1)
        expect(partialHit).toBe(true)
        expect(signalComplete).toBe(true)
        expect(events.map(e => e.type)).toEqual(['launch', 'closed'])
        expect(events[0].id).toBe(events[1].id)
        const reportText = await readFile(path.join(cwd, 'test-results/report.json'), 'utf8')
        const input = {
          reportText,
          exitCode: 1,
          expectedCases: [{ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) }],
          expectedArtifactSteps: [{ caseId: c.caseId, stepId: 'step-1', kind: 'download' as const }],
          requireManagedPolicy: true,
        }
        expect(parsePlaywrightNativeResult(input).cases[0].status).toBe('error')
        expect(parsePlaywrightNativeArtifactEvidence(input).cases).toEqual([{ caseId: c.caseId, artifacts: [] }])
        expect((await walkFiles(path.join(cwd, 'test-results'))).some(p => path.basename(p) === 'partial.bin')).toBe(
          false,
        )
        for (const f of artifact.files) expect(await readFile(path.join(cwd, f.path), 'utf8')).toBe(f.source)
      } finally {
        if (timer) clearTimeout(timer)
        server.closeAllConnections()
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        if (lifecycle.listening) await new Promise<void>(resolve => lifecycle.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    }, 45000)
  },
)
