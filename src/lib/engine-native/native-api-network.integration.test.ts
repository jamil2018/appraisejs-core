import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { prepareSeleniumArtifact } from './selenium'
import { parsePlaywrightNativeResult } from './playwright-result'
import { parseSeleniumNativeResult } from './selenium-result'
import { nativeApiNetworkOperationIds } from './native-api-network-contracts'
const exec = promisify(execFile)
type Action = [string, PlaywrightArtifactStep['inputs']]
function scenario(caseId: string, actions: Action[]) {
  return {
    caseId,
    scenarioRevisionId: 'rev-api',
    title: 'Owned native API and mocks',
    steps: actions.map(([operationId, inputs], index) => ({
      operationId,
      inputs,
      version: '1' as const,
      stepId: 'api-step-' + index,
      action: {
        id: operationId,
        version: '1',
        definitionHash: 'sha256:' + createHash('sha256').update(operationId).digest('hex'),
      },
    })),
  }
}
const status = (responseName: string, expected: number): Action => [
  'api.response.assert.status',
  { responseName, expected },
]
const click = (target: string): Action => ['browser.mouse.click', { target }]
const text = (elementName: string, expectedText: string): Action => [
  'browser.synchronization.wait.for.element.text',
  { elementName, expectedText },
]
const assertHits = (mockName: string): Action => ['browser.network.mock.assert.hits', { mockName }]
const remove = (mockName: string): Action => ['browser.network.mock.remove', { mockName }]
const actions: Action[] = [
  [
    'api.request.get',
    { path: '/api/items', queryJson: '{"page":1}', headersJson: '{"x-test-case":"review"}', responseName: 'items' },
  ],
  status('items', 200),
  ['api.response.assert.json.equals', { responseName: 'items', pointer: '/items/0/name', expectedJson: '"Ada"' }],
  ['api.response.assert.json.exists', { responseName: 'items', pointer: '/items/1', expected: false }],
  ['api.response.assert.header.equals', { responseName: 'items', header: 'x-test-case', expected: 'review' }],
  [
    'api.response.extract.json',
    { responseName: 'items', pointer: '/items/0/name', outputName: 'itemName', outputType: 'string' },
  ],
  ['api.request.head', { path: '/api/items', responseName: 'metadata' }],
  status('metadata', 200),
  ['api.request.post', { path: '/api/items', responseName: 'created', bodyJson: '{"name":"Example"}' }],
  status('created', 201),
  ['api.request.put', { path: '/api/items/42', responseName: 'updated', bodyJson: '{"name":"Updated"}' }],
  status('updated', 200),
  ['api.request.patch', { path: '/api/items/42', responseName: 'patched', bodyJson: '{"name":"Changed"}' }],
  status('patched', 200),
  ['api.request.delete', { path: '/api/items/42', responseName: 'deleted' }],
  status('deleted', 204),
  ['browser.navigation.goto', { url: '/ui' }],
  ['browser.input.fill.input.with.stored.value', { fieldName: '#item', variableName: 'itemName' }],
  ['browser.assertions.value', { target: '#item', value: 'Ada' }],
  [
    'browser.network.mock.json',
    {
      mockName: 'm',
      path: '/api/mock',
      queryJson: '{"kind":"one"}',
      method: 'GET',
      status: 200,
      bodyJson: '{"result":"mocked"}',
      hits: 1,
      delayMs: 200,
    },
  ],
  click('#mock'),
  text('#status', 'mocked'),
  text('#delay', 'delayed'),
  assertHits('m'),
  remove('m'),
  click('#mock'),
  text('#status', 'upstream'),
  ['browser.network.mock.fail', { mockName: 'f', path: '/api/fail', method: 'GET', hits: 1, delayMs: 200 }],
  click('#fail'),
  text('#status', 'network failure'),
  text('#delay', 'delayed'),
  assertHits('f'),
  remove('f'),
  click('#fail'),
  text('#status', 'upstream'),
]
const expectedWrites = [
  ['POST', '/api/items', '{"name":"Example"}'],
  ['PUT', '/api/items/42', '{"name":"Updated"}'],
  ['PATCH', '/api/items/42', '{"name":"Changed"}'],
  ['DELETE', '/api/items/42', ''],
]
const fixtureHtml = `<!DOCTYPE html><title>Owned native API</title><label>Item<input id="item"></label><p id="status"></p><p id="delay"></p><button id="mock">Fixture</button><button id="fail">Failure</button><script>
for(const [id,url] of [['mock','/api/mock?kind=one'],['fail','/api/fail']])document.getElementById(id).onclick=()=>{document.getElementById('status').textContent='pending';document.getElementById('delay').textContent='pending';const started=performance.now();const settle=()=>{document.getElementById('delay').textContent=performance.now()-started>=150?'delayed':'fast'};fetch(url).then(r=>r.json()).then(v=>{document.getElementById('status').textContent=v.result;settle()}).catch(()=>{document.getElementById('status').textContent='network failure';settle()})}
</script>`
const expectedCases = (c: ReturnType<typeof scenario>) => [{ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) }]
for (const engine of ['playwright', 'selenium'] as const) {
  const enabled =
    engine === 'playwright'
      ? process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF === '1'
      : !!process.env.CHROME_BIN && !!process.env.CHROMEDRIVER_PATH
  it.skipIf(!enabled)(
    `physically executes all advanced API/network Actions with ${engine} and the exact exported source`,
    async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-owned-api-network-'))
      let changed = false
      const writes: string[][] = []
      const upstreamHits: string[] = []
      let getCount = 0
      const server = createServer(async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://fixture.test')
        const method = req.method ?? ''
        if (url.pathname === '/ui') {
          res.writeHead(200, { 'Content-Type': 'text/html' }).end(fixtureHtml)
          return
        }
        if (url.pathname === '/favicon.ico') {
          res.writeHead(204).end()
          return
        }
        const json = (status: number, data: unknown, headers: Record<string, string> = {}) =>
          res
            .writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers })
            .end(JSON.stringify(data))
        if (url.pathname === '/api/items' && method === 'GET') {
          getCount++
          if (url.searchParams.get('page') !== '1' || req.headers['x-test-case'] !== 'review') {
            json(400, {})
            return
          }
          json(200, { items: [{ name: changed ? 'Different' : 'Ada' }], count: 1 }, { 'X-Test-Case': 'review' })
          return
        }
        if (url.pathname === '/api/items' && method === 'HEAD') {
          res.writeHead(200, { 'Content-Type': 'application/json' }).end()
          return
        }
        if (
          ['/api/items', '/api/items/42'].includes(url.pathname) &&
          ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)
        ) {
          const chunks = []
          for await (const chunk of req) chunks.push(Buffer.from(chunk))
          writes.push([method, url.pathname, Buffer.concat(chunks).toString('utf8')])
          if (method === 'DELETE') {
            res.writeHead(204).end()
            return
          }
          json(method === 'POST' ? 201 : 200, { ok: true })
          return
        }
        if (['/api/mock', '/api/fail'].includes(url.pathname)) {
          upstreamHits.push(url.pathname + url.search)
          json(200, { result: 'upstream' })
          return
        }
        res.writeHead(404).end()
      })
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(0, '127.0.0.1', resolve)
        })
        const address = server.address()
        if (!address || typeof address === 'string') throw Error('Missing owned address.')
        const c = scenario('api-network', actions)
        expect(
          [...new Set(actions.map(a => a[0]).filter(id => nativeApiNetworkOperationIds.includes(id)))].sort(),
        ).toEqual([...nativeApiNetworkOperationIds].sort())
        const artifact =
          engine === 'playwright'
            ? preparePlaywrightArtifact({ cases: [c], changesData: true })
            : prepareSeleniumArtifact({ cases: [c], changesData: true })
        for (const copy of ['reviewed', 'exported']) {
          const cwd = path.join(root, copy)
          for (const file of artifact.files) {
            const out = path.join(cwd, file.path)
            await mkdir(path.dirname(out), { recursive: true })
            await writeFile(out, file.source)
          }
          await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
            cwd,
            timeout: 90000,
            maxBuffer: 5 * 1024 * 1024,
          })
          const run = async (overrides: Record<string, string> = {}) => {
            const env = {
              ...process.env,
              APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port,
              APPRAISE_ALLOW_CHANGES: 'true',
              ...overrides,
            }
            const argv =
              engine === 'playwright'
                ? [path.join(cwd, 'node_modules/@playwright/test/cli.js'), 'test']
                : artifact.entrypoint.slice(1)
            return exec(process.execPath, argv, { cwd, env, timeout: 120000, maxBuffer: 8 * 1024 * 1024 }).then(
              value => ({ code: 0, ...value }),
              error => ({ code: error.code, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') }),
            )
          }
          if (copy === 'reviewed') {
            const blocked = await run({ APPRAISE_ALLOW_CHANGES: 'false' })
            expect(blocked.code).toBe(0)
            expect(getCount).toBe(0)
            expect(writes).toHaveLength(0)
            const managed = await run({ APPRAISE_NATIVE_POLICY: '1' })
            expect(managed.code).toBe(1)
            expect(getCount).toBe(0)
            expect(writes).toHaveLength(0)
          }
          const result = await run()
          expect(result.code, result.stdout + '\n' + result.stderr).toBe(0)
          const reportText =
            engine === 'playwright' ? await readFile(path.join(cwd, 'test-results/report.json'), 'utf8') : result.stdout
          const parsed =
            engine === 'playwright'
              ? parsePlaywrightNativeResult({ reportText, exitCode: 0, expectedCases: expectedCases(c) })
              : parseSeleniumNativeResult({ reportText, exitCode: 0, expectedCases: expectedCases(c) })
          expect(parsed.cases[0].status).toBe('passed')
          expect(parsed.cases[0].steps.map(s => s.status)).toEqual(actions.map(() => 'passed'))
          expect(writes.splice(0)).toEqual(expectedWrites)
          // A real upstream response must appear only after explicit unmock, not
          // the intercepted synthetic response or the failure injection.
          expect(upstreamHits.splice(0)).toEqual(['/api/mock?kind=one', '/api/fail'])
          for (const f of artifact.files) expect(await readFile(path.join(cwd, f.path), 'utf8')).toBe(f.source)
          changed = true
          const failed = await run()
          expect(failed.code).toBe(1)
          const failedText =
            engine === 'playwright' ? await readFile(path.join(cwd, 'test-results/report.json'), 'utf8') : failed.stdout
          const mismatching =
            engine === 'playwright'
              ? parsePlaywrightNativeResult({ reportText: failedText, exitCode: 1, expectedCases: expectedCases(c) })
              : parseSeleniumNativeResult({ reportText: failedText, exitCode: 1, expectedCases: expectedCases(c) })
          expect(mismatching.cases[0].status).toBe('failed')
          expect(mismatching.cases[0].steps.slice(0, 3).map(s => s.status)).toEqual(['passed', 'passed', 'failed'])
          expect(writes).toHaveLength(0)
          expect(upstreamHits).toHaveLength(0)
          expect(failedText).not.toContain('Different')
          changed = false
        }
      } finally {
        server.closeAllConnections()
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    },
    300000,
  )
}

