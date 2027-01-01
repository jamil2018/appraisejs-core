import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:https'
import { createServer as createSocketServer } from 'node:net'
import { createRequire } from 'node:module'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { rootCertificates } from 'node:tls'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { playwrightDirectHttpsMarker, playwrightDirectHttpsSource, playwrightDirectHttpsTrustHash } from './playwright-direct-https'
import { parsePlaywrightNativePolicyEvidence, parsePlaywrightNativeResult } from './playwright-result'
const exec = promisify(execFile)
type Action = [string, PlaywrightArtifactStep['inputs']]
const open = (url: string): Action => ['browser.navigation.goto', { url }]
const assert = (expected: string): Action => [
  'browser.text.assertion.assert.element.equals.text',
  { elementName: '#status', elementText: expected, shouldEqual: true },
]
const click: Action = ['browser.mouse.click', { target: '#submit' }]
function scenario(caseId: string, actions: Action[]) {
  return {
    caseId,
    scenarioRevisionId: 'rev-direct',
    title: 'Direct trusted HTTPS fixture',
    steps: actions.map(([operationId, inputs], i) => ({
      operationId,
      inputs,
      version: '1' as const,
      stepId: 'step-' + i,
      action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
    })),
  }
}
type BrokerRequest = {
  version: 1
  token: string
  requestId: string
  caseId: string
  stepId: string
  origin: string
  method: string
  path: string
}
type Server = { address: () => { port: number } | string | null }
const address = (server: Server, host = '127.0.0.1') => {
  const result = server.address()
  if (!result || typeof result === 'string') throw Error('Missing owned fixture address.')
  return 'https://' + host + ':' + result.port
}
const close = async (server: { closeAllConnections?: () => void; close: (fn: () => void) => void }) => {
  server.closeAllConnections?.()
  await new Promise<void>(resolve => server.close(resolve))
}
async function publicTrustFixture(root: string) {
  const authority = path.join(root, 'authority')
  await mkdir(authority, { mode: 0o700 })
  await exec(
    'openssl',
    [
      'req',
      '-new',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-sha256',
      '-subj',
      '/CN=Appraise direct owned CA',
      '-addext',
      'basicConstraints=critical,CA:TRUE',
      '-addext',
      'keyUsage=critical,keyCertSign,cRLSign',
      '-keyout',
      'ca-key.pem',
      '-out',
      'ca.pem',
    ],
    { cwd: authority },
  )
  async function leaf(name: string, san: string) {
    const ext = path.join(authority, name + '.ext'),
      key = path.join(authority, name + '.key'),
      cert = path.join(authority, name + '.pem')
    await writeFile(
      ext,
      'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=' +
        san +
        '\n',
    )
    await exec(
      'openssl',
      [
        'req',
        '-new',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-sha256',
        '-subj',
        '/CN=Owned fixture leaf',
        '-keyout',
        key,
        '-out',
        name + '.csr',
      ],
      { cwd: authority },
    )
    await exec(
      'openssl',
      [
        'x509',
        '-req',
        '-in',
        name + '.csr',
        '-CA',
        'ca.pem',
        '-CAkey',
        'ca-key.pem',
        '-CAcreateserial',
        '-days',
        '1',
        '-sha256',
        '-extfile',
        ext,
        '-out',
        cert,
      ],
      { cwd: authority },
    )
    return { key: await readFile(key), cert: await readFile(cert) }
  }
  const valid = await leaf('valid', 'IP:127.0.0.1,DNS:localhost')
  const wrongName = await leaf('wrong', 'IP:127.0.0.2,DNS:invalid.test')
  const rotated = await leaf('rotated', 'IP:127.0.0.1,DNS:localhost')
  const ca = await readFile(path.join(authority, 'ca.pem'))
  const publicDir = path.join(root, 'public-ca')
  await mkdir(publicDir, { mode: 0o700 })
  const caFile = path.join(publicDir, 'ca.pem')
  await writeFile(caFile, ca, { mode: 0o600 })
  // No private key file exists when the child worker starts. The HTTPS fixture
  // parent alone retains keys in memory; the worker receives a public root only.
  await rm(authority, { recursive: true, force: true })
  return {
    valid,
    wrongName,
    rotated,
    caFile,
    trustHash: playwrightDirectHttpsTrustHash([ca]),
    privateKeys: [valid.key, wrongName.key, rotated.key],
  }
}
async function browserHome(root: string, name: string, ca?: string) {
  const home = path.join(root, name),
    nss = path.join(home, '.pki', 'nssdb')
  await mkdir(nss, { recursive: true, mode: 0o700 })
  await chmod(home, 0o700)
  await mkdir(path.join(home, '.cache'), { mode: 0o700 })
  await symlink(path.join(homedir(), '.cache', 'ms-playwright'), path.join(home, '.cache', 'ms-playwright'))
  await exec('certutil', ['-N', '--empty-password', '-d', 'sql:' + nss])
  if (ca)
    await exec('certutil', ['-A', '-d', 'sql:' + nss, '-n', 'Appraise portable fixture CA', '-t', 'C,,', '-i', ca])
  return home
}
it('prepares a distinct direct HTTPS capability with no browser target certificate override or private key requirement', () => {
  const artifact = preparePlaywrightArtifact({ cases: [scenario('direct', [open('/'), assert('ok')])] })
  const policy = artifact.files.find(f => f.path === 'managed-policy.cjs')!.source
  expect(policy).toContain(playwrightDirectHttpsMarker)
  expect(policy).toContain('route.fulfill(result.response)')
  expect(artifact.files.find(f=>f.path==='direct-session.cjs')?.source).toContain('appraise-native-direct-session: ephemeral-exact-origin-cookie-v1')
  expect(policy).toContain('tls.rootCertificates')
  expect(policy).toContain('rejectUnauthorized:true')
  // The legacy owned relay is deliberately still present in this artifact.
  // The direct branch uses only a public root and deny-all proxy, no relay key.
  const direct = policy.slice(policy.indexOf('const DIRECT_REQUESTS='))
  expect(direct).not.toContain('private-key.pem')
  expect(direct).not.toContain('net.connect')
  expect(direct).not.toContain('ignore-certificate-errors')
  expect(artifact.files.some(f => f.path === 'direct-https-reporter.cjs')).toBe(true)
  expect(() => new Function(policy)).not.toThrow()
  expect(() => new Function(artifact.files.find(f => f.path === 'playwright.config.cjs')!.source)).not.toThrow()
})

