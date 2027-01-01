import { createServer } from 'node:https'
import { createServer as createSocketServer } from 'node:net'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash, randomBytes, X509Certificate } from 'node:crypto'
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
  action: { id: operationId, version: '1', definitionHash: 'sha256:' + '1'.repeat(64) },
})
const open = (route: string) => step('open', 'browser.navigation.goto', { url: route })
const assertText = (text: string) => step('verify', 'browser.assertions.text', { target: '#result', text })
const click = step('click', 'browser.mouse.click', { target: '#send' })
const wait = (ms: number) => step('wait', 'browser.waits.timeout', { timeout: ms })
const makeCase = (caseId: string, steps: ReturnType<typeof step>[]) => ({
  caseId,
  scenarioRevisionId: 'rev-' + caseId,
  title: caseId,
  steps,
})
const cases = [
  makeCase('read', [
    open('/page?mode=read'),
    step('ready', 'browser.synchronization.wait.for.element.text', {
      elementName: '#result',
      expectedText: 'Both read',
    }),
  ]),
  makeCase('changed', [open('/page?mode=changed'), assertText('Original')]),
  makeCase('external', [open('/page?mode=external'), wait(500), assertText('Accepted')]),
  makeCase('redirect', [open('/redirect')]),
  makeCase('no-permission', [open('/page?mode=no-permission'), click, wait(300), assertText('Accepted')]),
  makeCase('allow', [open('/page?mode=allow'), click, wait(200), assertText('Accepted')]),
  makeCase('refuse', [open('/page?mode=refuse'), click, wait(200), assertText('Accepted')]),
  makeCase('cancel', [open('/page?mode=cancel'), click, wait(200), assertText('Accepted')]),
  makeCase('replay', [open('/page?mode=replay'), click, wait(500), assertText('Accepted')]),
  makeCase('write-redirect', [open('/page?mode=write-redirect'), click, wait(300), assertText('Accepted')]),
  makeCase('socket', [open('/page?mode=socket'), wait(400), assertText('Opened')]),
  makeCase('worker', [open('/page?mode=worker'), wait(1500), assertText('Mutation succeeded')]),
  makeCase('missing-trust', [open('/page?mode=changed'), assertText('Original')]),
  makeCase('mismatch', [open('/page?mode=changed'), assertText('Original')]),
  makeCase('rotated-trust', [open('/page?mode=changed'), assertText('Original')]),
  makeCase('untrusted', [open('/page?mode=changed'), assertText('Original')]),
]
const fixtureEnabled = process.env.APPRAISE_SE_OWNED_HTTPS_PROOF === '1'
async function trustHash(directory: string) {
  const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest()
  const ca = new X509Certificate(await readFile(path.join(directory, 'ca.pem')))
  const leaf = new X509Certificate(await readFile(path.join(directory, 'certificate.pem')))
  return (
    'sha256:' +
    digest(
      Buffer.concat([Buffer.from('appraise-native-https-trust-v1\n', 'utf8'), digest(ca.raw), digest(leaf.raw)]),
    ).toString('hex')
  )
}
async function serverOptions(directory: string) {
  return {
    cert: await readFile(path.join(directory, 'certificate.pem')),
    key: await readFile(path.join(directory, 'private-key.pem')),
  }
}
it.runIf(fixtureEnabled)(
  'qualifies native HTTPS on an explicit owned TLS relay and independent verified upstream; refuses untrusted, external, redirected, unapproved and replayed requests',
  async () => {
    if (process.platform !== 'linux' || !process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH)
      throw Error('Actual native Chrome and ChromeDriver required.')
    const trusted = process.env.APPRAISE_SE_OWNED_TLS_TEST_DIRECTORY!,
      untrusted = process.env.APPRAISE_SE_UNTRUSTED_TLS_TEST_DIRECTORY!,
      mismatch = process.env.APPRAISE_SE_MISMATCH_TLS_TEST_DIRECTORY!
    if (!trusted || !untrusted || !mismatch) throw Error('Isolated CA fixture directories required.')
    const root = await mkdtemp(path.join(tmpdir(), 'selenium-owned-https-'))
    const permissionSocket = path.join(root, 'permission.sock'),
      lifecycleSocket = path.join(root, 'life.sock'),
      cancelFile = path.join(root, 'cancel')
    const token = randomBytes(32).toString('hex')
    const hits: { method: string; url: string; body: string; reserved: boolean; tls: boolean }[] = []
    const requests: {
      caseId: string
      stepId: string
      origin: string
      method: string
      path: string
      requestId: string
      valid: boolean
    }[] = []
    const lifecycle: { type: string; id: string }[] = []
    let outsider = 0,
      successor = 0,
      wrongCertificateHits = 0,
      untrustedHits = 0,
      upgrades = 0
    const tlsOpts = await serverOptions(trusted)
    const listen = async (server: ReturnType<typeof createServer>) => {
      await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
      const address = server.address()
      if (!address || typeof address === 'string') throw Error('Missing owned fixture address.')
      return 'https://127.0.0.1:' + address.port
    }
    const outside = createServer(tlsOpts, (_req, res) => {
      outsider++
      res.end('outside')
    })
    const outsideOrigin = await listen(outside)
    const wrongCertificate = createServer(await serverOptions(mismatch), (_req, res) => {
      wrongCertificateHits++
      res.end('unexpected')
    })
    const wrongCertificateOrigin = await listen(wrongCertificate)
    const untrustedServer = createServer(await serverOptions(untrusted), (_req, res) => {
      untrustedHits++
      res.end('unexpected')
    })
    const untrustedOrigin = await listen(untrustedServer)
    const server = createServer(tlsOpts, async (req, res) => {
      const url = new URL(req.url ?? '/', 'https://localhost')
      const body: Buffer[] = []
      for await (const part of req) body.push(part)
      hits.push({
        method: req.method ?? '',
        url: req.url ?? '',
        body: Buffer.concat(body).toString(),
        reserved: Object.keys(req.headers).some(name => name.startsWith('x-appraise-native-permission-')),
        tls: !!('encrypted' in req.socket && req.socket.encrypted),
      })
      if (url.pathname === '/successor') {
        successor++
        res.end('forbidden')
        return
      }
      if (url.pathname === '/redirect') {
        res.writeHead(302, { Location: '/successor' }).end()
        return
      }
      if (url.pathname === '/get' || url.pathname === '/head') {
        res.end('owned')
        return
      }
      if (url.pathname === '/write') {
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
        'fetch("/write?mode=' + mode + '",{method:"POST",headers:{"Content-Type":"text/plain"},body:"owned bytes"})'
      const script =
        mode === 'read'
          ? 'Promise.all([fetch("/get"),fetch("/head",{method:"HEAD"})]).then(()=>result.textContent="Both read")'
          : mode === 'external'
            ? 'fetch(' + JSON.stringify(outsideOrigin + '/outside') + ').catch(()=>{})'
            : mode === 'socket'
              ? 'const socket=new WebSocket(location.origin.replace("https:","wss:")+"/socket");socket.onopen=()=>result.textContent="Opened"'
              : mode === 'worker'
                ? 'navigator.serviceWorker.register("/sw.js").catch(()=>{})'
                : mode === 'replay'
                  ? 'send.onclick=()=>' +
                    send +
                    '.then(r=>r.text()).then(t=>{result.textContent=t;return ' +
                    send +
                    '}).catch(()=>{})'
                  : 'send.onclick=()=>' + send + '.then(r=>r.text()).then(t=>result.textContent=t).catch(()=>{})'
      res.setHeader('Content-Type', 'text/html')
      res.end(
        '<!doctype html><h1 id="result">Changed</h1><button id="send">Send</button><script>' + script + '</script>',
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
          const req = JSON.parse(line)
          const valid =
            Object.keys(req).sort().join(',') === 'caseId,method,origin,path,requestId,stepId,token,version' &&
            req.token === token &&
            req.version === 1 &&
            req.origin === origin &&
            req.stepId === 'click' &&
            req.method === 'POST' &&
            req.path === '/write?mode=' + req.caseId
          requests.push({
            caseId: req.caseId,
            stepId: req.stepId,
            origin: req.origin,
            method: req.method,
            path: req.path,
            requestId: req.requestId,
            valid,
          })
          if (req.caseId === 'cancel') return
          socket.end(
            JSON.stringify({
              version: 1,
              requestId: req.requestId,
              answer: req.caseId === 'refuse' ? 'REFUSED' : 'ALLOWED',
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
          const message = JSON.parse(line)
          lifecycle.push(message)
          socket.end(JSON.stringify({ type: 'ack', id: message.id }) + '\n')
        }
      })
    })
    try {
      await Promise.all([
        new Promise<void>(r => broker.listen(permissionSocket, r)),
        new Promise<void>(r => life.listen(lifecycleSocket, r)),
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
      for (const file of artifact.files)
        expect(await readFile(path.join(managed, file.path))).toEqual(await readFile(path.join(exported, file.path)))
      const source = artifact.files.map(f => f.source).join('\n')
      expect(source.includes(trusted) || source.includes(untrusted) || source.includes(mismatch)).toBe(false)
      expect(source).not.toContain('-----BEGIN PRIVATE KEY-----')
      expect(source).not.toMatch(/acceptInsecureCerts|ignore-certificate-errors|rejectUnauthorized\s*:\s*false/)
      const run = async (
        id: string,
        options: {
          portable?: boolean
          permission?: boolean
          target?: string
          certDir?: string
          noTrust?: boolean
          expectedTrustHash?: string
          cancel?: boolean
        } = {},
      ) => {
        const file = 'tests/' + createHash('sha256').update(id).digest('hex') + '.test.cjs'
        const args = artifact.entrypoint.slice(1).filter(arg => !arg.startsWith('tests/') || arg === file)
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          APPRAISE_BASE_URL: options.target ?? origin,
          APPRAISE_ALLOW_CHANGES: 'true',
        }
        for (const name of Object.keys(env))
          if (name.startsWith('APPRAISE_NATIVE_') || name.startsWith('APPRAISE_SE_')) delete env[name]
        // Keep only explicit case supervision and permission configuration.
        if (!options.portable) {
          env.APPRAISE_NATIVE_POLICY = '1'
          if (!options.noTrust) {
            env.APPRAISE_NATIVE_HTTPS_POLICY = 'owned-loopback-ca-v1'
            env.APPRAISE_NATIVE_HTTPS_DIRECTORY = options.certDir ?? trusted
            env.APPRAISE_NATIVE_HTTPS_TRUST_HASH =
              options.expectedTrustHash ?? (await trustHash(options.certDir ?? trusted))
          }
          env.APPRAISE_NATIVE_LIFECYCLE_SOCKET = lifecycleSocket
          if (options.permission)
            Object.assign(env, {
              APPRAISE_NATIVE_PERMISSION_MODE: 'per-request-v1',
              APPRAISE_NATIVE_PERMISSION_SOCKET: permissionSocket,
              APPRAISE_NATIVE_PERMISSION_TOKEN: token,
              APPRAISE_NATIVE_PERMISSION_WAIT_MS: '3000',
            })
          if (options.cancel) env.APPRAISE_NATIVE_CANCEL_FILE = cancelFile
        }
        const before = hits.length,
          beforeRequests = requests.length,
          beforeLifecycle = lifecycle.length
        if (options.cancel) await rm(cancelFile, { force: true })
        const resultPromise = exec(process.execPath, args, {
          cwd: options.portable ? exported : managed,
          env,
          timeout: 60000,
          maxBuffer: 2 * 1024 * 1024,
        }).then(
          x => ({ code: 0, ...x }),
          x => ({ code: Number(x.code) || 1, stdout: String(x.stdout ?? ''), stderr: String(x.stderr ?? '') }),
        )
        if (options.cancel) {
          const deadline = Date.now() + 15000
          while (requests.length === beforeRequests && Date.now() < deadline) await new Promise(r => setTimeout(r, 40))
          expect(requests.length).toBe(beforeRequests + 1)
          await writeFile(cancelFile, 'cancel')
        }
        const result = await resultPromise
        const expectedCases = [{ caseId: id, stepIds: cases.find(c => c.caseId === id)!.steps.map(s => s.stepId) }]
        const input = {
          reportText: result.stdout,
          exitCode: result.code,
          expectedCases,
          ...(options.portable
            ? {}
            : { expectedHttpsTrustHash: env.APPRAISE_NATIVE_HTTPS_TRUST_HASH ?? (await trustHash(trusted)) }),
        }
        const projected = parseSeleniumNativeResult(input).cases[0]
        const policy = parseSeleniumNativePolicyEvidence(input)[0]?.policy
        const observed = hits.slice(before),
          grants = requests.slice(beforeRequests),
          events = lifecycle.slice(beforeLifecycle)
        return {
          projected,
          policy,
          observed,
          grants,
          events,
          code: result.code,
          raw: result.stdout,
          err: result.stderr,
          lifecycle: parseSeleniumBrowserLifecycle(input)[0]?.events,
        }
      }
      const read = await run('read')
      expect(read.projected.status, read.raw + '\n' + read.err).toBe('passed')
      expect(read.policy).toMatchObject({
        scope: 'https-loopback-get-head-v1',
        continuedReadRequests: expect.any(Number),
        proxiedReadAttempts: expect.any(Number),
      })
      expect(read.policy).toHaveProperty('tlsTrustHash', await trustHash(trusted))
      expect(read.policy!.continuedReadRequests).toBeGreaterThan(0)
      expect(read.observed).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ method: 'GET', url: '/get', tls: true }),
          expect.objectContaining({ method: 'HEAD', url: '/head', tls: true }),
        ]),
      )
      expect(read.events.map(x => x.type)).toEqual(['launch', 'closed'])
      const changed = await run('changed')
      expect(changed.projected.status, changed.raw + '\n' + changed.err).toBe('failed')
      expect(changed.policy?.scope).toBe('https-loopback-get-head-v1')
      const allowed = await run('allow', { permission: true })
      expect(allowed.projected.status, allowed.raw + '\n' + allowed.err).toBe('passed')
      expect(allowed.grants).toHaveLength(1)
      expect(allowed.grants[0].valid).toBe(true)
      expect(allowed.observed.filter(x => x.method === 'POST')).toEqual([
        { method: 'POST', url: '/write?mode=allow', body: 'owned bytes', reserved: false, tls: true },
      ])
      expect(allowed.policy).toHaveProperty('tlsTrustHash', await trustHash(trusted))
      expect(allowed.policy).toMatchObject({
        scope: 'https-loopback-per-request-v1',
        permissionMode: 'per-request-v1',
        permissionRequests: 1,
        permissionApprovals: 1,
        permissionConsumes: 1,
        permissionViolations: 0,
        permissionRequestIds: [allowed.grants[0].requestId],
        permissionConsumedIds: [allowed.grants[0].requestId],
      })
      for (const id of [
        'external',
        'redirect',
        'no-permission',
        'refuse',
        'cancel',
        'replay',
        'write-redirect',
        'socket',
        'worker',
      ]) {
        const result = await run(id, {
          permission: ['refuse', 'cancel', 'replay', 'write-redirect'].includes(id),
          cancel: id === 'cancel',
        })
        expect(result.projected.status, id + ' ' + result.raw + '\n' + result.err).toBe('error')
        expect(result.policy, id).toBeNull()
        expect(
          result.observed.filter(x => x.method === 'POST'),
          id,
        ).toHaveLength(['replay', 'write-redirect'].includes(id) ? 1 : 0)
        expect(
          result.grants.every(x => x.valid),
          id,
        ).toBe(true)
        expect(
          result.events.map(x => x.type),
          id,
        ).toEqual(['launch', 'closed'])
      }
      expect(outsider).toBe(0)
      expect(successor).toBe(0)
      expect(upgrades).toBe(0)
      expect(hits.some(x => x.url === '/sw.js')).toBe(true)
      const missing = await run('missing-trust', { noTrust: true })
      expect(missing.projected.status, missing.raw).toBe('error')
      expect(missing.observed).toHaveLength(0)
      expect(missing.events).toHaveLength(0)
      const wrong = await run('mismatch', { target: wrongCertificateOrigin })
      expect(wrong.projected.status, wrong.raw).toBe('error')
      expect(wrongCertificateHits).toBe(0)
      expect(wrong.policy).toBeNull()
      const rotated = await run('rotated-trust', {
        target: wrongCertificateOrigin,
        certDir: mismatch,
        expectedTrustHash: await trustHash(trusted),
      })
      expect(rotated.projected.status, rotated.raw).toBe('error')
      expect(rotated.events).toHaveLength(0)
      expect(wrongCertificateHits).toBe(0)
      const unseen = await run('untrusted', { target: untrustedOrigin, certDir: untrusted })
      expect(unseen.projected.status, unseen.raw).toBe('error')
      expect(untrustedHits).toBe(0)
      expect(unseen.policy).toBeNull()
      const portable = await run('read', { portable: true })
      expect(portable.projected.status, portable.raw + '\n' + portable.err).toBe('passed')
      expect(portable.policy).toBeNull()
      expect(portable.observed.some(x => x.url === '/get' && x.tls)).toBe(true)
      expect(hits.every(x => x.tls && !x.reserved)).toBe(true)
    } finally {
      for (const s of [server, outside, wrongCertificate, untrustedServer]) {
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

it.runIf(fixtureEnabled)(
  'independently enforces decrypted wire policy even without a native page request',
  async () => {
    const trusted = process.env.APPRAISE_SE_OWNED_TLS_TEST_DIRECTORY!
    const root = await mkdtemp(path.join(tmpdir(), 'selenium-owned-https-wire-'))
    const hits: string[] = []
    const server = createServer(await serverOptions(trusted), (req, res) => {
      hits.push(req.method ?? '')
      res.end('owned response')
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('No wire fixture address.')
    const origin = 'https://127.0.0.1:' + address.port
    const artifact = prepareSeleniumArtifact({ cases: [cases[0]], changesData: false })
    try {
      for (const filename of ['owned-https.cjs', 'managed-policy.cjs', 'mutation-activation.cjs', 'direct-https.cjs'])
        await writeFile(path.join(root, filename), artifact.files.find(f => f.path === filename)!.source)
      const script = `
const fs=require('node:fs'),net=require('node:net'),tls=require('node:tls'),path=require('node:path')
const {createManagedPolicy}=require('./managed-policy.cjs')
;(async()=>{
 const origin=new URL(process.env.APPRAISE_BASE_URL),ca=fs.readFileSync(path.join(process.env.APPRAISE_NATIVE_HTTPS_DIRECTORY,'ca.pem'))
 let port
 const policy=await createManagedPolicy(origin,{enableBidi(){},addArguments(...args){port=Number(new URL(args.find(a=>a.startsWith('--proxy-server=')).split('=')[1]).port)}})
 const request=method=>new Promise((resolve,reject)=>{
   const socket=net.connect(port,'127.0.0.1')
   socket.once('error',reject)
   socket.once('connect',()=>socket.write('CONNECT '+origin.host+' HTTP/1.1\\r\\nHost: '+origin.host+'\\r\\n\\r\\n'))
   socket.once('data',chunk=>{
     if(!chunk.toString().startsWith('HTTP/1.1 200'))return reject(Error('Owned CONNECT unavailable'))
     const secure=tls.connect({socket,ca,host:'127.0.0.1',rejectUnauthorized:true,checkServerIdentity:(_,peer)=>tls.checkServerIdentity('127.0.0.1',peer)},()=>secure.write(method+' / HTTP/1.1\\r\\nHost: '+origin.host+'\\r\\nConnection: close\\r\\nContent-Length: 0\\r\\n\\r\\n'))
     let response=''
     secure.on('error',reject);secure.on('data',part=>response+=part);secure.on('end',()=>resolve(response))
   })
 })
 try{
   const read=await request('GET'),write=await request('POST')
   console.log(JSON.stringify({read:read.split('\\r\\n')[0],readBody:read.includes('owned response'),write:write.split('\\r\\n')[0]}))
 }finally{await policy.close()}
})().catch(error=>{console.error(error);process.exitCode=1})
`
      await writeFile(path.join(root, 'wire.cjs'), script)
      const env = {
        ...process.env,
        APPRAISE_BASE_URL: origin,
        APPRAISE_NATIVE_POLICY: '1',
        APPRAISE_NATIVE_HTTPS_POLICY: 'owned-loopback-ca-v1',
        APPRAISE_NATIVE_HTTPS_DIRECTORY: trusted,
        APPRAISE_NATIVE_HTTPS_TRUST_HASH: await trustHash(trusted),
      }
      const { stdout } = await exec(process.execPath, ['wire.cjs'], { cwd: root, env, timeout: 30000 })
      expect(JSON.parse(stdout)).toEqual({ read: 'HTTP/1.1 200 OK', readBody: true, write: 'HTTP/1.1 403 Forbidden' })
      expect(hits).toEqual(['GET'])
    } finally {
      server.closeAllConnections()
      await new Promise<void>(r => server.close(() => r()))
      await rm(root, { recursive: true, force: true })
    }
  },
  60000,
)
