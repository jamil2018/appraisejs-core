import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { artifactStagingFunctions } from './playwright-artifact-staging'
import { parsePlaywrightNativeResult } from './playwright-result'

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
    { elementName: '#uploaded', elementText: 'sample.txt:12', shouldEqual: true },
  ],
  clickAndStore,
  storedFilename,
  ['browser.mouse.click', { target: '#later' }],
  waitEvent,
  storedFilename,
  screenshot,
  elementShot,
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
  for (const d of Object.values(artifactStagingFunctions)) expect(actions).toContain('async function ' + d.name)
  expect(spec).toContain('test.info().outputPath(...segments)')
  expect(actions).toContain("state.outputPath('native-artifacts',artifactUUID(),filename)")
  expect(actions).not.toContain('input.filePath')
  expect(actions).not.toContain('input.targetPath')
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
      <input id="upload" type="file" onchange="document.getElementById('uploaded').textContent=this.files[0].name+':'+this.files[0].size">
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
        for (const f of artifact.files) {
          const p = path.join(root, f.path)
          await mkdir(path.dirname(p), { recursive: true })
          await writeFile(p, f.source)
        }
        const execution = await exec(process.execPath, [path.resolve('node_modules/@playwright/test/cli.js'), 'test'], {
          cwd: root,
          timeout: 90000,
          env: {
            ...process.env,
            NODE_PATH: path.resolve('node_modules'),
            APPRAISE_ALLOW_CHANGES: 'true',
            APPRAISE_BASE_URL: 'http://127.0.0.1:' + addr.port,
          },
        }).then(
          result => ({ code: 0, ...result }),
          error => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
        )
        expect(execution.code, execution.stdout + '\n' + execution.stderr).toBe(1)
        const reportText = await readFile(path.join(root, 'test-results/report.json'), 'utf8')
        const projected = parsePlaywrightNativeResult({
          reportText,
          exitCode: 1,
          expectedCases: cases.map(c => ({ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) })),
        })
        expect(projected.cases.map(c => c.status)).toEqual(['passed', 'failed', 'error', 'error', 'error'])
        expect(projected.cases[0].steps.every(s => s.status === 'passed')).toBe(true)
        expect(projected.cases.slice(1).every(c => c.steps.slice(0, -1).every(s => s.status === 'passed'))).toBe(true)
        const files = (await walkFiles(path.join(root, 'test-results'))).filter(p =>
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
        for (const f of artifact.files) expect(await readFile(path.join(root, f.path), 'utf8')).toBe(f.source)
      } finally {
        server.closeAllConnections()
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    }, 180000)
  },
)