it('pins one public DNS snapshot, rejects private/mixed answers and requires explicit owned loopback', async () => {
  const actualRequire = createRequire(import.meta.url)
  const env: NodeJS.ProcessEnv = {}
  let answers = [{ address: '93.184.216.34', family: 4 }], calls = 0
  const mockRequire = (id: string) => id === 'node:dns/promises'
    ? { lookup: async (_host: string, opts: unknown) => {
        expect(opts).toEqual({ all: true, verbatim: true })
        calls++
        return answers
      } }
    : actualRequire(id)
  // Exercise the actual emitted helper, with no external DNS or HTTP calls.
  const runtime = new Function('require', 'process', playwrightDirectHttpsSource +
    '\nreturn {directPinnedTarget,directPinnedLookup,directPublicIPv4}')(mockRequire, { env })
  const pin = (host: string, mode = 'node-builtin-ca') => runtime.directPinnedTarget(new URL('https://' + host), mode)
  const selected = await pin('public.example')
  expect(calls).toBe(1)
  answers = [{ address: '169.254.169.254', family: 4 }]
  const lookup = runtime.directPinnedLookup(selected)
  const result = await new Promise((resolve, reject) => lookup('public.example', { all: true },
    (error: Error | null, values: unknown) => error ? reject(error) : resolve(values)))
  expect(result).toEqual([{ address: '93.184.216.34', family: 4 }])
  expect(calls).toBe(1)
  await expect(pin('public.example')).rejects.toThrow()
  answers = [{ address: '93.184.216.34', family: 4 }, { address: '10.1.2.3', family: 4 }]
  await expect(pin('mixed.example')).rejects.toThrow()
  answers = [{ address: '93.184.216.34', family: 4 }, { address: '::1', family: 6 }]
  await expect(pin('mixed.example')).rejects.toThrow()
  answers = []
  await expect(pin('empty.example')).rejects.toThrow()
  for (const ip of ['0.0.0.0','10.0.0.1','100.100.100.200','127.0.0.1','169.254.169.254','172.20.1.1','192.0.2.1','192.168.1.1','198.18.0.1','198.51.100.1','203.0.113.1','224.0.0.1','255.255.255.255'])
    await expect(pin(ip)).rejects.toThrow()
  await expect(pin('localhost:8443', 'custom-public-ca')).rejects.toThrow()
  env.APPRAISE_NATIVE_DIRECT_HTTPS_OWNED_LOOPBACK = '1'
  await expect(pin('127.0.0.1:8443')).rejects.toThrow()
  await expect(pin('127.0.0.1', 'custom-public-ca')).rejects.toThrow()
  await expect(pin('127.0.0.2:8443', 'custom-public-ca')).rejects.toThrow()
  await expect(pin('public.example:8443', 'custom-public-ca')).rejects.toThrow()
  expect(await pin('127.0.0.1:8443', 'custom-public-ca')).toEqual({ host:'127.0.0.1', address:'127.0.0.1', port:8443 })
  answers = [{address:'::1',family:6},{address:'127.0.0.1',family:4}]
  expect(await pin('localhost:8443','custom-public-ca')).toEqual({host:'localhost',address:'127.0.0.1',port:8443})
  answers.push({address:'10.0.0.1',family:4})
  await expect(pin('localhost:8443', 'custom-public-ca')).rejects.toThrow()
})

