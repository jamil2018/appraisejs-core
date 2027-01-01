import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { prepareSeleniumArtifact } from './selenium'
import { parseSeleniumNativeResult } from './selenium-result'
const exec = promisify(execFile)
const action = { id: 'action', version: '1', definitionHash: 'sha256:' + '1'.repeat(64) }
const s = (stepId: string, operationId: string, inputs: Record<string, string | number | boolean> = {}) => ({
  stepId,
  operationId,
  inputs,
  action,
  version: '1' as const,
})
const open = (url = '/') => s('open', 'browser.navigation.goto', { url })
const c = (caseId: string, steps: ReturnType<typeof s>[]) => ({
  caseId,
  scenarioRevisionId: 'rev-' + caseId,
  title: caseId,
  steps,
})
const cases = [
  c('good', [
    open(),
    s('page', 'browser.data.diagnostics.capture.page.screenshot', { variableName: 'page' }),
    s('element', 'browser.pointer.capture.element.screenshot', { variableName: 'element', elementName: '#picture' }),
    s('download', 'browser.downloads.click.and.wait.for.download', {
      elementName: '#small',
      filenameVariable: 'name',
      pathVariable: 'file',
    }),
    s('name', 'browser.download.assertion.assert.downloaded.filename', {
      variableName: 'name',
      expected: 'fixture.txt',
    }),
    s('exists', 'browser.download.assertion.assert.download.path.available', { variableName: 'file' }),
    s('upload', 'browser.forms.upload.stored.file', { elementName: '#upload', variableName: 'file' }),
    s('read', 'browser.synchronization.wait.for.element.text', { elementName: '#result', expectedText: 'owned bytes' }),
    s('store', 'browser.downloads.click.and.store.download', { elementName: '#small', variableName: 'download' }),
    s('stored-name', 'browser.download.assertion.assert.stored.download.filename', {
      variableName: 'download',
      expected: 'fixture.txt',
    }),
    s('timer', 'browser.mouse.click', { target: '#timer' }),
    s('future', 'browser.downloads.wait.for.download.event', { variableName: 'future' }),
    s('future-name', 'browser.download.assertion.assert.stored.download.filename', {
      variableName: 'future',
      expected: 'fixture.txt',
    }),
  ]),
  c('isolation', [
    open(),
    s('foreign', 'browser.forms.upload.stored.file', { elementName: '#upload', variableName: 'file' }),
  ]),
  c('oversize-download', [
    open(),
    s('oversize', 'browser.downloads.click.and.store.download', { elementName: '#big', variableName: 'huge' }),
  ]),
  c('oversize-screenshot', [
    open('/large-page'),
    s('oversize', 'browser.data.diagnostics.capture.page.screenshot', { variableName: 'huge' }),
  ]),
  c('wrong-filename', [
    open(),
    s('download', 'browser.downloads.click.and.wait.for.download', {
      elementName: '#small',
      filenameVariable: 'name',
      pathVariable: 'file',
    }),
    s('wrong', 'browser.download.assertion.assert.downloaded.filename', {
      variableName: 'name',
      expected: 'wrong.txt',
    }),
  ]),
  c('screens-only', [
    open(),
    s('page', 'browser.data.diagnostics.capture.page.screenshot', { variableName: 'page' }),
    s('element', 'browser.pointer.capture.element.screenshot', { elementName: '#picture', variableName: 'element' }),
  ]),
  c('external-download', [
    open(),
    s('external', 'browser.downloads.click.and.store.download', { elementName: '#external', variableName: 'external' }),
  ]),
]
it.skipIf(!process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH)(
  'stages real native per-case screenshots and downloads, isolates upload, rejects oversized artifacts and exact changed filename',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'selenium-artifacts-'))
    let downloadHits = 0,
      externalHits = 0
    const external = createServer((_req, res) => {
      externalHits++
      res.end('must not be reached')
    })
    await new Promise<void>(resolve => external.listen(0, '127.0.0.1', resolve))
    const outside = external.address()
    if (!outside || typeof outside === 'string') throw Error('No external fixture')
    const outsideUrl = 'http://127.0.0.1:' + outside.port
    const server = createServer((req, res) => {
      if (req.url === '/redirect-download') {
        res.writeHead(302, { Location: outsideUrl + '/external' }).end()
        return
      }
      if (req.url === '/small' || req.url === '/big') {
        downloadHits++
        const bytes = req.url === '/small' ? Buffer.from('owned bytes') : Buffer.alloc(17 * 1024 * 1024, 65)
        res
          .writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': 'attachment; filename="fixture.txt"',
            'Content-Length': bytes.length,
          })
          .end(bytes)
      } else {
        res.setHeader('Content-Type', 'text/html')
        res.end(
          `<!doctype html><style>body{height:${req.url === '/large-page' ? 50000 : 1400}px}#picture{width:100px;height:80px;background:#456}</style><div id="picture"></div><a id="small" href="/small">Small</a><a id="big" href="/big">Big</a><a id="external" href="/redirect-download">External</a><input type="file" id="upload"><div id="result"></div><button id="timer" onclick="setTimeout(()=>document.getElementById('small').click(),750)">Delayed download</button><script>document.getElementById('upload').addEventListener('change',async e=>document.getElementById('result').textContent=await e.target.files[0].text())</script>`,
        )
      }
    })
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw Error('No fixture address')
      const artifact = prepareSeleniumArtifact({ changesData: true, cases })
      const args = artifact.entrypoint.slice(1)
      const expectedCases = cases.map(c => ({ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) }))
      for (const label of ['managed', 'exported']) {
        const cwd = path.join(root, label)
        for (const file of artifact.files) {
          const out = path.join(cwd, file.path)
          await mkdir(path.dirname(out), { recursive: true })
          await writeFile(out, file.source)
        }
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, timeout: 120000 })
        const run = (policy: string, filteredArgs = args) =>
          exec(process.execPath, filteredArgs, {
            cwd,
            env: {
              ...process.env,
              APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port,
              APPRAISE_ALLOW_CHANGES: 'true',
              APPRAISE_NATIVE_POLICY: policy,
              APPRAISE_NATIVE_ALLOW_MUTATIONS: '',
            },
            timeout: 120000,
            maxBuffer: 8 * 1024 * 1024,
          }).then(
            r => ({ ...r, code: 0 }),
            error => ({ stdout: String(error.stdout), stderr: String(error.stderr), code: error.code }),
          )
        const refused = await run(
          '',
          args.filter(
            arg =>
              !arg.startsWith('tests/') ||
              arg === 'tests/' + createHash('sha256').update('good').digest('hex') + '.test.cjs',
          ),
        )
        expect(refused.code, refused.stdout + '\n' + refused.stderr).toBe(1)
        expect(refused.stdout).toContain('downloads require the qualified HTTP loopback')
        expect(downloadHits).toBe(label === 'managed' ? 0 : 5)
        const result = await run('1')
        expect(result.code, result.stdout + '\n' + result.stderr).toBe(1)
        const parsed = parseSeleniumNativeResult({ reportText: result.stdout, exitCode: result.code, expectedCases })
        expect(parsed.cases[0], result.stdout + '\n' + result.stderr).toMatchObject({
          caseId: 'good',
          status: 'passed',
        })
        expect(parsed.cases[1]).toMatchObject({
          status: 'error',
          steps: [
            { status: 'passed' },
            { status: 'error', error: expect.stringContaining('not an owned download artifact') },
          ],
        })
        expect(parsed.cases[2]).toMatchObject({
          status: 'error',
          steps: [{ status: 'passed' }, { status: 'error', error: expect.stringMatching(/limit/i) }],
        })
        expect(parsed.cases[3]).toMatchObject({
          status: 'error',
          steps: [{ status: 'passed' }, { status: 'error', error: expect.stringContaining('pixel limit') }],
        })
        expect(parsed.cases[4]).toMatchObject({ status: 'failed' })
        expect(parsed.cases[5]).toMatchObject({ status: 'passed' })
        expect(parsed.cases[6]).toMatchObject({ status: 'error' })
        expect(externalHits).toBe(0)
        const noPolicyScreens = await run(
          '',
          args.filter(
            arg =>
              !arg.startsWith('tests/') ||
              arg === 'tests/' + createHash('sha256').update('screens-only').digest('hex') + '.test.cjs',
          ),
        )
        expect(noPolicyScreens.code, noPolicyScreens.stdout + '\n' + noPolicyScreens.stderr).toBe(0)
        expect(
          parseSeleniumNativeResult({
            reportText: noPolicyScreens.stdout,
            exitCode: 0,
            expectedCases: [expectedCases[5]],
          }).cases[0]?.status,
        ).toBe('passed')
        const dirs = (await readdir(cwd)).filter(n => n.startsWith('native-artifacts-'))
        const receipts = []
        for (const dir of dirs) {
          const names = await readdir(path.join(cwd, dir))
          // Policy denials may leave an empty private output directory, but
          // never publish a manifest or retain browser quarantine contents.
          if (!names.includes('manifest.json')) {
            expect(names).toEqual([])
            continue
          }
          receipts.push({ dir, manifest: JSON.parse(await readFile(path.join(cwd, dir, 'manifest.json'), 'utf8')) })
        }
        expect(receipts.filter(r => r.manifest.caseId === 'screens-only')).toHaveLength(2)
        const good = receipts.find(r => r.manifest.caseId === 'good')!
        expect(good.manifest.items).toHaveLength(5)
        expect(receipts.find(r => r.manifest.caseId === 'oversize-download')?.manifest.items).toHaveLength(0)
        const ids = new Set()
        for (const entry of receipts) {
          expect(await readdir(path.join(cwd, entry.dir))).not.toContain('quarantine')
          for (const item of entry.manifest.items) {
            expect(ids.has(item.id)).toBe(false)
            ids.add(item.id)
            const staged = await readFile(path.join(cwd, entry.dir, item.id, item.filename))
            expect(staged.length).toBe(item.bytes)
            expect(createHash('sha256').update(staged).digest('hex')).toBe(item.sha256)
            if (item.type === 'screenshot') {
              expect(staged.toString('hex', 0, 8)).toBe('89504e470d0a1a0a')
              expect(staged.readUInt32BE(20)).toBeGreaterThanOrEqual(80)
            } else expect(staged.toString()).toBe('owned bytes')
          }
        }
        const [page, element] = good.manifest.items
        const png = await readFile(path.join(cwd, good.dir, page.id, page.filename))
        expect(png.readUInt32BE(20)).toBeGreaterThanOrEqual(1400)
        const el = await readFile(path.join(cwd, good.dir, element.id, element.filename))
        expect([el.readUInt32BE(16), el.readUInt32BE(20)]).toEqual([100, 80])
        for (const file of artifact.files) expect(await readFile(path.join(cwd, file.path), 'utf8')).toBe(file.source)
      }
    } finally {
      server.closeAllConnections()
      external.closeAllConnections()
      await Promise.all([
        new Promise<void>(resolve => server.close(() => resolve())),
        new Promise<void>(resolve => external.close(() => resolve())),
      ])
      await rm(root, { recursive: true, force: true })
    }
  },
  360000,
)
