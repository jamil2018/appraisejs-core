import { createServer } from 'node:https'
import { createServer as createSocketServer } from 'node:net'
import { rootCertificates } from 'node:tls'
import { createHash, X509Certificate, randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { prepareSeleniumArtifact } from './selenium'
import {
  parseSeleniumNativeResult,
  parseSeleniumNativePolicyEvidence,
  parseSeleniumBrowserLifecycle,
} from './selenium-result'

const exec = promisify(execFile)
const step = (stepId: string, operationId: string, inputs: Record<string, string | number | boolean> = {}) => ({
  stepId,
  operationId,
  inputs,
  version: '1' as const,
  action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
})
const open = (url: string) => step('open', 'browser.navigation.goto', { url })
const wait = (timeout: number) => step('wait', 'browser.waits.timeout', { timeout })
const assertText = (text: string) => step('verify', 'browser.assertions.text', { target: '#result', text })
const click = step('click', 'browser.mouse.click', { target: '#send' })
const make = (id: string, steps: ReturnType<typeof step>[]) => ({
  caseId: id,
  scenarioRevisionId: 'rev-' + id,
  title: id,
  steps,
})
const cases = [
  make('read', [
    open('/page?mode=read'),
    step('ready', 'browser.synchronization.wait.for.element.text', {
      elementName: '#result',
      expectedText: 'Read ready',
    }),
  ]),
  make('wrong', [open('/page?mode=wrong'), assertText('Original')]),
  make('client-error', [open('/client-error'), assertText('Not found')]),
  make('server-error', [open('/server-error'), assertText('Healthy')]),
  make('post-error', [open('/page?mode=post-error'), click, wait(250), assertText('Accepted')]),
  make('navigate', [
    open('/page?mode=navigate'),
    click,
    step('wait', 'browser.wait.wait.for.url.route', { route: '/cart' }),
    assertText('Accepted'),
  ]),
  make('navigate-text', [
    open('/page?mode=navigate-text'),
    click,
    step('wait', 'browser.synchronization.wait.for.element.text', { elementName: '#result', expectedText: 'Accepted' }),
    assertText('Accepted'),
  ]),
  make('navigate-wrong', [
    open('/page?mode=navigate-wrong'),
    click,
    step('wait', 'browser.wait.wait.for.url.route', { route: '/cart' }),
    assertText('Accepted'),
  ]),
  make('navigate-cancel', [
    open('/page?mode=navigate-cancel'),
    click,
    step('wait', 'browser.wait.wait.for.url.route', { route: '/hold-cart' }),
    assertText('Accepted'),
  ]),
  ...['allow', 'refuse', 'cancel', 'replay', 'late', 'no-permission', 'write-redirect', 'wrong-method'].map(id =>
    make(id, [open('/page?mode=' + id), click, wait(250), assertText('Accepted')]),
  ),
  make('external', [open('/page?mode=external'), wait(250), assertText('Accepted')]),
  make('redirect', [open('/redirect')]),
  make('oversize', [open('/oversize')]),
  make('cookie', [open('/cookie')]),
  make('encoded', [open('/encoded')]),
  make('socket', [open('/page?mode=socket'), wait(600), assertText('Opened')]),
  make('worker', [open('/page?mode=worker'), wait(1500), assertText('Worker wrote')]),
  make('missing-owned-flag', [open('/page?mode=wrong'), assertText('Original')]),
  make('localhost-flag', [open('/page?mode=wrong'), assertText('Original')]),
  make('wrong-trust', [open('/page?mode=wrong'), assertText('Original')]),
  make('untrusted-ca', [open('/page?mode=wrong'), assertText('Original')]),
  make('builtin-ca', [open('/page?mode=wrong'), assertText('Original')]),
  make('session-missing-cookie', [open('/page?mode=wrong')]),
  ...[
    'session-read',
    'session-echo-body',
    'session-echo-header',
    'session-reissue',
    'session-domain',
    'session-expired',
    'session-insecure',
    'session-external',
    'session-redirect',
  ].map(id => make(id, [open('/session?mode=' + id), wait(250), assertText('Session read')])),
  ...['session-allow', 'session-refuse', 'session-cancel', 'session-replay'].map(id =>
    make(id, [open('/session?mode=' + id), click, wait(250), assertText('Cart ready')]),
  ),
]
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest()
const trustHash = (certificates: readonly (Buffer | string)[]) =>
  'sha256:' +
  digest(
    Buffer.concat([
      Buffer.from('appraise-native-direct-https-ca-v1\n'),
      ...certificates.map(value => digest(new X509Certificate(value).raw)),
    ]),
  ).toString('hex')
const enabled = process.env.APPRAISE_SE_OWNED_HTTPS_PROOF === '1'

it.runIf(enabled)(
  'native WebDriver fulfills independently verified HTTPS without any target leaf/key in the native runner; only exact selected requests dispatch',
  async () => {
    const leafDirectory = process.env.APPRAISE_SE_UNTRUSTED_TLS_TEST_DIRECTORY
    const otherCaDirectory = process.env.APPRAISE_SE_OWNED_TLS_TEST_DIRECTORY
    if (!leafDirectory || !otherCaDirectory || !process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH)
      throw Error('Actual isolated direct HTTPS fixture required.')
    const tlsOptions = {
      cert: await readFile(path.join(leafDirectory, 'certificate.pem')),
      key: await readFile(path.join(leafDirectory, 'private-key.pem')),
    }
    // This target CA is intentionally NOT installed in Chromium's NSS trust store.
    // The actual server key stays in the parent fixture; the native worker gets
    // only the explicit public CA file in a separate private directory.
    const root = await mkdtemp(path.join(tmpdir(), 'selenium-direct-https-'))
    const trustDirectory = path.join(root, 'public-trust'),
      wrongTrustDirectory = path.join(root, 'wrong-public-trust')
    await mkdir(trustDirectory, { mode: 0o700 })
    await mkdir(wrongTrustDirectory, { mode: 0o700 })
    const ca = await readFile(path.join(leafDirectory, 'ca.pem')),
      wrongCa = await readFile(path.join(otherCaDirectory, 'ca.pem'))
    const caFile = path.join(trustDirectory, 'ca.pem'),
      wrongCaFile = path.join(wrongTrustDirectory, 'ca.pem')
    await writeFile(caFile, ca, { mode: 0o600 })
    await writeFile(wrongCaFile, wrongCa, { mode: 0o600 })
    expect(await readdir(trustDirectory)).toEqual(['ca.pem'])
    const admittedTrustHash = trustHash([ca]),
      wrongCaHash = trustHash([wrongCa])
    const token = randomBytes(32).toString('hex'),
      permissionSocket = path.join(root, 'permission.sock'),
      lifeSocket = path.join(root, 'life.sock'),
      cancelFile = path.join(root, 'cancel')
    const sessionSecret = randomBytes(24).toString('hex')
    const sessionCookie = 'fixture-session=' + sessionSecret
    const sessionHits: { method: string; url: string; cookie: boolean; unexpectedCookie: boolean }[] = []
    let outsideHits = 0,
      successorHits = 0,
      upgrades = 0
    const hits: { method: string; url: string; body: string; tls: boolean; reserved: boolean }[] = []
    const requests: { caseId: string; requestId: string; valid: boolean }[] = []
    const lifecycle: { type: string; id: string }[] = []
    const listen = async (server: ReturnType<typeof createServer>) => {
      await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
      const address = server.address()
      if (!address || typeof address === 'string') throw Error('No owned server address.')
      return 'https://127.0.0.1:' + address.port
    }
    const external = createServer(tlsOptions, (_req, res) => {
      outsideHits++
      res.end('outside')
    })
    external.on('upgrade', (_req, socket) => {
      outsideHits++
      socket.destroy()
    })
    const externalOrigin = await listen(external)
    const server = createServer(tlsOptions, async (req, res) => {
      const url = new URL(req.url ?? '/', 'https://localhost')
      const parts: Buffer[] = []
      for await (const part of req) parts.push(part)
      hits.push({
        method: req.method ?? '',
        url: req.url ?? '',
        body: Buffer.concat(parts).toString(),
        tls: 'encrypted' in req.socket && req.socket.encrypted === true,
        reserved: Object.keys(req.headers).some(k => k.startsWith('x-appraise-native-permission-')),
      })
      if (url.searchParams.get('mode')?.startsWith('session-')) {
        const mode = url.searchParams.get('mode')!
        const received = req.headers.cookie
        const cookie = received === sessionCookie
        sessionHits.push({
          method: req.method ?? '',
          url: req.url ?? '',
          cookie,
          unexpectedCookie: Boolean(received) && !cookie,
        })
        const goodCookie = sessionCookie + '; Secure; HttpOnly; Path=/; SameSite=Strict'
        if (url.pathname === '/session') {
          if (received) {
            res.writeHead(400).end('Unexpected cookie on initial request')
            return
          }
          if (mode !== 'session-allow')
            res.setHeader(
              'Set-Cookie',
              mode === 'session-domain'
                ? goodCookie + '; Domain=127.0.0.1'
                : mode === 'session-expired'
                  ? goodCookie + '; Max-Age=0'
                  : mode === 'session-insecure'
                    ? sessionCookie + '; HttpOnly; Path=/'
                    : goodCookie,
            )
          const read = 'fetch("/session-read?mode=' + mode + '").then(r=>r.text())'
          const write =
            'fetch("/write?mode=' +
            mode +
            '",{method:"POST",headers:{"Content-Type":"text/plain"},body:"direct owned body"})'
          const check = 't=>{result.textContent=document.cookie===""?t:"Unexpected browser cookie"}'
          const script =
            mode === 'session-external'
              ? 'fetch(' + JSON.stringify(externalOrigin + '/outside') + ').catch(()=>{})'
              : mode === 'session-allow'
                ? 'send.onclick=async()=>{const response=await ' +
                  write +
                  ';if(response.ok&&document.cookie===""&&response.headers.get("set-cookie")===null)location.href="/session-read?mode=session-allow"}'
                : ['session-refuse', 'session-cancel', 'session-replay'].includes(mode)
                  ? 'send.onclick=()=>' +
                    write +
                    '.then(r=>r.text()).then(t=>{if(t!=="Accepted")throw Error("Unexpected result");return ' +
                    read +
                    '}).then(' +
                    check +
                    ')' +
                    (mode === 'session-replay' ? '.then(()=>' + write + ')' : '') +
                    '.catch(()=>{})'
                  : read + '.then(' + check + ').catch(()=>{})'
          res.setHeader('Content-Type', 'text/html')
          res.end(
            '<!doctype html><h1 id="result">Changed</h1><button id="send">Send</button><script>' + script + '</script>',
          )
          return
        }
        if (url.pathname === '/write') {
          if (mode === 'session-allow' && !received) {
            res.setHeader('Set-Cookie', goodCookie)
            res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}')
            return
          }
          res.writeHead(cookie ? 200 : 403).end(cookie ? 'Accepted' : 'Missing private session')
          return
        }
        if (url.pathname === '/session-read') {
          if (!cookie) {
            res.writeHead(403).end('Missing private session')
            return
          }
          if (mode === 'session-echo-body') {
            res.end(sessionSecret)
            return
          }
          if (mode === 'session-echo-header') {
            res.setHeader('X-Fixture-Token', sessionSecret)
            res.end('Session read')
            return
          }
          if (mode === 'session-reissue') res.setHeader('Set-Cookie', goodCookie)
          if (mode === 'session-redirect') {
            res.writeHead(302, { Location: '/successor' }).end()
            return
          }
          if (mode === 'session-allow') {
            res.setHeader('Content-Type', 'text/html')
            res.end(
              '<!doctype html><h1 id="result">Cart ready</h1><script>if(document.cookie!=="")result.textContent="Unexpected browser cookie"</script>',
            )
            return
          }
          res.end(mode === 'session-replay' ? 'Cart ready' : 'Session read')
          return
        }
      }
      if (url.pathname === '/successor') {
        successorHits++
        res.end('denied')
        return
      }
      if (url.pathname === '/redirect') {
        res.writeHead(302, { Location: '/successor' }).end()
        return
      }
      if (url.pathname === '/client-error' || url.pathname === '/server-error') {
        res
          .writeHead(url.pathname === '/client-error' ? 404 : 503, { 'Content-Type': 'text/html' })
          .end(
            '<!doctype html><h1 id="result">' +
              (url.pathname === '/client-error' ? 'Not found' : 'Unavailable') +
              '</h1>',
          )
        return
      }
      if (url.pathname === '/oversize') {
        res.end('x'.repeat(2 * 1024 * 1024 + 1))
        return
      }
      if (url.pathname === '/cookie') {
        res.setHeader('Set-Cookie', 'fixture=not-forwarded; Secure; HttpOnly')
        res.end('Cookie denied')
        return
      }
      if (url.pathname === '/encoded') {
        res.writeHead(200, { 'Content-Encoding': 'gzip' }).end('not an admitted response')
        return
      }
      if (url.pathname === '/cart') {
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(
          '<!doctype html><title>Cart</title><main><h1 id="result">' +
            (url.searchParams.get('changed') ? 'Different' : 'Accepted') +
            '</h1></main>',
        )
        return
      }
      if (url.pathname === '/hold-cart') {
        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.write('<!doctype html><h1 id="result">Incomplete')
        return
      }
      if (url.pathname === '/get' || url.pathname === '/head') {
        res.end('owned')
        return
      }
      if (url.pathname === '/write') {
        if (
          ['navigate', 'navigate-text', 'navigate-wrong', 'navigate-cancel'].includes(
            url.searchParams.get('mode') ?? '',
          )
        ) {
          res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}')
          return
        }
        if (url.searchParams.get('mode') === 'post-error') {
          res.writeHead(422, { 'Content-Type': 'text/plain' }).end('Rejected')
          return
        }
        if (url.searchParams.get('mode') === 'write-redirect') {
          res.writeHead(307, { Location: '/successor' }).end()
          return
        }
        res.end('Accepted')
        return
      }
      if (url.pathname === '/sw.js') {
        res
          .writeHead(200, { 'Content-Type': 'application/javascript' })
          .end(
            'self.addEventListener("install",e=>e.waitUntil(self.skipWaiting()));self.addEventListener("activate",e=>e.waitUntil((async()=>{await clients.claim();await fetch("/write?mode=worker",{method:"POST"});})()));',
          )
        return
      }
      if (url.pathname !== '/page') {
        res.writeHead(204).end()
        return
      }
      const mode = url.searchParams.get('mode') ?? ''
      const send =
        'fetch("/write?mode=' +
        mode +
        '",{method:"' +
        (mode === 'wrong-method' ? 'PUT' : 'POST') +
        '",headers:{"Content-Type":"text/plain"},body:"direct owned body"})'
      const script =
        mode === 'read'
          ? 'Promise.all([fetch("/get").then(r=>r.text()),fetch("/head",{method:"HEAD"})]).then(()=>result.textContent="Read ready")'
          : mode === 'external'
            ? 'fetch(' + JSON.stringify(externalOrigin + '/outside') + ').catch(()=>{})'
            : mode === 'socket'
              ? 'const socket=new WebSocket(location.origin.replace("https:","wss:")+"/socket");socket.onopen=()=>result.textContent="Opened"'
              : mode === 'worker'
                ? 'navigator.serviceWorker.register("/sw.js").catch(()=>{})'
                : mode === 'late'
                  ? 'send.onclick=()=>setTimeout(()=>' + send + '.catch(()=>{}),350)'
                  : ['navigate', 'navigate-text', 'navigate-wrong', 'navigate-cancel'].includes(mode)
                    ? 'send.onclick=async()=>{const response=await fetch("/write?mode=' +
                      mode +
                      '",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({product:location.pathname,quantity:1})});if(response.ok)location.href=' +
                      JSON.stringify(
                        mode === 'navigate-wrong'
                          ? '/cart?changed=1'
                          : mode === 'navigate-cancel'
                            ? '/hold-cart'
                            : '/cart',
                      ) +
                      '}'
                    : mode === 'replay'
                      ? 'send.onclick=()=>' +
                        send +
                        '.then(r=>r.text()).then(t=>{result.textContent=t;return ' +
                        send +
                        '}).catch(()=>{})'
                      : 'send.onclick=()=>' + send + '.then(r=>r.text()).then(t=>result.textContent=t).catch(()=>{})'
      res.setHeader('Content-Type', 'text/html')
      res.end(
        '<!doctype html><h1 id="result">' +
          (mode === 'navigate-wrong' ? 'Accepted' : 'Changed') +
          '</h1><button id="send">Send</button><script>' +
          script +
          '</script>',
      )
    })
    server.on('upgrade', (_req, socket) => {
      upgrades++
      socket.destroy()
    })
    const origin = await listen(server)
    const broker = createSocketServer(socket => {
      socket.setEncoding('utf8')
      let line = ''
      socket.on('error', () => {})
      socket.on('data', chunk => {
        line += chunk
        if (!line.endsWith('\n')) return
        try {
          const q = JSON.parse(line)
          const valid =
            Object.keys(q).sort().join(',') === 'caseId,method,origin,path,requestId,stepId,token,version' &&
            q.token === token &&
            q.version === 1 &&
            q.stepId === 'click' &&
            q.origin === origin &&
            q.method === 'POST' &&
            q.path === '/write?mode=' + q.caseId
          requests.push({ caseId: q.caseId, requestId: q.requestId, valid })
          if (q.caseId === 'cancel' || q.caseId === 'session-cancel') return
          socket.end(
            JSON.stringify({
              version: 1,
              requestId: q.requestId,
              answer: q.caseId === 'refuse' || q.caseId === 'session-refuse' ? 'REFUSED' : 'ALLOWED',
            }) + '\n',
          )
        } catch {
          socket.destroy()
        }
      })
    })
    const life = createSocketServer(socket => {
      socket.setEncoding('utf8')
      let line = ''
      socket.on('error', () => {})
      socket.on('data', chunk => {
        line += chunk
        if (line.endsWith('\n')) {
          const m = JSON.parse(line)
          lifecycle.push(m)
          socket.end(JSON.stringify({ type: 'ack', id: m.id }) + '\n')
        }
      })
    })
    try {
      await Promise.all([
        new Promise<void>(r => broker.listen(permissionSocket, r)),
        new Promise<void>(r => life.listen(lifeSocket, r)),
      ])
      const artifact = prepareSeleniumArtifact({ cases, changesData: true })
      const managed = path.join(root, 'managed'),
        exported = path.join(root, 'exported')
      for (const cwd of [managed, exported]) {
        for (const file of artifact.files) {
          const filename = path.join(cwd, file.path)
          await mkdir(path.dirname(filename), { recursive: true })
          await writeFile(filename, file.source)
        }
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, timeout: 120000 })
      }
      for (const file of artifact.files) {
        const bytes = await readFile(path.join(managed, file.path))
        expect(bytes).toEqual(await readFile(path.join(exported, file.path)))
        expect(bytes.includes(tlsOptions.key) || bytes.includes(Buffer.from(leafDirectory))).toBe(false)
        expect(bytes.includes(Buffer.from(sessionSecret))).toBe(false)
      }
      const run = async (
        id: string,
        options: {
          permission?: boolean
          cancel?: boolean
          cancelNavigation?: boolean
          copy?: boolean
          ca?: string
          trustHash?: string
          builtin?: boolean
          ownedLoopback?: boolean
          target?: string
          session?: boolean
        } = {},
      ) => {
        const file = 'tests/' + createHash('sha256').update(id).digest('hex') + '.test.cjs'
        let args = artifact.entrypoint.slice(1).filter(arg => !arg.startsWith('tests/') || arg === file)
        const instrument = ['navigate', 'navigate-text', 'navigate-wrong', 'navigate-cancel'].includes(id)
        const auditFile = path.join(root, id + '-' + String(!!options.copy) + '.navigation.jsonl')
        if (instrument) {
          const preload = path.join(root, id + '-' + String(!!options.copy) + '.preload.cjs')
          await writeFile(
            preload,
            `const {createRequire}=require('node:module')
const {appendFileSync}=require('node:fs')
const nativeRequire=createRequire(require('node:path').join(process.cwd(),'package.json'))
const {Network}=nativeRequire('selenium-webdriver/bidi/generated/network')
const {BrowsingContext}=nativeRequire('selenium-webdriver/bidi/generated/browsing_context')
const audit=record=>appendFileSync(${JSON.stringify(auditFile)},JSON.stringify({at:Date.now(),...record})+'\\n')
for(const cls of [Network,BrowsingContext]){
 const add=cls.prototype.addCallback
 cls.prototype.addCallback=function(descriptor,handler){return add.call(this,descriptor,event=>{audit({event:descriptor.method,navigation:event?.navigation,context:event?.context,blocked:event?.isBlocked,method:event?.request?.method,requestId:event?.request?.request});return handler(event)})}
}
for(const [cls,name] of [[Network,'provideResponse'],[Network,'failRequest'],[BrowsingContext,'getTree'],[BrowsingContext,'navigate']]){
 const fn=cls.prototype[name];cls.prototype[name]=async function(...args){audit({phase:name+' begin',requestId:args[0]?.request});try{const result=await fn.apply(this,args);audit({phase:name+' end',requestId:args[0]?.request});return result}catch(error){audit({phase:name+' error',requestId:args[0]?.request});throw error}}
}
`,
            { mode: 0o600 },
          )
          args = ['--require', preload, ...args]
        }
        const expectedDirectHttpsTrustHash = options.trustHash ?? admittedTrustHash
        // Deliberately do not inherit fixture-key directory, private key, ambient
        // CA override, provider secrets, cookies, proxy credentials or NODE_OPTIONS.
        const env: NodeJS.ProcessEnv = Object.fromEntries(
          ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'CHROME_BIN', 'CHROMEDRIVER_PATH'].flatMap(k =>
            process.env[k] ? [[k, process.env[k]]] : [],
          ),
        )
        Object.assign(env, {
          APPRAISE_BASE_URL: options.target ?? origin,
          APPRAISE_ALLOW_CHANGES: 'true',
          APPRAISE_NATIVE_POLICY: '1',
          APPRAISE_NATIVE_DIRECT_HTTPS_POLICY: 'authorized-request-v1',
          APPRAISE_NATIVE_DIRECT_HTTPS_TRUST_HASH: expectedDirectHttpsTrustHash,
          APPRAISE_NATIVE_LIFECYCLE_SOCKET: lifeSocket,
        })
        if (options.session) env.APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY = 'ephemeral-exact-origin-cookie-v1'
        if (options.ownedLoopback !== false) env.APPRAISE_NATIVE_DIRECT_HTTPS_OWNED_LOOPBACK = '1'
        if (!options.builtin) env.APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE = options.ca ?? caFile
        if (options.permission)
          Object.assign(env, {
            APPRAISE_NATIVE_PERMISSION_MODE: 'per-request-v1',
            APPRAISE_NATIVE_PERMISSION_SOCKET: permissionSocket,
            APPRAISE_NATIVE_PERMISSION_TOKEN: token,
            APPRAISE_NATIVE_PERMISSION_WAIT_MS: '3000',
          })
        if (options.cancel || options.cancelNavigation) {
          await rm(cancelFile, { force: true })
          env.APPRAISE_NATIVE_CANCEL_FILE = cancelFile
        }
        const before = hits.length,
          beforePermission = requests.length,
          beforeLife = lifecycle.length,
          beforeSession = sessionHits.length
        const pending = exec(process.execPath, args, {
          cwd: options.copy ? exported : managed,
          env,
          timeout: 60000,
          maxBuffer: 2 * 1024 * 1024,
        }).then(
          x => ({ code: 0, ...x }),
          x => ({ code: Number(x.code) || 1, stdout: String(x.stdout ?? ''), stderr: String(x.stderr ?? '') }),
        )
        if (options.cancel) {
          const deadline = Date.now() + 15000
          while (requests.length === beforePermission && Date.now() < deadline)
            await new Promise(r => setTimeout(r, 25))
          expect(requests.length).toBe(beforePermission + 1)
          await writeFile(cancelFile, 'stop')
        }
        if (options.cancelNavigation) {
          const deadline = Date.now() + 15000
          while (!hits.slice(before).some(h => h.url === '/hold-cart') && Date.now() < deadline)
            await new Promise(r => setTimeout(r, 25))
          expect(hits.slice(before).filter(h => h.url === '/hold-cart')).toHaveLength(1)
          await writeFile(cancelFile, 'stop')
        }
        const result = await pending
        expect(
          (result.stdout + result.stderr).includes(sessionSecret),
          'Runtime receipt contains protected token',
        ).toBe(false)
        const expectedCases = [{ caseId: id, stepIds: cases.find(c => c.caseId === id)!.steps.map(s => s.stepId) }]
        const input = {
          reportText: result.stdout,
          exitCode: result.code,
          expectedCases,
          expectedDirectHttpsTrustHash,
          expectedDirectHttpsSessionPolicy: options.session ? ('ephemeral-exact-origin-cookie-v1' as const) : null,
        }
        return {
          result,
          projected: parseSeleniumNativeResult(input).cases[0],
          policy: parseSeleniumNativePolicyEvidence(input)[0]?.policy,
          life: parseSeleniumBrowserLifecycle(input)[0]?.events,
          hits: hits.slice(before),
          requests: requests.slice(beforePermission),
          events: lifecycle.slice(beforeLife),
          sessionHits: sessionHits.slice(beforeSession),
          navigationAudit: instrument
            ? await readFile(auditFile, 'utf8').catch(() => 'No bounded navigation observation')
            : '',
        }
      }
      const read = await run('read')
      expect(
        read.projected.status,
        read.result.stdout +
          '\n' +
          read.result.stderr +
          '\nOwned fixture upstream evidence: ' +
          JSON.stringify(read.hits.map(({ method, url, tls }) => ({ method, url, tls }))),
      ).toBe('passed')
      expect(read.hits).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ method: 'GET', url: '/get', tls: true }),
          expect.objectContaining({ method: 'HEAD', url: '/head', tls: true }),
        ]),
      )
      expect(read.policy).toMatchObject({
        scope: 'https-direct-authorized-read-v1',
        directTrustHash: admittedTrustHash,
        directTrustMode: 'custom-public-ca',
        continuedReadRequests: 0,
        proxiedReadAttempts: 0,
        tlsRejectedRequests: 0,
        directAuthorizedReadRequests: expect.any(Number),
        directFulfilledResponses: expect.any(Number),
      })
      expect(read.events.map(e => e.type)).toEqual(['launch', 'closed'])
      const copy = await run('read', { copy: true })
      expect(copy.projected.status, copy.result.stdout).toBe('passed')
      const wrong = await run('wrong')
      expect(wrong.projected.status, wrong.result.stdout).toBe('failed')
      expect(wrong.policy?.scope).toBe('https-direct-authorized-read-v1')
      const missingPage = await run('client-error')
      expect(missingPage.projected.status, missingPage.result.stdout).toBe('passed')
      expect(missingPage.policy?.scope).toBe('https-direct-authorized-read-v1')
      const unhealthy = await run('server-error')
      expect(unhealthy.projected.status, unhealthy.result.stdout).toBe('failed')
      expect(unhealthy.policy?.scope).toBe('https-direct-authorized-read-v1')
      const approved = await run('allow', { permission: true })
      expect(approved.projected.status, approved.result.stdout + '\n' + approved.result.stderr).toBe('passed')
      expect(approved.requests).toHaveLength(1)
      expect(approved.requests[0].valid).toBe(true)
      expect(approved.hits.filter(x => x.method === 'POST')).toEqual([
        { method: 'POST', url: '/write?mode=allow', body: 'direct owned body', tls: true, reserved: false },
      ])
      expect(approved.policy).toMatchObject({
        scope: 'https-direct-authorized-per-request-v1',
        directTrustHash: admittedTrustHash,
        directAuthorizedMutationRequests: 1,
        directUpstreamMutationAttempts: 1,
        permissionRequests: 1,
        permissionApprovals: 1,
        permissionConsumes: 1,
        permissionViolations: 0,
        permissionRequestIds: [approved.requests[0].requestId],
        permissionConsumedIds: [approved.requests[0].requestId],
      })
      for (const id of ['navigate', 'navigate-text']) {
        for (const copy of [false, true]) {
          const navigation = await run(id, { permission: true, copy })
          expect(
            navigation.projected.status,
            id +
              ' ' +
              navigation.result.stdout +
              '\n' +
              navigation.result.stderr +
              '\n' +
              JSON.stringify(navigation.hits.map(({ method, url }) => ({ method, url }))) +
              '\n' +
              navigation.navigationAudit.slice(-16000),
          ).toBe('passed')
          expect(navigation.requests).toHaveLength(1)
          expect(navigation.hits.filter(h => h.method === 'POST')).toHaveLength(1)
          expect(navigation.hits.filter(h => h.url === '/cart')).toHaveLength(1)
          expect(navigation.events.map(e => e.type)).toEqual(['launch', 'closed'])
          const nativeEvents = navigation.navigationAudit
            .trim()
            .split('\n')
            .map(line => JSON.parse(line))
          const starts = nativeEvents.filter(e => e.event === 'browsingContext.navigationStarted')
          expect(starts).toHaveLength(2)
          for (const event of starts) {
            const request = nativeEvents.find(
              e => e.event === 'network.beforeRequestSent' && e.navigation === event.navigation && e.blocked,
            )
            expect(request).toBeDefined()
            expect(nativeEvents.some(e => e.phase === 'provideResponse end' && e.requestId === request.requestId)).toBe(
              true,
            )
            expect(
              nativeEvents.some(e => e.event === 'browsingContext.load' && e.navigation === event.navigation),
            ).toBe(true)
          }
        }
      }
      const wrongNavigation = await run('navigate-wrong', { permission: true })
      expect(
        wrongNavigation.projected.status,
        wrongNavigation.result.stdout + '\n' + wrongNavigation.navigationAudit,
      ).toBe('failed')
      expect(wrongNavigation.projected.steps.at(-1)?.status).toBe('failed')
      expect(wrongNavigation.policy).toMatchObject({
        scope: 'https-direct-authorized-per-request-v1',
        permissionConsumes: 1,
      })
      const cancelledNavigation = await run('navigate-cancel', { permission: true, cancelNavigation: true })
      expect(
        cancelledNavigation.projected.status,
        cancelledNavigation.result.stdout + '\n' + cancelledNavigation.navigationAudit,
      ).toBe('error')
      expect(cancelledNavigation.policy).toBeNull()
      expect(cancelledNavigation.hits.filter(h => h.method === 'POST')).toHaveLength(1)
      expect(cancelledNavigation.events.map(e => e.type)).toEqual(['launch', 'closed'])
      const rejectedWrite = await run('post-error', { permission: true })
      expect(rejectedWrite.projected.status, rejectedWrite.result.stdout).toBe('failed')
      expect(rejectedWrite.policy).toMatchObject({
        scope: 'https-direct-authorized-per-request-v1',
        directUpstreamMutationAttempts: 1,
        permissionConsumes: 1,
      })
      expect(rejectedWrite.hits.filter(x => x.method === 'POST')).toHaveLength(1)
      for (const id of [
        'refuse',
        'cancel',
        'replay',
        'late',
        'no-permission',
        'write-redirect',
        'wrong-method',
        'external',
        'redirect',
        'oversize',
        'cookie',
        'encoded',
        'socket',
        'worker',
      ]) {
        const result = await run(id, {
          permission: ['refuse', 'cancel', 'replay', 'late', 'write-redirect', 'wrong-method'].includes(id),
          cancel: id === 'cancel',
        })
        expect(result.projected.status, id + ' ' + result.result.stdout).not.toBe('passed')
        expect(result.policy, id).toBeNull()
        expect(
          result.hits.filter(x => ['POST', 'PUT'].includes(x.method)),
          id,
        ).toHaveLength(['replay', 'write-redirect'].includes(id) ? 1 : 0)
        expect(
          result.requests.every(x => x.valid),
          id,
        ).toBe(true)
        expect(
          result.events.map(e => e.type),
          id,
        ).toEqual(['launch', 'closed'])
        if (id === 'late') expect(result.requests).toHaveLength(0)
      }
      for (const copy of [false, true]) {
        const readSession = await run('session-read', { session: true, copy })
        expect(readSession.projected.status, readSession.result.stdout).toBe('passed')
        expect(readSession.policy).toMatchObject({
          scope: 'https-direct-session-authorized-read-v1',
          directSessionPolicy: 'ephemeral-exact-origin-cookie-v1',
          directSessionAcceptedCookies: 1,
          directSessionStrippedCookieResponses: 1,
          directSessionRejectedCookies: 0,
        })
        expect(readSession.sessionHits).toEqual([
          { method: 'GET', url: '/session?mode=session-read', cookie: false, unexpectedCookie: false },
          { method: 'GET', url: '/session-read?mode=session-read', cookie: true, unexpectedCookie: false },
        ])
        const cart = await run('session-allow', { session: true, permission: true, copy })
        expect(cart.projected.status, cart.result.stdout).toBe('passed')
        expect(cart.policy).toMatchObject({
          scope: 'https-direct-session-authorized-per-request-v1',
          directSessionAcceptedCookies: 1,
          directSessionStrippedCookieResponses: 1,
          directSessionRejectedCookies: 0,
          permissionRequests: 1,
          permissionApprovals: 1,
          permissionConsumes: 1,
        })
        expect(cart.sessionHits).toEqual([
          { method: 'GET', url: '/session?mode=session-allow', cookie: false, unexpectedCookie: false },
          { method: 'POST', url: '/write?mode=session-allow', cookie: false, unexpectedCookie: false },
          { method: 'GET', url: '/session-read?mode=session-allow', cookie: true, unexpectedCookie: false },
        ])
        expect(cart.requests).toHaveLength(1)
        expect(cart.events.map(e => e.type)).toEqual(['launch', 'closed'])
      }
      for (const id of [
        'session-refuse',
        'session-cancel',
        'session-replay',
        'session-domain',
        'session-expired',
        'session-insecure',
        'session-echo-body',
        'session-echo-header',
        'session-reissue',
        'session-external',
        'session-redirect',
      ]) {
        const denied = await run(id, {
          session: true,
          permission: ['session-refuse', 'session-cancel', 'session-replay'].includes(id),
          cancel: id === 'session-cancel',
        })
        expect(denied.projected.status, id + ' ' + denied.result.stdout).toBe('error')
        expect(denied.policy, id).toBeNull()
        expect(
          denied.sessionHits.filter(h => h.method === 'POST'),
          id,
        ).toHaveLength(id === 'session-replay' ? 1 : 0)
        expect(
          denied.sessionHits.every(h => !h.unexpectedCookie),
          id,
        ).toBe(true)
        expect(
          denied.events.map(e => e.type),
          id,
        ).toEqual(['launch', 'closed'])
        if (['session-domain', 'session-expired', 'session-insecure'].includes(id))
          expect(denied.sessionHits, id).toHaveLength(1)
      }
      const missing = await run('session-missing-cookie', { session: true })
      expect(missing.projected.status).toBe('error')
      expect(missing.policy).toBeNull()
      expect(missing.events.map(e => e.type)).toEqual(['launch', 'closed'])
      expect(outsideHits).toBe(0)
      expect(successorHits).toBe(0)
      expect(upgrades).toBe(0)
      for (const [id, config] of [
        ['missing-owned-flag', { ownedLoopback: false }],
        ['localhost-flag', { target: origin.replace('127.0.0.1', 'localhost') }],
      ] as const) {
        const denied = await run(id, config)
        expect(denied.projected.status, denied.result.stdout).toBe('error')
        expect(denied.hits).toHaveLength(0)
        expect(denied.events).toHaveLength(0)
      }
      const invalid = await run('wrong-trust', { trustHash: 'sha256:' + '0'.repeat(64) })
      expect(invalid.projected.status, invalid.result.stdout).toBe('error')
      expect(invalid.hits).toHaveLength(0)
      expect(invalid.events).toHaveLength(0)
      const mismatch = await run('untrusted-ca', { ca: wrongCaFile, trustHash: wrongCaHash })
      expect(mismatch.projected.status, mismatch.result.stdout).toBe('error')
      expect(mismatch.hits).toHaveLength(0)
      expect(mismatch.policy).toBeNull()
      const builtin = await run('builtin-ca', { builtin: true, trustHash: trustHash(rootCertificates) })
      expect(builtin.projected.status, builtin.result.stdout).toBe('error')
      expect(builtin.hits).toHaveLength(0)
      expect(builtin.policy).toBeNull()
      expect(builtin.events).toHaveLength(0)
      expect(hits.every(x => x.tls && !x.reserved)).toBe(true)
    } finally {
      for (const s of [server, external]) {
        s.closeAllConnections()
        await new Promise<void>(r => s.close(() => r()))
      }
      await new Promise<void>(r => broker.close(() => r()))
      await new Promise<void>(r => life.close(() => r()))
      await rm(root, { recursive: true, force: true })
    }
  },
  360000,
)