describe.skipIf(process.platform !== 'linux' || process.env.APPRAISE_NATIVE_PLAYWRIGHT_DIRECT_HTTPS_PROOF !== '1')(
  'physical direct HTTPS browser fulfillment and independent upstream TLS',
  () => {
    it('authorizes exact real upstream requests with no target key in worker, no browser bypass, no replay or ambient cookies', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'pw-direct-https-'))
      const fixture = await publicTrustFixture(root)
      const alternateRoot = path.join(root,'alternate-authority')
      await mkdir(alternateRoot,{mode:0o700})
      const alternate = await publicTrustFixture(alternateRoot)
      const untrustedHome = await browserHome(root, 'untrusted-browser')
      const trustedHome = await browserHome(root, 'trusted-portable-browser', fixture.caFile)
      const token = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '')
      const brokerPath = path.join(root, 'broker.sock'),
        lifePath = path.join(root, 'life.sock'),
        cancelFile = path.join(root, 'cancel.signal')
      const protectedText = 'synthetic-observed-secret-' + randomUUID()
      const deniedMetadata = 'synthetic-unreviewed-metadata-' + randomUUID()
      const sessionToken = 'fixtureSession'+randomUUID().replace(/-/g,'')
      const sessionCookie = 'visitor='+sessionToken
      const sessionHeader = sessionCookie+'; Secure; HttpOnly; Path=/; SameSite=Lax'
      const requests: Array<{
        method: string
        path: string
        body?: string
        cookie?: string
        authorization?: string
        grant?: unknown
      }> = []
      const permissions: BrokerRequest[] = []
      const lives: Array<{ type: string; id: string }> = []
      let connections = 0,
        outsideConnections = 0,
        outsideRequests = 0,
        wrongNameRequests = 0,
        rotatedRequests = 0,
        successors = 0,
        slowActive = 0,
        maxSlowActive = 0
      const outside = createServer(fixture.valid, (_req, res) => {
        outsideRequests++
        res.end('outside')
      })
      outside.on('connection', () => outsideConnections++)
      const wrongName = createServer(fixture.wrongName, (_req, res) => {
        wrongNameRequests++
        res.end('<p id="status">ok</p>')
      })
      const rotated = createServer(fixture.rotated, (_req, res) => {
        rotatedRequests++
        res.writeHead(200, { 'Content-Type': 'text/html' }).end('<p id="status">ok</p>')
      })
      const inner = createServer(fixture.valid, (req, res) => {
        const record = {
          method: req.method || '',
          path: req.url || '',
          cookie: req.headers.cookie,
          authorization: req.headers.authorization,
          grant: req.headers['x-appraise-native-permission-grant'],
        }
        requests.push(record)
        if (req.url === '/after') {
          successors++
          res.end('<p id="status">ok</p>')
          return
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          let body = ''
          req.on('data', chunk => (body += String(chunk)))
          req.on('end', () => {
            Object.assign(record, { body })
            if (req.url === '/session-write') {
              const valid=req.headers.cookie===sessionCookie&&body==='synthetic=fixture'
              res.writeHead(valid?200:403,{'Content-Type':'text/html'}).end('<p id="status">'+(valid?'ok':'bad session')+'</p>')
              return
            }
            if (req.url === '/write-cookie') {
              res.writeHead(200, {'Content-Type':'text/html','Set-Cookie':'visitor='+deniedMetadata+'; HttpOnly; Secure'})
                .end('<p id="status">ok</p><script>fetch("/cookie-probe");fetch("/write-cookie",{method:"POST",body:"replay"}).catch(()=>{})</script>')
              return
            }
            if (req.url === '/write-redirect') {
              res.writeHead(303, { location: '/after' }).end()
              return
            }
            res
              .writeHead(200, { 'Content-Type': 'text/html' })
              .end(
                '<p id="status">ok</p>' +
                  (req.url === '/write-repeat'
                    ? '<script>fetch("/write-repeat",{method:"POST",body:"second"}).catch(()=>{})</script>'
                    : '') +
                  (req.url === '/write-second'
                    ? '<form method=POST action=/write-second><button id=submit>Submit again</button></form>'
                    : ''),
              )
          })
          return
        }
        if (req.url === '/redirect-read') {
          res.writeHead(302, { location: '/after' }).end()
          return
        }
        if (req.url === '/redirect-external') {
          res.writeHead(302, { location: address(outside) + '/after' }).end()
          return
        }
        if (req.url === '/oversize') {
          res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': 5 * 1024 * 1024 }).end()
          return
        }
        if (req.url === '/stream-oversize') {
          res.writeHead(200, { 'Content-Type': 'text/plain' })
          const payload = Buffer.alloc(1024 * 1024, 65)
          for (let i = 0; i < 5; i++) res.write(payload)
          res.end()
          return
        }
        if (req.url === '/compressed') {
          res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip' }).end('not consumed')
          return
        }
        if (req.url === '/attachment') {
          res
            .writeHead(200, {
              'Content-Type': 'text/html',
              'Content-Disposition': 'attachment; filename=forbidden.html',
            })
            .end('not consumed')
          return
        }
        if (req.url === '/session-start'||req.url==='/session-form'){
          const valid=req.headers.cookie===undefined
          res.writeHead(valid?200:403,{'Content-Type':'text/html','Set-Cookie':sessionHeader})
            .end(req.url==='/session-form'
              ? '<p id="status">pending</p><script>if(document.cookie)document.getElementById("status").textContent="browser leak"</script><form method=POST action=/session-write><input name=synthetic value=fixture><button id=submit>Submit</button></form>'
              : '<p id="status">pending</p><script>fetch("/session-check").then(r=>r.text()).then(t=>document.getElementById("status").textContent=document.cookie?"browser leak":t)</script>')
          return
        }
        if(req.url==='/session-check'){
          res.writeHead(200,{'Content-Type':'text/plain'}).end(req.headers.cookie===sessionCookie?'ok':'missing session');return
        }
        if(req.url==='/session-echo'||req.url==='/session-echo-header'){
          const headers:Record<string,string>={'Content-Type':'text/html'}
          if(req.url==='/session-echo-header')headers['X-Synthetic-Trace']=sessionToken
          res.writeHead(200,headers).end('<p id="status">'+(req.url==='/session-echo'?sessionToken:'ok')+'</p>');return
        }
        if(req.url==='/session-rotate'){
          res.writeHead(200,{'Content-Type':'text/html','Set-Cookie':sessionHeader}).end('<p id="status">ok</p>');return
        }
        if(req.url==='/session-hold'){
          void writeFile(cancelFile,'cancel');return
        }
        if(req.url?.startsWith('/session-invalid-')){
          const invalid:Record<string,string>={
            domain:sessionHeader+'; Domain=127.0.0.1',
            path:sessionCookie+'; Secure; HttpOnly; Path=/checkout',
            secure:sessionCookie+'; HttpOnly; Path=/',
            httponly:sessionCookie+'; Secure; Path=/',
            expires:sessionHeader+'; Max-Age=600',
            duplicate:sessionHeader+'; Secure',
          }
          const value=invalid[req.url.slice('/session-invalid-'.length)]
          res.writeHead(200,{'Content-Type':'text/html','Set-Cookie':value||sessionHeader})
            .end('<p id="status">ok</p><script>fetch("/cookie-probe")</script>')
          return
        }
        if (req.url === '/resource' || req.url === '/favicon.ico' || req.url === '/cookie-probe') {
          res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok')
          return
        }
        if (req.url === '/hold') {
          void writeFile(cancelFile, 'cancel')
          return
        }
        if (req.url?.startsWith('/slow-resource')) {
          slowActive++
          maxSlowActive = Math.max(maxSlowActive, slowActive)
          res.once('close', () => slowActive--)
          setTimeout(() => {
            if (!res.destroyed) res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok')
          }, 500)
          return
        }
        if (req.url?.startsWith('/aggregate-resource')) {
          res.writeHead(200, { 'Content-Type': 'text/plain' }).end(Buffer.alloc(3 * 1024 * 1024, 65))
          return
        }
        const scripts: Record<string, string> = {
          '/read':
            "Promise.all([fetch('/resource'),fetch('/resource',{method:'HEAD'})]).then(()=>document.getElementById('status').textContent='ok')",
          '/blocked-post':
            "fetch('/write',{method:'POST',body:'forbidden'}).catch(()=>{}).finally(()=>document.getElementById('status').textContent='ok')",
          '/blocked-put':
            "fetch('/write',{method:'PUT',body:'forbidden'}).catch(()=>{}).finally(()=>document.getElementById('status').textContent='ok')",
          '/outside':
            'fetch(' +
            JSON.stringify(address(outside) + '/out') +
            ").catch(()=>{}).finally(()=>document.getElementById('status').textContent='ok')",
          '/socket':
            'const ws=new WebSocket(' +
            JSON.stringify(address(outside).replace('https:', 'wss:') + '/socket') +
            ");ws.onerror=()=>document.getElementById('status').textContent='ok';ws.onclose=()=>document.getElementById('status').textContent='ok'",
          '/many':
            "Promise.all(Array.from({length:20},(_,i)=>fetch('/slow-resource?i='+i).catch(()=>{}))).then(()=>document.getElementById('status').textContent='ok')",
          '/aggregate':
            "(async()=>{for(let i=0;i<6;i++)await fetch('/aggregate-resource?i='+i).then(r=>r.arrayBuffer()).catch(()=>{});document.getElementById('status').textContent='ok'})()",
          '/service-worker':
            "navigator.serviceWorker.register('/sw.js').catch(()=>{}).finally(()=>document.getElementById('status').textContent='ok')",
          '/cookie-response': "fetch('/cookie-probe').then(()=>document.getElementById('status').textContent='ok')",
          '/cookie-response2': "fetch('/cookie-probe').then(()=>document.getElementById('status').textContent='ok')",
          '/cookie-local':
            "document.cookie='synthetic=local';fetch('/cookie-probe').catch(()=>{}).finally(()=>document.getElementById('status').textContent='ok')",
          '/auth-header':
            "fetch('/cookie-probe',{headers:{Authorization:'Bearer " +
            deniedMetadata +
            "'}}).catch(()=>{}).finally(()=>document.getElementById('status').textContent='ok')",
          '/secret-query':
            "fetch('/cookie-probe?token=" +
            deniedMetadata +
            "').catch(()=>{}).finally(()=>document.getElementById('status').textContent='ok')",
        }
        if (req.url === '/cookie-response')
          res.setHeader('Set-Cookie', 'synthetic=' + deniedMetadata + '; HttpOnly; Secure')
        if (req.url === '/cookie-response2') res.setHeader('Set-Cookie2', 'synthetic='+deniedMetadata)
        if (req.url === '/sensitive-observed') {
          res.writeHead(200, { 'Content-Type': 'text/html' }).end('<p id="status">' + protectedText + '</p>')
          return
        }
        const endpoint =
          req.url === '/form-repeat'
            ? '/write-repeat'
            : req.url === '/form-redirect'
              ? '/write-redirect'
              : req.url === '/form-second'
                ? '/write-second'
                : req.url === '/form-cookie' ? '/write-cookie' : '/write'
        res
          .writeHead(200, { 'Content-Type': 'text/html' })
          .end(
            req.url?.startsWith('/form')
              ? '<form method="POST" action="' +
                  endpoint +
                  '"><input name="synthetic" value="fixture"><button id="submit">Submit</button></form><p id="status">pending</p>'
              : '<p id="status">pending</p><script>' +
                  (scripts[req.url || ''] || 'document.getElementById("status").textContent="ok"') +
                  '</script>',
          )
      })
      inner.on('connection', () => connections++)
      const broker = createSocketServer(socket => {
        let text = ''
        socket.setEncoding('utf8')
        socket.on('error', () => {})
        socket.on('data', chunk => {
          text += chunk
          if (!text.endsWith('\n')) return
          const request = JSON.parse(text) as BrokerRequest
          permissions.push(request)
          const expected = (
            {
              approved: '/write',
              'wrong-post': '/write',
              refused: '/write',
              timeout: '/write',
              cancel: '/write',
              repeat: '/write-repeat',
              'redirect-post': '/write-redirect',
              'second-action': '/write-second',
              'cookie-post': '/write-cookie',
              'session-post': '/session-write',
            } as Record<string, string>
          )[request.caseId]
          if (
            request.version !== 1 ||
            request.token !== token ||
            request.origin !== address(inner) ||
            request.method !== 'POST' ||
            request.stepId !== 'step-1' ||
            !expected ||
            request.path !== expected
          ) {
            socket.end(JSON.stringify({ version: 1, requestId: request.requestId, answer: 'REFUSED' }) + '\n')
            return
          }
          if (request.caseId === 'cancel') {
            void writeFile(cancelFile, 'cancel')
            return
          }
          if (request.caseId === 'timeout') return
          socket.end(
            JSON.stringify({
              version: 1,
              requestId: request.requestId,
              answer: request.caseId === 'refused' ? 'REFUSED' : 'ALLOWED',
            }) + '\n',
          )
        })
      })
      const life = createSocketServer(socket => {
        let text = ''
        socket.setEncoding('utf8')
        socket.on('error', () => {})
        socket.on('data', chunk => {
          text += chunk
          if (!text.endsWith('\n')) return
          const event = JSON.parse(text)
          lives.push(event)
          socket.end(JSON.stringify({ type: 'ack', id: event.id }) + '\n')
        })
      })
      try {
        await Promise.all(
          [inner, outside, wrongName, rotated].map(
            server => new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)),
          ),
        )
        await new Promise<void>(resolve => broker.listen(brokerPath, resolve))
        await new Promise<void>(resolve => life.listen(lifePath, resolve))
        const target = address(inner),
          cli = path.resolve('node_modules/@playwright/test/cli.js'),
          nodePath = path.resolve('node_modules')
        const read = (id: string, url = '/read', expected = 'ok') => scenario(id, [open(url), assert(expected)])
        const write = (id: string, url = '/form', expected = 'ok') => scenario(id, [open(url), click, assert(expected)])
        async function run(
          name: string,
          cases: ReturnType<typeof scenario>[],
          opts: {
            permission?: boolean
            managed?: boolean
            browserTrusted?: boolean
            origin?: string
            artifact?: ReturnType<typeof preparePlaywrightArtifact>
            cancel?: boolean
            builtin?: boolean
            alternateCA?: boolean
            ownedLoopback?: boolean
            session?: boolean
            expectedTrustHash?: string | null
          } = {},
        ) {
          const artifact = opts.artifact ?? preparePlaywrightArtifact({ cases })
          const cwd = path.join(root, 'artifact-' + name)
          for (const file of artifact.files) {
            const filePath = path.join(cwd, file.path)
            await mkdir(path.dirname(filePath), { recursive: true })
            await writeFile(filePath, file.source)
          }
          const managed = opts.managed !== false,
            trustHash = opts.builtin ? playwrightDirectHttpsTrustHash(rootCertificates) : opts.alternateCA ? alternate.trustHash : fixture.trustHash
          const env: NodeJS.ProcessEnv = {
            PATH: process.env.PATH,
            HOME: opts.browserTrusted ? trustedHome : untrustedHome,
            NODE_PATH: nodePath,
            APPRAISE_BASE_URL: opts.origin ?? target,
            APPRAISE_ALLOW_CHANGES: opts.permission ? 'true' : 'false',
            ...(managed
              ? {
                  APPRAISE_NATIVE_POLICY: '1',
                  APPRAISE_NATIVE_DIRECT_HTTPS_POLICY: 'authorized-request-v1',
                  ...(opts.session?{APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY:'ephemeral-exact-origin-cookie-v1'}:{}),
                  ...(opts.ownedLoopback === false ? {} : {APPRAISE_NATIVE_DIRECT_HTTPS_OWNED_LOOPBACK:'1'}),
                  ...(opts.builtin ? {} : { APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE: opts.alternateCA ? alternate.caFile : fixture.caFile }),
                  ...(opts.expectedTrustHash === null
                    ? {}
                    : { APPRAISE_NATIVE_DIRECT_HTTPS_TRUST_HASH: opts.expectedTrustHash ?? trustHash }),
                  APPRAISE_NATIVE_LIFECYCLE_SOCKET: lifePath,
                }
              : {}),
            ...(managed && opts.permission
              ? {
                  APPRAISE_NATIVE_PERMISSION_MODE: 'per-request-v1',
                  APPRAISE_NATIVE_PERMISSION_SOCKET: brokerPath,
                  APPRAISE_NATIVE_PERMISSION_TOKEN: token,
                  APPRAISE_NATIVE_PERMISSION_WAIT_MS: '800',
                }
              : {}),
            ...(opts.cancel ? { APPRAISE_NATIVE_CANCEL_FILE: cancelFile } : {}),
          }
          const execution = await exec(process.execPath, [cli, 'test'], {
            cwd,
            env,
            timeout: 90000,
            maxBuffer: 4 * 1024 * 1024,
          }).then(
            result => ({ exitCode: 0, stdout: result.stdout, stderr: result.stderr }),
            e => ({ exitCode: Number(e.code), stdout: String(e.stdout || ''), stderr: String(e.stderr || '') }),
          )
          const reportText = await readFile(path.join(cwd, 'test-results/report.json'), 'utf8')
          const payload = {
            reportText,
            exitCode: execution.exitCode,
            expectedCases: cases.map(c => ({ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) })),
            requireManagedPolicy: managed,
            requireManagedPermission: Boolean(opts.permission && managed),
            requireManagedDirectHttpsPolicy: managed,
            requireManagedDirectHttpsSessionPolicy: Boolean(managed&&opts.session),
            expectedDirectHttpsTrustHash: managed ? trustHash : undefined,
          }
          const result = parsePlaywrightNativeResult(payload),
            evidence = parsePlaywrightNativePolicyEvidence(payload).cases
          for (const file of artifact.files)
            expect((await readFile(path.join(cwd, file.path), 'utf8')) === file.source).toBe(true)
          for (const key of [...fixture.privateKeys,...alternate.privateKeys])
            expect(
              reportText.includes(key.toString()) ||
                execution.stdout.includes(key.toString()) ||
                execution.stderr.includes(key.toString()) ||
                artifact.files.some(f => f.source.includes(key.toString())),
            ).toBe(false)
          if (managed) {
            for (const protectedValue of [protectedText, deniedMetadata, token, sessionToken]) {
              expect(
                reportText.includes(protectedValue) ||
                  execution.stdout.includes(protectedValue) ||
                  execution.stderr.includes(protectedValue),
              ).toBe(false)
              const scan = async (directory: string) => {
                for (const item of await readdir(directory, { withFileTypes: true })) {
                  const file = path.join(directory, item.name)
                  if (item.isDirectory()) await scan(file)
                  else if (item.isFile())
                    expect((await readFile(file)).includes(Buffer.from(protectedValue)), 'Protected value in native synthetic output file '+path.relative(cwd,file)).toBe(false)
                }
              }
              await scan(cwd)
            }
          }
          return { artifact, result, evidence, payload }
        }
        const same = read('same-source'),
          prepared = preparePlaywrightArtifact({ cases: [same] })
        const before = connections,
          requestsBefore = requests.length
        const managed = await run('managed-read', [same], { artifact: prepared })
        expect(managed.result.cases[0].status).toBe('passed')
        const receipt = managed.evidence[0].policyReceipt!
        expect(receipt).toMatchObject({
          scope: 'https-direct-authorized-read-v1',
          directTrustHash: fixture.trustHash,
          directTrustMode: 'custom-public-ca',
          continuedReadRequests: 0,
          proxiedReadAttempts: 0,
          tlsRejectedRequests: 0,
          deniedRequests: 0,
        })
        expect(receipt.directUpstreamReadAttempts).toBeGreaterThanOrEqual(3)
        expect(receipt.directFulfilledResponses).toBe(receipt.directUpstreamReadAttempts)
        expect(connections - before).toBe(receipt.directUpstreamReadAttempts)
        expect(requests.length - requestsBefore).toBe(receipt.directUpstreamReadAttempts)
        expect(() =>
          parsePlaywrightNativeResult({ ...managed.payload, expectedDirectHttpsTrustHash: undefined }),
        ).toThrow()
        expect(() =>
          parsePlaywrightNativeResult({ ...managed.payload, expectedDirectHttpsTrustHash: 'sha256:' + '0'.repeat(64) }),
        ).toThrow()
        // Portable Chromium cannot validate the synthetic target in the untrusted
        // browser HOME; managed route fulfillment validated it independently.
        const directBrowser = await run('portable-untrusted', [same], { artifact: prepared, managed: false })
        expect(directBrowser.result.cases[0].status).toBe('error')
        const portable = await run('portable-trusted', [same], {
          artifact: prepared,
          managed: false,
          browserTrusted: true,
        })
        expect(portable.result.cases[0].status).toBe('passed')
        expect(portable.evidence[0].policyReceipt).toBeNull()
        const named = await run('named-origin', [read('named', '/')], { origin: address(inner, 'localhost') })
        expect(named.result.cases[0].status).toBe('passed')
        const rotatedActual = await run('rotated-same-ca', [read('rotated', '/')], { origin: address(rotated) })
        expect(rotatedActual.result.cases[0].status).toBe('passed')
        expect(rotatedRequests).toBeGreaterThan(0)
        const wrong = await run('wrong-host', [read('wrong-host', '/')], { origin: address(wrongName) })
        expect(wrong.result.cases[0].status).toBe('error')
        expect(wrongNameRequests).toBe(0)
        expect(wrong.evidence[0].policyReceipt!.tlsRejectedRequests).toBeGreaterThan(0)
        const beforeBuiltin = requests.length
        const builtin = await run('builtin-ca', [read('builtin-ca', '/')], { builtin: true })
        expect(builtin.result.cases[0].status).toBe('error')
        expect(builtin.evidence[0].policyReceipt).toBeNull()
        expect(requests.length).toBe(beforeBuiltin)
        const wrongAuthority = await run('wrong-ca',[read('wrong-ca')],{alternateCA:true})
        expect(wrongAuthority.result.cases[0].status).toBe('error')
        expect(wrongAuthority.evidence[0].policyReceipt!.tlsRejectedRequests).toBeGreaterThan(0)
        expect(requests.length).toBe(beforeBuiltin)
        const beforeOwned = lives.length
        const missingOwned = await run('missing-owned', [read('missing-owned')], { ownedLoopback:false })
        expect(missingOwned.result.cases[0].status).toBe('error')
        expect(missingOwned.evidence[0].policyReceipt).toBeNull()
        const missingOwnedName = await run('missing-owned-name', [read('missing-owned-name')], { ownedLoopback:false,origin:address(inner,'localhost') })
        expect(missingOwnedName.result.cases[0].status).toBe('error')
        expect(missingOwnedName.evidence[0].policyReceipt).toBeNull()
        expect(lives.length).toBe(beforeOwned)
        expect(requests.length).toBe(beforeBuiltin)
        const beforeTrust = requests.length,
          beforeLife = lives.length
        for (const [id, expectedTrustHash] of [
          ['missing-trust', null],
          ['wrong-trust', 'sha256:' + '0'.repeat(64)],
        ] as const) {
          const rejected = await run(id, [read(id)], { expectedTrustHash })
          expect(rejected.result.cases[0].status).toBe('error')
          expect(rejected.evidence[0].policyReceipt).toBeNull()
        }
        expect(requests.length).toBe(beforeTrust)
        expect(lives.length).toBe(beforeLife)
        const secretFailure = await run('sensitive-observed', [
          read('sensitive-observed', '/sensitive-observed', 'public expectation'),
        ])
        expect(secretFailure.result.cases[0].status).toBe('failed')
        expect(secretFailure.evidence[0].policyReceipt!.tlsVerifiedRequests).toBeGreaterThan(0)
        const denied = await run('denied', [
          read('blocked-post', '/blocked-post'),
          read('blocked-put', '/blocked-put'),
          read('outside', '/outside'),
          read('socket', '/socket'),
          read('redirect-read', '/redirect-read'),
          read('redirect-external', '/redirect-external'),
          read('oversize', '/oversize'),
          read('stream', '/stream-oversize'),
          read('compressed', '/compressed'),
          read('attachment', '/attachment'),
          read('auth-header', '/auth-header'),
          read('secret-query', '/secret-query'),
        ])
        expect(denied.result.cases.map(c => c.status)).toEqual(Array(12).fill('error'))
        expect(outsideRequests).toBe(0)
        expect(outsideConnections).toBe(0)
        expect(successors).toBe(0)
        expect(
          requests.some(
            r =>
              r.method === 'POST' ||
              r.method === 'PUT' ||
              r.authorization ||
              r.cookie ||
              r.path.includes(deniedMetadata),
          ),
        ).toBe(false)
        const many = await run('many', [read('many', '/many')])
        expect(['passed', 'error']).toContain(many.result.cases[0].status)
        const slowHits = requests.filter(r => r.path.startsWith('/slow-resource')).length
        expect(slowHits).toBeGreaterThan(0)
        expect(slowHits).toBeLessThanOrEqual(20)
        expect(maxSlowActive).toBeLessThanOrEqual(8)
        if (many.result.cases[0].status === 'error') expect(slowHits).toBeLessThan(20)
        const aggregate = await run('aggregate', [read('aggregate', '/aggregate')])
        expect(aggregate.result.cases[0].status).toBe('error')
        expect(aggregate.evidence[0].policyReceipt!.directResponseBytes).toBeLessThanOrEqual(16 * 1024 * 1024)
        const beforeCookieProbe = requests.filter(r => r.path === '/cookie-probe').length
        for (const url of ['/cookie-response','/cookie-response2']){
          const cookies = await run('cookies-'+url.slice(1), [read('cookies-'+url.slice(1), url)])
          expect(cookies.result.cases[0].status).toBe('error')
          expect(cookies.evidence[0].policyReceipt!.directDroppedCookieResponses).toBe(1)
          expect(cookies.evidence[0].policyReceipt!.deniedRequests).toBeGreaterThan(0)
          expect(requests.filter(r => r.path === '/cookie-probe').length).toBe(beforeCookieProbe)
        }
        const cookieLocal = await run('cookie-local', [read('cookie-local', '/cookie-local')])
        expect(cookieLocal.result.cases[0].status).toBe('error')
        expect(requests.filter(r => r.path === '/cookie-probe').length).toBe(beforeCookieProbe)
        const worker = await run('worker', [read('worker', '/service-worker')])
        expect(requests.some(r => r.path === '/sw.js')).toBe(false)
        expect(worker.result.cases[0].status).not.toBe('failed')
        const writes = () => requests.filter(r => r.method === 'POST')
        const beforeWrite = connections,
          requestBefore = requests.length
        const approved = await run('approved', [write('approved')], { permission: true })
        expect(approved.result.cases[0].status).toBe('passed')
        expect(approved.evidence[0].policyReceipt).toMatchObject({
          scope: 'https-direct-authorized-per-request-v1',
          permissionRequests: 1,
          permissionApprovals: 1,
          permissionConsumes: 1,
          directAuthorizedMutationRequests: 1,
          directUpstreamMutationAttempts: 1,
          continuedMutationRequests: 0,
          proxiedMutationAttempts: 0,
        })
        expect(writes()).toMatchObject([
          { method: 'POST', path: '/write', body: 'synthetic=fixture', grant: undefined },
        ])
        expect(connections - beforeWrite).toBe(approved.evidence[0].policyReceipt!.tlsVerifiedRequests)
        expect(requests.length - requestBefore).toBe(approved.evidence[0].policyReceipt!.tlsVerifiedRequests)
        const portablePost = await run('portable-approved', [write('approved')], {
          permission: true,
          managed: false,
          browserTrusted: true,
          artifact: approved.artifact,
        })
        expect(portablePost.result.cases[0].status).toBe('passed')
        expect(portablePost.artifact.files).toEqual(approved.artifact.files)
        expect(writes()).toHaveLength(2)
        const wrongPost = await run('wrong-post', [write('wrong-post', '/form', 'wrong')], { permission: true })
        expect(wrongPost.result.cases[0].status).toBe('failed')
        expect(writes()).toHaveLength(3)
        const beforeCookieWrites = writes().length,beforeCookiePermissions = permissions.length
        const cookiePost = await run('cookie-post',[write('cookie-post','/form-cookie')],{permission:true})
        expect(cookiePost.result.cases[0].status).toBe('error')
        expect(cookiePost.evidence[0].policyReceipt).toMatchObject({
          directDroppedCookieResponses:1,permissionRequests:1,permissionApprovals:1,permissionConsumes:1,directUpstreamMutationAttempts:1,
        })
        expect(cookiePost.evidence[0].policyReceipt!.deniedRequests).toBeGreaterThan(0)
        expect(writes()).toHaveLength(beforeCookieWrites+1)
        expect(writes().at(-1)).toMatchObject({path:'/write-cookie',body:'synthetic=fixture',grant:undefined})
        expect(permissions.length).toBe(beforeCookiePermissions+1)
        expect(requests.filter(r=>r.path==='/cookie-probe')).toHaveLength(beforeCookieProbe)
        // A contradictory success receipt with a cookie-bearing response
        // cannot be promoted to a managed verdict by changing JSON.
        const forged = JSON.parse(approved.payload.reportText)
        const tamper = (value: unknown):void => {
          if(!value || typeof value!=='object')return
          const obj = value as Record<string,unknown>
          if(obj.type==='appraise.policyReceipt'&&typeof obj.description==='string'){
            const receipt=JSON.parse(obj.description);receipt.directDroppedCookieResponses=1
            obj.description=JSON.stringify(receipt)
          }
          for(const child of Object.values(obj))tamper(child)
        }
        tamper(forged)
        expect(()=>parsePlaywrightNativeResult({...approved.payload,reportText:JSON.stringify(forged)})).toThrow()
        for (const mode of ['refused', 'timeout', 'cancel'] as const) {
          const before = writes().length,
            beforePermissions = permissions.length,
            beforeLife = lives.length
          const rejected = await run(mode, [write(mode)], { permission: true, cancel: mode === 'cancel' })
          expect(rejected.result.cases[0].status).toBe('error')
          expect(writes()).toHaveLength(before)
          expect(permissions.length - beforePermissions).toBe(1)
          expect(permissions.at(-1)?.caseId).toBe(mode)
          if (mode === 'cancel') {
            expect(await readFile(cancelFile, 'utf8')).toBe('cancel')
            const observed = lives.slice(beforeLife)
            expect(observed.map(e => e.type)).toEqual(['launch', 'closed'])
            expect(observed[0].id).toBe(observed[1].id)
          } else expect(rejected.evidence[0].policyReceipt?.permissionConsumes).toBe(0)
        }
        await rm(cancelFile, { force: true })
        const beforeReadCancel = lives.length,
          holdBefore = requests.filter(r => r.path === '/hold').length
        const readCancel = await run('read-cancel', [read('read-cancel', '/hold')], { cancel: true })
        expect(readCancel.result.cases[0].status).toBe('error')
        expect(await readFile(cancelFile, 'utf8')).toBe('cancel')
        expect(requests.filter(r => r.path === '/hold').length - holdBefore).toBe(1)
        const readClose = lives.slice(beforeReadCancel)
        expect(readClose.map(e => e.type)).toEqual(['launch', 'closed'])
        expect(readClose[0].id).toBe(readClose[1].id)
        await rm(cancelFile, { force: true })
        for (const [id, url] of [
          ['repeat', '/form-repeat'],
          ['redirect-post', '/form-redirect'],
          ['second-action', '/form-second'],
        ] as const) {
          const before = writes().length,
            beforePermissions = permissions.length
          const c = id === 'second-action' ? scenario(id, [open(url), click, click, assert('ok')]) : write(id, url)
          const deniedWrite = await run(id, [c], { permission: true })
          expect(deniedWrite.result.cases[0].status).toBe('error')
          expect(writes().length - before).toBe(1)
          expect(permissions.length - beforePermissions).toBe(1)
        }
        expect(successors).toBe(0)
        expect(outsideConnections).toBe(0)
        // Distinct worker-only session scope; each case receives a new jar,
        // and the browser sees neither Set-Cookie nor document.cookie.
        const initialSessions = requests.length
        const stateful = await run('session-read', [read('session-read-a','/session-start'),read('session-read-b','/session-start')], {session:true})
        expect(stateful.result.cases.map(c=>c.status)).toEqual(['passed','passed'])
        for(const item of stateful.evidence)expect(item.policyReceipt).toMatchObject({
          scope:'https-direct-session-authorized-read-v1',directSessionPolicy:'ephemeral-exact-origin-cookie-v1',
          directSessionAcceptedCookies:1,directSessionStrippedCookieResponses:1,directSessionRejectedCookies:0,
        })
        expect(stateful.evidence.every(e=>(e.policyReceipt?.directSessionCookieRequests??0)>=1)).toBe(true)
        const sessionReads=requests.slice(initialSessions)
        expect(sessionReads.filter(r=>r.path==='/session-start').length).toBe(2)
        expect(sessionReads.filter(r=>r.path==='/session-start').every(r=>!r.cookie)).toBe(true)
        expect(sessionReads.filter(r=>r.path==='/session-check').length).toBe(2)
        expect(sessionReads.filter(r=>r.path==='/session-check').every(r=>r.cookie===sessionCookie)).toBe(true)
        expect(()=>parsePlaywrightNativeResult({...stateful.payload,requireManagedDirectHttpsSessionPolicy:false})).toThrow()
        expect(parsePlaywrightNativeResult({...stateful.payload,requireManagedDirectHttpsSessionPolicy:undefined,expectedDirectHttpsSessionPolicy:'ephemeral-exact-origin-cookie-v1'}).cases.map(c=>c.status)).toEqual(['passed','passed'])
        expect(()=>parsePlaywrightNativeResult({...stateful.payload,requireManagedDirectHttpsSessionPolicy:undefined,expectedDirectHttpsSessionPolicy:null})).toThrow()
        const beforeSessionWrite=writes().length, beforeSessionGrant=permissions.length
        const sessionPost=await run('session-post',[write('session-post','/session-form')],{session:true,permission:true})
        expect(sessionPost.result.cases[0].status).toBe('passed')
        expect(sessionPost.evidence[0].policyReceipt).toMatchObject({
          scope:'https-direct-session-authorized-per-request-v1',directSessionAcceptedCookies:1,
          directSessionStrippedCookieResponses:1,directSessionRejectedCookies:0,permissionConsumes:1,directUpstreamMutationAttempts:1,
        })
        expect(writes().length).toBe(beforeSessionWrite+1)
        expect(writes().at(-1)?.cookie===sessionCookie).toBe(true)
        expect(permissions.length).toBe(beforeSessionGrant+1)
        const cookieProbeBeforeInvalid=requests.filter(r=>r.path==='/cookie-probe').length
        for(const kind of ['domain','path','secure','httponly','expires','duplicate']){
          const rejected=await run('session-invalid-'+kind,[read('session-invalid-'+kind,'/session-invalid-'+kind)],{session:true})
          expect(rejected.result.cases[0].status).toBe('error')
          expect(rejected.evidence[0].policyReceipt!.directSessionRejectedCookies).toBeGreaterThan(0)
        }
        expect(requests.filter(r=>r.path==='/cookie-probe').length).toBe(cookieProbeBeforeInvalid)
        for(const route of ['session-echo','session-echo-header','session-rotate']){
          const rejected=await run(route,[scenario(route,[open('/session-start'),assert('ok'),open('/'+route),assert('ok')])],{session:true})
          expect(rejected.result.cases[0].status).toBe('error')
          expect(rejected.evidence[0].policyReceipt!.deniedRequests).toBeGreaterThan(0)
        }
        await rm(cancelFile,{force:true})
        const beforeSessionCancel=lives.length
        const sessionCancel=await run('session-cancel',[scenario('session-cancel',[open('/session-start'),assert('ok'),open('/session-hold')])],{session:true,cancel:true})
        expect(sessionCancel.result.cases[0].status).toBe('error')
        expect(requests.filter(r=>r.path==='/session-hold').at(-1)?.cookie===sessionCookie).toBe(true)
        expect(lives.slice(beforeSessionCancel).map(e=>e.type)).toEqual(['launch','closed'])
        await rm(cancelFile,{force:true})
        const afterSession=await run('session-fresh',[read('session-fresh','/session-start')],{session:true})
        expect(afterSession.result.cases[0].status).toBe('passed')
        expect(requests.filter(r=>r.path==='/session-start').at(-1)?.cookie===undefined).toBe(true)
        expect(writes().every(w => w.grant === undefined)).toBe(true)
        expect(
          permissions.every(
            r => Object.keys(r).sort().join(',') === 'caseId,method,origin,path,requestId,stepId,token,version',
          ),
        ).toBe(true)
      } finally {
        await Promise.all([inner, outside, wrongName, rotated, broker, life].map(close))
        await rm(root, { recursive: true, force: true })
      }
    }, 300000)
  },
)
