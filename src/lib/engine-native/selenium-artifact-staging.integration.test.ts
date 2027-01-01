import { createServer } from 'node:http'
import { createServer as createSocketServer } from 'node:net'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile, link } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { prepareSeleniumArtifact } from './selenium'
import {
  parseSeleniumNativeArtifactEvidence,
  parseSeleniumBrowserLifecycle,
  parseSeleniumNativeResult,
} from './selenium-result'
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
        const nativeInput = { reportText: result.stdout, exitCode: result.code, expectedCases }
        const parsed = parseSeleniumNativeResult(nativeInput)
        const producers = cases.flatMap(c =>
          c.steps.flatMap<{ caseId: string; stepId: string; kind: 'screenshot' | 'download' }>(step => {
            if (step.operationId.includes('screenshot'))
              return [{ caseId: c.caseId, stepId: step.stepId, kind: 'screenshot' as const }]
            if (
              [
                'browser.downloads.click.and.store.download',
                'browser.downloads.click.and.wait.for.download',
                'browser.downloads.wait.for.download.event',
              ].includes(step.operationId)
            )
              return [{ caseId: c.caseId, stepId: step.stepId, kind: 'download' as const }]
            return []
          }),
        )
        const nativeArtifacts = parseSeleniumNativeArtifactEvidence({
          ...nativeInput,
          expectedArtifactSteps: producers,
        })
        expect(
          nativeArtifacts.find(row => row.caseId === 'good')?.artifacts.map(item => [item.stepId, item.kind]),
        ).toEqual([
          ['page', 'screenshot'],
          ['element', 'screenshot'],
          ['download', 'download'],
          ['store', 'download'],
          ['future', 'download'],
        ])
        expect(
          nativeArtifacts.find(row => row.caseId === 'wrong-filename')?.artifacts.map(item => item.stepId),
        ).toEqual(['download'])
        expect(nativeArtifacts.find(row => row.caseId === 'oversize-download')?.artifacts).toEqual([])
        expect(nativeArtifacts.find(row => row.caseId === 'oversize-screenshot')?.artifacts).toEqual([])
        expect(nativeArtifacts.find(row => row.caseId === 'isolation')?.artifacts).toEqual([])
        expect(nativeArtifacts.find(row => row.caseId === 'external-download')?.artifacts).toEqual([])
        for (const row of nativeArtifacts)
          for (const receipt of row.artifacts) {
            const bytes = await readFile(path.join(cwd, receipt.relativePath))
            expect(bytes.length).toBe(receipt.size)
            expect('sha256:' + createHash('sha256').update(bytes).digest('hex')).toBe(receipt.sha256)
            expect(receipt.relativePath.split('/')[1]).toBe(receipt.artifactId)
          }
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
        const noPolicyArtifactEvidence = parseSeleniumNativeArtifactEvidence({
          reportText: noPolicyScreens.stdout,
          exitCode: 0,
          expectedCases: [expectedCases[5]],
          expectedArtifactSteps: producers.filter(item => item.caseId === 'screens-only'),
        })
        expect(noPolicyArtifactEvidence[0].artifacts).toHaveLength(2)
        for (const item of noPolicyArtifactEvidence[0].artifacts) {
          const actual = await readFile(path.join(cwd, item.relativePath))
          expect('sha256:' + createHash('sha256').update(actual).digest('hex')).toBe(item.sha256)
          expect(actual.length).toBe(item.size)
        }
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
        // Re-use actual captured bytes and the retained runtime verifier in
        // an isolated helper invocation: a valid-looking metadata packet is
        // insufficient when the file has changed or is multiply linked.
        const captured = nativeArtifacts.find(row => row.caseId === 'good')!.artifacts[0]
        const ownedFile = path.join(cwd, captured.relativePath),
          original = await readFile(ownedFile)
        const probe = async () =>
          exec(
            process.execPath,
            [
              '-e',
              `
          const actions=require('./actions.cjs'),path=require('node:path')
          const item=JSON.parse(process.env.FIXTURE_ITEM)
          const file=path.join(process.cwd(),item.relativePath)
          const context={signal:new AbortController().signal,artifacts:{caseId:item.caseId,root:path.dirname(path.dirname(file)),activeStep:{stepId:item.stepId},items:new Map([[item.artifactId,{id:item.artifactId,filename:item.fileName,bytes:item.size,sha256:item.sha256.slice(7),file,type:'screenshot',stepId:item.stepId,committed:false}]])}}
          actions.verifyArtifactStep(context,item.stepId).then(()=>{process.exitCode=9},()=>console.log('rejected'))
        `,
            ],
            { cwd, env: { ...process.env, FIXTURE_ITEM: JSON.stringify(captured) }, timeout: 10000 },
          )
        const changed = Buffer.from(original)
        changed[changed.length - 1] ^= 1
        await writeFile(ownedFile, changed)
        expect((await probe()).stdout.trim()).toBe('rejected')
        await writeFile(ownedFile, original)
        const hardlink = path.join(path.dirname(ownedFile), 'owned-hardlink.png')
        await link(ownedFile, hardlink)
        expect((await probe()).stdout.trim()).toBe('rejected')
        await rm(hardlink)
        expect(await readFile(ownedFile)).toEqual(original)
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

