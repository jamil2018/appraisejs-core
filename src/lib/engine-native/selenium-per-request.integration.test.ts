import { createServer } from 'node:http'
import { createServer as createSocketServer } from 'node:net'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { prepareSeleniumArtifact } from './selenium'
import {
  parseSeleniumNativeResult,
  parseSeleniumNativePolicyEvidence,
  parseSeleniumBrowserLifecycle,
} from './selenium-result'
const exec = promisify(execFile)
const action = { id: 'action', version: '1', definitionHash: 'sha256:' + '1'.repeat(64) }
const s = (stepId: string, operationId: string, inputs: Record<string, string | number | boolean>) => ({
  stepId,
  operationId,
  inputs,
  action,
  version: '1' as const,
})
const cases = [
  'allow',
  'allow-delayed',
  'missing-timestamp',
  'body',
  'navigate',
  'navigate-cancel',
  'slow',
  'refuse',
  'duplicate',
  'late',
  'late-delayed',
  'timeout',
  'cancel',
  'external',
  'reserved',
  'frame',
  'redirect',
  'oversize',
  'badquery',
  'malformed',
].map(id => ({
  caseId: id,
  scenarioRevisionId: 'rev-' + id,
  title: id,
  steps: [
    s('open', 'browser.navigation.goto', { url: '/page?mode=' + id }),
    s('click', 'browser.mouse.click', { target: '#send' }),
    id === 'navigate' || id === 'navigate-cancel'
      ? s('wait', 'browser.wait.wait.for.url.route', { route: '/cart' })
      : s('wait', 'browser.waits.timeout', { timeout: id.startsWith('late') ? 750 : 200 }),
    s('result', 'browser.assertions.text', { target: '#result', text: 'Accepted' }),
  ],
}))
it.skipIf(!process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH || process.platform === 'win32')(
  'binds each native Selenium mutation to a private broker decision and exact one-use wire request, refuses concurrent/late/cancelled/external writes',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'selenium-per-request-'))
    const permissionSocket = path.join(root, 'permission.sock'),
      lifecycleSocket = path.join(root, 'lifecycle.sock'),
      cancelFile = path.join(root, 'cancel')
    const token = randomBytes(32).toString('hex')
    const requests: Array<{
      caseId: string
      stepId: string
      origin: string
      method: string
      path: string
      requestId: string
      valid: boolean
    }> = []
    const hits: Array<{ caseId: string; body: string; reserved: boolean }> = []
    const lifecycle: Array<{ type: string; id: string }> = []
    let outsideHits = 0,
      redirectHits = 0,
      cartCookieHits = 0,
      heldCartHits = 0
    const outside = createServer((_req, res) => {
      outsideHits++
      res.end('outside')
    })
    await new Promise<void>(r => outside.listen(0, '127.0.0.1', r))
    const outsideAddress = outside.address()
    if (!outsideAddress || typeof outsideAddress === 'string') throw Error('No outside fixture')
    const selectOrigin = 'http://127.0.0.1:' + outsideAddress.port
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (url.pathname === '/redirect') {
        redirectHits++
        res.writeHead(307, { Location: selectOrigin + '/external' }).end()
        return
      }
      if (url.pathname === '/frame') {
        res.setHeader('Content-Type', 'text/html')
        res.end(
          '<!doctype html><script>onmessage=()=>fetch("/write?mode=frame",{method:"POST"}).catch(()=>{})</script>',
        )
        return
      }
      if (url.pathname === '/hold-cart') {
        if ((req.headers.cookie ?? '').includes('native_fixture=allowed')) heldCartHits++
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.write('<!doctype html><h1>Held approved navigation</h1>')
        return
      }
      if (url.pathname === '/cart') {
        const hasCookie = (req.headers.cookie ?? '').includes('native_fixture=allowed')
        if (hasCookie) cartCookieHits++
        res.setHeader('Content-Type', 'text/html')
        res.end('<!doctype html><h1 id="result">' + (hasCookie ? 'Accepted' : 'Cookie missing') + '</h1>')
        return
      }
      if (url.pathname === '/write') {
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(chunk)
        hits.push({
          caseId: url.searchParams.get('mode') ?? '',
          body: Buffer.concat(chunks).toString(),
          reserved: Object.keys(req.headers).some(name => name.startsWith('x-appraise-native-permission-')),
        })
        if (['navigate', 'navigate-cancel'].includes(url.searchParams.get('mode') ?? ''))
          res.setHeader('Set-Cookie', 'native_fixture=allowed; Path=/; HttpOnly; SameSite=Lax')
        res.end('Accepted')
        return
      }
      const mode = url.searchParams.get('mode') ?? 'allow',
        local = '/write?mode=' + mode
      const call = (destination: string, options: Record<string, unknown>) =>
        'fetch(' +
        JSON.stringify(destination) +
        ',' +
        JSON.stringify(options) +
        ').then(r=>r.text()).then(text=>{result.textContent=text}).catch(()=>{})'
      const base = { method: 'POST' }
      const code =
        mode === 'navigate' || mode === 'navigate-cancel'
          ? 'fetch(' +
            JSON.stringify(local) +
            ',{method:"POST",headers:{"Content-Type":"text/plain"},body:"owned body"}).then(r=>{if(r.ok)location.href=' +
            JSON.stringify(mode === 'navigate' ? '/cart' : '/hold-cart') +
            '}).catch(()=>{})'
          : mode === 'frame'
            ? 'document.querySelector("iframe").contentWindow.postMessage("go","*")'
            : mode === 'redirect'
              ? call('/redirect?mode=redirect', base)
              : mode === 'oversize'
                ? call(local, { ...base, headers: { 'Content-Type': 'text/plain' }, body: 'x'.repeat(2049) })
                : mode === 'badquery'
                  ? call(local + '&token=fixture', base)
                  : mode === 'body'
                    ? call(local, { ...base, headers: { 'Content-Type': 'text/plain' }, body: 'owned body' })
                    : mode === 'duplicate'
                      ? call(local, base) + ';' + call(local, base)
                      : mode.startsWith('late')
                        ? 'setTimeout(()=>{' + call(local, base) + '},350)'
                        : mode === 'external'
                          ? call(selectOrigin + '/external', base)
                          : mode === 'reserved'
                            ? call(local, { ...base, headers: { 'x-appraise-native-permission-grant': 'forged' } })
                            : call(local, base)
      res.setHeader('Content-Type', 'text/html')
      res.end(
        '<!doctype html><button id="send">Send</button><div id="result">Initial</div>' +
          (mode === 'frame' ? '<iframe src="/frame"></iframe>' : '') +
          '<script>send.onclick=()=>{' +
          code +
          '}</script>',
      )
    })
    const broker = createSocketServer(socket => {
      socket.setEncoding('utf8')
      let data = ''
      socket.on('error', () => {})
      socket.on('data', chunk => {
        data += chunk
        if (!data.endsWith('\n')) return
        let req
        try {
          req = JSON.parse(data)
        } catch {
          socket.destroy()
          return
        }
        const valid =
          Object.keys(req).sort().join(',') === 'caseId,method,origin,path,requestId,stepId,token,version' &&
          req.token === token &&
          req.version === 1 &&
          /^[a-f0-9-]{36}$/.test(req.requestId)
        requests.push({
          caseId: req.caseId,
          stepId: req.stepId,
          origin: req.origin,
          method: req.method,
          path: req.path,
          requestId: req.requestId,
          valid,
        })
        if (req.caseId === 'cancel' || req.caseId === 'timeout') return
        const response = () =>
          socket.end(
            JSON.stringify({
              version: 1,
              requestId: req.requestId,
              answer: req.caseId === 'refuse' ? 'REFUSED' : 'ALLOWED',
              ...(req.caseId === 'malformed' ? { unexpected: true } : {}),
            }) + '\n',
          )
        setTimeout(response, req.caseId === 'slow' ? 2200 : req.caseId === 'duplicate' ? 300 : 20)
      })
    })
    const life = createSocketServer(socket => {
      socket.setEncoding('utf8')
      let data = ''
      socket.on('data', chunk => {
        data += chunk
        if (data.endsWith('\n')) {
          const message = JSON.parse(data)
          lifecycle.push(message)
          socket.end(JSON.stringify({ type: 'ack', id: message.id }) + '\n')
        }
      })
    })
    try {
      await Promise.all([
        new Promise<void>(r => server.listen(0, '127.0.0.1', r)),
        new Promise<void>(r => broker.listen(permissionSocket, r)),
        new Promise<void>(r => life.listen(lifecycleSocket, r)),
      ])
      const address = server.address()
      if (!address || typeof address === 'string') throw Error('No target fixture')
      const origin = 'http://127.0.0.1:' + address.port
      const artifact = prepareSeleniumArtifact({ cases, changesData: true })
      for (const label of ['managed', 'exported']) {
        const cwd = path.join(root, label)
        for (const file of artifact.files) {
          const target = path.join(cwd, file.path)
          await mkdir(path.dirname(target), { recursive: true })
          await writeFile(target, file.source)
        }
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, timeout: 120000 })
        for (const id of cases.map(c => c.caseId)) {
          const file = 'tests/' + createHash('sha256').update(id).digest('hex') + '.test.cjs'
          let args = artifact.entrypoint.slice(1).filter(token => !token.startsWith('tests/') || token === file)
          // Test-only transport observation, outside the retained artifact. In
          // the actual local WebDriver process, delay callback reception without
          // modifying its native timestamp/method/context/body. The production
          // policy has no instrumentation option. The malformed timestamp case
          // alone removes that field to exercise fail-closed validation.
          const instrument = ['allow-delayed', 'late-delayed', 'missing-timestamp'].includes(id)
          const audit = path.join(root, label + '-' + id + '.timing.jsonl')
          if (instrument) {
            const preload = path.join(root, label + '-' + id + '.preload.cjs')
            const delay = id === 'allow-delayed' ? 175 : id === 'late-delayed' ? 30 : 0
            await writeFile(
              preload,
              `const {createRequire}=require('node:module')
const {appendFileSync}=require('node:fs')
const nativeRequire=createRequire(require('node:path').join(process.cwd(),'package.json'))
const {Network}=nativeRequire('selenium-webdriver/bidi/generated/network')
const {Input}=nativeRequire('selenium-webdriver/bidi/generated/input')
const audit=(record)=>appendFileSync(${JSON.stringify(audit)},JSON.stringify(record)+'\\n')
const originalPerform=Input.prototype.performActions
Input.prototype.performActions=async function(...args){
  audit({phase:'start',at:Date.now()})
  try{return await originalPerform.apply(this,args)}finally{audit({phase:'end',at:Date.now()})}
}
const originalAdd=Network.prototype.addCallback
Network.prototype.addCallback=function(descriptor,handler){
  if(descriptor.method!=='network.beforeRequestSent')return originalAdd.call(this,descriptor,handler)
  return originalAdd.call(this,descriptor,event=>{
    if(!event.isBlocked||event.request?.method!=='POST')return handler(event)
    audit({phase:'received',at:Date.now(),timestamp:event.timestamp})
    setTimeout(()=>{
      audit({phase:'delivered',at:Date.now(),timestamp:event.timestamp})
      handler(${id === 'missing-timestamp' ? '{...event,timestamp:undefined}' : 'event'})
    },${delay})
  })
}
`,
              { mode: 0o600 },
            )
            args = ['--require', preload, ...args]
          }
          const env = {
            ...process.env,
            APPRAISE_BASE_URL: origin,
            APPRAISE_ALLOW_CHANGES: 'true',
            APPRAISE_NATIVE_POLICY: '1',
            APPRAISE_NATIVE_PERMISSION_MODE: 'per-request-v1',
            APPRAISE_NATIVE_PERMISSION_SOCKET: permissionSocket,
            APPRAISE_NATIVE_PERMISSION_TOKEN: token,
            APPRAISE_NATIVE_PERMISSION_WAIT_MS: id === 'slow' ? '3500' : '500',
            APPRAISE_NATIVE_LIFECYCLE_SOCKET: lifecycleSocket,
            APPRAISE_NATIVE_CANCEL_FILE: ['cancel', 'navigate-cancel'].includes(id) ? cancelFile : '',
          }
          if (['cancel', 'navigate-cancel'].includes(id)) await rm(cancelFile, { force: true })
          const startHits = hits.length,
            startRequests = requests.length,
            startLifecycle = lifecycle.length,
            startHeldCart = heldCartHits
          const running = exec(process.execPath, args, { cwd, env, timeout: 45000, maxBuffer: 8 * 1024 * 1024 }).then(
            r => ({ ...r, code: 0 }),
            e => ({ code: e.code, stdout: String(e.stdout), stderr: String(e.stderr) }),
          )
          if (id === 'cancel') {
            const deadline = Date.now() + 15000
            while (requests.length === startRequests && Date.now() < deadline) await new Promise(r => setTimeout(r, 20))
            expect(requests.length).toBe(startRequests + 1)
            await writeFile(cancelFile, 'stop', { mode: 0o600 })
          }
          if (id === 'navigate-cancel') {
            const deadline = Date.now() + 15000
            while (heldCartHits === startHeldCart && Date.now() < deadline) await new Promise(r => setTimeout(r, 20))
            expect(heldCartHits).toBe(startHeldCart + 1)
            await writeFile(cancelFile, 'stop', { mode: 0o600 })
          }
          const result = await running,
            expectedCases = [{ caseId: id, stepIds: cases.find(c => c.caseId === id)!.steps.map(s => s.stepId) }]
          const proof = { reportText: result.stdout, exitCode: result.code, expectedCases }
          const detail = result.stdout + '\n' + result.stderr
          expect(result.stdout.trim(), id + ': missing native report: ' + result.stderr.slice(-4000)).not.toBe('')
          const parsed = parseSeleniumNativeResult(proof).cases[0]
          if (id === 'allow' || id === 'allow-delayed' || id === 'body' || id === 'navigate' || id === 'slow') {
            expect(parsed.status, detail).toBe('passed')
            expect(result.code, detail).toBe(0)
            expect(hits.slice(startHits)).toEqual([
              { caseId: id, body: id === 'body' || id === 'navigate' ? 'owned body' : '', reserved: false },
            ])
            expect(parseSeleniumNativePolicyEvidence(proof)[0].policy).toMatchObject({
              scope: 'http-loopback-per-request-v1',
              permissionMode: 'per-request-v1',
              permissionRequests: 1,
              permissionApprovals: 1,
              permissionConsumes: 1,
              permissionViolations: 0,
              permissionRequestIds: [requests[startRequests]?.requestId],
              permissionConsumedIds: [requests[startRequests]?.requestId],
            })
          } else {
            expect(parsed.status, detail).toBe('error')
            expect(result.code, detail).toBe(1)
            if (id === 'navigate-cancel') {
              expect(hits.slice(startHits)).toEqual([{ caseId: id, body: 'owned body', reserved: false }])
              expect(parsed.steps[1]).toMatchObject({ status: 'error', error: expect.stringMatching(/cancel/i) })
              expect(parsed.steps.slice(2).map(step => step.status)).toEqual(['skipped', 'skipped'])
            } else expect(hits.length).toBe(startHits)
            expect(parseSeleniumNativePolicyEvidence(proof)[0].policy).toBeNull()
          }
          if (instrument) {
            const observed = (await readFile(audit, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
            // No page clock, body, URL, token or request metadata is used in
            // this audit, only native event timestamp and trusted host clocks.
            expect(observed.filter(row => row.phase === 'start')).toHaveLength(1)
            expect(observed.filter(row => row.phase === 'end')).toHaveLength(1)
            expect(observed.filter(row => row.phase === 'received')).toHaveLength(1)
            expect(observed.filter(row => row.phase === 'delivered')).toHaveLength(1)
            const started = observed.find(row => row.phase === 'start').at
            const completed = observed.find(row => row.phase === 'end').at
            const received = observed.find(row => row.phase === 'received')
            const delivered = observed.find(row => row.phase === 'delivered')
            expect(Number.isSafeInteger(received.timestamp)).toBe(true)
            expect(delivered.timestamp).toBe(received.timestamp)
            expect(received.timestamp).toBeGreaterThanOrEqual(started)
            if (id !== 'missing-timestamp') {
              // Arrival must be outside the old 50ms tail yet *inside* the
              // new reception drain; both outcomes exercise native timing,
              // not the policy merely having closed before a late callback.
              expect(delivered.at, JSON.stringify(observed)).toBeGreaterThan(completed + 50)
              expect(delivered.at, JSON.stringify(observed)).toBeLessThan(completed + 500)
              if (id === 'allow-delayed')
                expect(received.timestamp, JSON.stringify(observed)).toBeLessThanOrEqual(completed + 50)
              else {
                expect(received.timestamp, JSON.stringify(observed)).toBeGreaterThan(completed + 50)
                expect(parsed.steps[1].error, detail).toContain('outside trusted native activation timing')
              }
            } else expect(parsed.steps[1].error, detail).toContain('outside trusted native activation timing')
          }
          const related = requests.slice(startRequests)
          if (
            [
              'allow',
              'allow-delayed',
              'body',
              'navigate',
              'navigate-cancel',
              'slow',
              'refuse',
              'duplicate',
              'timeout',
              'cancel',
              'redirect',
              'malformed',
            ].includes(id)
          )
            expect(related, detail).toHaveLength(1)
          else expect(related, detail).toHaveLength(0)
          for (const req of related)
            expect({
              valid: req.valid,
              caseId: req.caseId,
              stepId: req.stepId,
              origin: req.origin,
              method: req.method,
              path: req.path,
            }).toEqual({
              valid: true,
              caseId: id,
              stepId: 'click',
              origin,
              method: 'POST',
              path: (id === 'redirect' ? '/redirect' : '/write') + '?mode=' + id,
            })
          expect(parseSeleniumBrowserLifecycle(proof)[0].events, detail).toEqual([
            'launch-intent',
            'session-created',
            'driver-quit-completed',
          ])
          expect(lifecycle.slice(startLifecycle).map(e => e.type)).toEqual(['launch', 'closed'])
          expect(lifecycle[startLifecycle].id).toBe(lifecycle[startLifecycle + 1].id)
          expect(outsideHits).toBe(0)
          expect(detail.includes(token)).toBe(false)
        }
        // Exact portable source remains runnable without a broker. Ordinary
        // managed policy with no permission mode still denies the same POST.
        for (const mode of ['read-only', 'portable']) {
          const startRequests = requests.length,
            startHits = hits.length
          const file = 'tests/' + createHash('sha256').update('allow').digest('hex') + '.test.cjs'
          const args = artifact.entrypoint.slice(1).filter(token => !token.startsWith('tests/') || token === file)
          const result = await exec(process.execPath, args, {
            cwd,
            env: {
              ...process.env,
              APPRAISE_BASE_URL: origin,
              APPRAISE_ALLOW_CHANGES: 'true',
              APPRAISE_NATIVE_POLICY: mode === 'read-only' ? '1' : '',
              APPRAISE_NATIVE_PERMISSION_MODE: '',
              APPRAISE_NATIVE_PERMISSION_SOCKET: '',
              APPRAISE_NATIVE_PERMISSION_TOKEN: '',
              APPRAISE_NATIVE_CANCEL_FILE: '',
            },
            timeout: 45000,
          }).then(
            r => ({ ...r, code: 0 }),
            e => ({ code: e.code, stdout: String(e.stdout), stderr: String(e.stderr) }),
          )
          expect(result.code, result.stdout + '\n' + result.stderr).toBe(mode === 'read-only' ? 1 : 0)
          expect(requests.length).toBe(startRequests)
          expect(hits.length).toBe(startHits + (mode === 'portable' ? 1 : 0))
        }
        for (const file of artifact.files) expect(await readFile(path.join(cwd, file.path), 'utf8')).toBe(file.source)
      }
      expect(new Set(requests.map(r => r.requestId)).size).toBe(requests.length)
      expect(redirectHits).toBe(2)
      expect(cartCookieHits).toBe(2)
      expect(heldCartHits).toBe(2)
    } finally {
      server.closeAllConnections()
      outside.closeAllConnections()
      await Promise.all([
        new Promise<void>(r => server.close(() => r())),
        new Promise<void>(r => outside.close(() => r())),
        new Promise<void>(r => broker.close(() => r())),
        new Promise<void>(r => life.close(() => r())),
      ])
      await rm(root, { recursive: true, force: true })
    }
  },
  360000,
)