for (const engine of ['playwright', 'selenium'] as const) {
  const enabled =
    engine === 'playwright'
      ? process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF === '1'
      : !!process.env.CHROME_BIN && !!process.env.CHROMEDRIVER_PATH
  it.skipIf(!enabled)(
    `qualifies exact ${engine} native API transport bounds, no redirect, typed response refusal and cancellation`,
    async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-native-api-transport-'))
      let unexpectedOriginHits = 0
      let heldResolve!: () => void, closedResolve!: () => void
      const held = new Promise<void>(resolve => {
        heldResolve = resolve
      })
      const heldClosed = new Promise<void>(resolve => {
        closedResolve = resolve
      })
      const other = createServer((_req, res) => {
        unexpectedOriginHits++
        res.writeHead(200).end('wrong target')
      })
      const site = createServer((req, res) => {
        if (req.url === '/redirect') {
          const addr = other.address()
          if (!addr || typeof addr === 'string') throw Error()
          res.writeHead(302, { location: 'http://127.0.0.1:' + addr.port + '/unexpected' }).end()
          return
        }
        if (req.url === '/invalid') {
          res.writeHead(200, { 'content-type': 'application/json' }).end('malformed')
          return
        }
        if (req.url === '/large') {
          res
            .writeHead(200, { 'content-type': 'application/json', 'content-length': 1024 * 1024 + 1 })
            .end(Buffer.alloc(1024 * 1024 + 1, 32))
          return
        }
        if (req.url === '/held') {
          res.once('close', closedResolve)
          heldResolve()
          return
        }
        res.writeHead(404).end()
      })
      const start = async (server: ReturnType<typeof createServer>) => {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(0, '127.0.0.1', resolve)
        })
        const addr = server.address()
        if (!addr || typeof addr === 'string') throw Error()
        return 'http://127.0.0.1:' + addr.port
      }
      try {
        await start(other)
        const url = await start(site)
        const c = scenario('transport', [
          ['api.request.get', { path: '/redirect', responseName: 'redirect' }],
          status('redirect', 302),
          [
            'api.response.extract.json',
            { responseName: 'redirect', pointer: '/x', outputName: 'value', outputType: 'string' },
          ],
        ])
        const artifact =
          engine === 'playwright' ? preparePlaywrightArtifact({ cases: [c] }) : prepareSeleniumArtifact({ cases: [c] })
        for (const f of artifact.files) {
          const out = path.join(root, f.path)
          await mkdir(path.dirname(out), { recursive: true })
          await writeFile(out, f.source)
        }
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: root, timeout: 60000 })
        const script = `const a=require('./actions.cjs'); const assert=require('node:assert/strict'); const state={variables:new Map(),baseURL:process.env.APPRAISE_BASE_URL,signal:new AbortController().signal}; const invoke=(op,p)=>${engine === 'playwright' ? 'a[op](null,state.baseURL,p,state)' : 'a[op](state,p)'};const get=(path,name)=>invoke('apiGet',{path,responseName:name,queryJson:'{}',headersJson:'{}'});(async()=>{
        await get('/redirect','redirect');await invoke('apiAssertStatus',{responseName:'redirect',expected:302})
        await get('/invalid','invalid');await invoke('apiAssertStatus',{responseName:'invalid',expected:200})
        await assert.rejects(invoke('apiExtractJsonPointer',{responseName:'invalid',pointer:'/x',outputName:'unused',outputType:'string'}),/absent|unsupported/)
        await assert.rejects(get('/large','large'),/bounds/)
        assert.equal(state.variables.has('large'),false)
        assert.equal(state.variables.has('unused'),false)
        // The same retained cleanup helper used by the actual browser callback
        // must abort a pending delay before unarming the mock.
        const controller=new AbortController();let aborted=false,stopped=false
        const waiting=require('node:timers/promises').setTimeout(2000,undefined,{signal:controller.signal}).catch(e=>{aborted=e.name==='AbortError'})
        const mock={delayController:controller,pending:new Set([waiting]),closing:false,error:false,stop:async()=>{assert.ok(aborted);stopped=true}}
        waiting.finally(()=>mock.pending.delete(waiting))
        const mockState={apiMocks:new Map([['pending',mock]])}
        const cleanupStart=Date.now()
        await a.finishNativeApiNetwork(mockState,true)
        assert.ok(aborted&&stopped&&Date.now()-cleanupStart<1000)
        assert.equal(mockState.apiMocks.size,0)
        await get('/held','held')
      })().catch(e=>{console.error(e.message);process.exitCode=1})`
        const abort = new AbortController()
        const child = exec(process.execPath, ['-e', script], {
          cwd: root,
          env: { ...process.env, APPRAISE_BASE_URL: url },
          signal: abort.signal,
          timeout: 20000,
        }).then(
          v => ({ code: 0, stdout: v.stdout, stderr: v.stderr }),
          e => ({ code: e.code, stdout: String(e.stdout ?? ''), stderr: String(e.stderr ?? '') }),
        )
        // Wait for proof of the actual held HTTP request, not an artificial timer.
        let timer: ReturnType<typeof setTimeout> | undefined
        const reached = await Promise.race([
          held.then(() => true),
          child.then(result => {
            throw Error('Transport qualification exited before held request: ' + result.stderr)
          }),
          new Promise<boolean>(resolve => {
            timer = setTimeout(() => resolve(false), 15000)
          }),
        ])
        clearTimeout(timer)
        expect(reached).toBe(true)
        expect(unexpectedOriginHits).toBe(0)
        const begin = Date.now()
        abort.abort()
        const result = await child
        expect(result.code).toBe('ABORT_ERR')
        expect(
          await Promise.race([
            heldClosed.then(() => true),
            new Promise<boolean>(resolve => {
              timer = setTimeout(() => resolve(false), 3000)
            }),
          ]),
        ).toBe(true)
        clearTimeout(timer)
        expect(Date.now() - begin).toBeLessThan(3000)
        for (const f of artifact.files) expect(await readFile(path.join(root, f.path), 'utf8')).toBe(f.source)
      } finally {
        for (const server of [site, other]) {
          server.closeAllConnections()
          if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        }
        await rm(root, { recursive: true, force: true })
      }
    },
    90000,
  )
}