it.skipIf(!process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH || process.platform === 'win32')(
  'retains only previously passed native staged artifact evidence after cooperative cancellation',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'selenium-artifact-cancel-'))
    const lifecyclePath = path.join(root, 'life.sock'),
      cancelPath = path.join(root, 'cancel')
    let held = false,
      nextHits = 0
    const lifecycle: Array<{ type: string; id: string }> = []
    const server = createServer((req, res) => {
      if (req.url === '/hold') {
        held = true
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.write('<!doctype html><title>Held response</title>')
        return
      }
      if (req.url === '/next') nextHits++
      res.setHeader('Content-Type', 'text/html')
      res.end('<!doctype html><h1>Owned screenshot</h1>')
    })
    const life = createSocketServer(socket => {
      let data = ''
      socket.setEncoding('utf8')
      socket.on('data', chunk => {
        data += chunk
        if (data.endsWith('\n')) {
          const event = JSON.parse(data)
          lifecycle.push(event)
          socket.end(JSON.stringify({ type: 'ack', id: event.id }) + '\n')
        }
      })
    })
    try {
      await Promise.all([
        new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)),
        new Promise<void>(resolve => life.listen(lifecyclePath, resolve)),
      ])
      const address = server.address()
      if (!address || typeof address === 'string') throw Error('No owned fixture')
      const artifact = prepareSeleniumArtifact({
        cases: [
          c('cancel-partial', [
            open(),
            s('before', 'browser.data.diagnostics.capture.page.screenshot', { variableName: 'before' }),
            s('hold', 'browser.navigation.goto', { url: '/hold' }),
            s('next', 'browser.navigation.goto', { url: '/next' }),
            s('after', 'browser.data.diagnostics.capture.page.screenshot', { variableName: 'after' }),
          ]),
        ],
      })
      for (const file of artifact.files) {
        const target = path.join(root, file.path)
        await mkdir(path.dirname(target), { recursive: true })
        await writeFile(target, file.source)
      }
      await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: root, timeout: 120000 })
      const pending = exec(process.execPath, artifact.entrypoint.slice(1), {
        cwd: root,
        env: {
          ...process.env,
          APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port,
          APPRAISE_NATIVE_POLICY: '1',
          APPRAISE_NATIVE_PERMISSION_MODE: '',
          APPRAISE_NATIVE_LIFECYCLE_SOCKET: lifecyclePath,
          APPRAISE_NATIVE_CANCEL_FILE: cancelPath,
        },
        timeout: 45000,
      }).then(
        r => ({ ...r, code: 0 }),
        e => ({ code: e.code, stdout: String(e.stdout), stderr: String(e.stderr) }),
      )
      const deadline = Date.now() + 15000
      while (!held && Date.now() < deadline) await new Promise(r => setTimeout(r, 20))
      expect(held).toBe(true)
      await writeFile(cancelPath, 'stop', { mode: 0o600 })
      const result = await pending
      expect(result.code, result.stdout + '\n' + result.stderr).toBe(1)
      const input = {
        reportText: result.stdout,
        exitCode: result.code,
        expectedCases: [{ caseId: 'cancel-partial', stepIds: ['open', 'before', 'hold', 'next', 'after'] }],
        expectedArtifactSteps: [
          { caseId: 'cancel-partial', stepId: 'before', kind: 'screenshot' as const },
          { caseId: 'cancel-partial', stepId: 'after', kind: 'screenshot' as const },
        ],
      }
      expect(parseSeleniumNativeResult(input).cases[0], result.stdout + '\n' + result.stderr).toMatchObject({
        status: 'error',
        steps: [
          { status: 'passed' },
          { status: 'passed' },
          { status: 'error', error: expect.stringMatching(/cancel/i) },
          { status: 'skipped' },
          { status: 'skipped' },
        ],
      })
      const [row] = parseSeleniumNativeArtifactEvidence(input)
      expect(row.artifacts).toHaveLength(1)
      expect(row.artifacts[0]).toMatchObject({ caseId: 'cancel-partial', stepId: 'before', kind: 'screenshot' })
      const bytes = await readFile(path.join(root, row.artifacts[0].relativePath))
      expect(bytes.length).toBe(row.artifacts[0].size)
      expect('sha256:' + createHash('sha256').update(bytes).digest('hex')).toBe(row.artifacts[0].sha256)
      expect(parseSeleniumBrowserLifecycle(input)[0].events).toEqual([
        'launch-intent',
        'session-created',
        'driver-quit-completed',
      ])
      expect(lifecycle.map(e => e.type)).toEqual(['launch', 'closed'])
      expect(lifecycle[0].id).toBe(lifecycle[1].id)
      expect(nextHits).toBe(0)
      for (const file of artifact.files) expect(await readFile(path.join(root, file.path), 'utf8')).toBe(file.source)
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      if (life.listening) await new Promise<void>(resolve => life.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
  180000,
)
