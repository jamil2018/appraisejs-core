import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:https'
import { createServer as createSocketServer } from 'node:net'
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, it, expect } from 'vitest'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { playwrightHttpsPolicyMarker } from './playwright-https-transport'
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
    scenarioRevisionId: 'rev-1',
    title: 'Owned HTTPS fixture',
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
const address = (server: { address: () => { port: number } | string | null }) => {
  const result = server.address()
  if (!result || typeof result === 'string') throw Error('Missing owned fixture address.')
  return 'https://127.0.0.1:' + result.port
}
const close = async (server: { closeAllConnections?: () => void; close: (fn: () => void) => void }) => {
  server.closeAllConnections?.()
  await new Promise<void>(resolve => server.close(resolve))
}
async function makeCa(root: string, name: string) {
  const dir = path.join(root, name)
  await mkdir(dir, { mode: 0o700 })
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
      '/CN=Appraise owned synthetic CA ' + name,
      '-addext',
      'basicConstraints=critical,CA:TRUE',
      '-addext',
      'keyUsage=critical,keyCertSign,cRLSign',
      '-keyout',
      'ca-key.pem',
      '-out',
      'ca.pem',
    ],
    { cwd: dir },
  )
  return dir
}
async function makeLeaf(root: string, name: string, ca: string, ip = '127.0.0.1') {
  const dir = path.join(root, name)
  await mkdir(dir, { mode: 0o700 })
  const ext = path.join(dir, 'leaf.ext')
  await writeFile(
    ext,
    'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:' +
      ip +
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
      '/CN=' + ip,
      '-keyout',
      'private-key.pem',
      '-out',
      'leaf.csr',
    ],
    { cwd: dir },
  )
  await exec(
    'openssl',
    [
      'x509',
      '-req',
      '-in',
      'leaf.csr',
      '-CA',
      path.join(ca, 'ca.pem'),
      '-CAkey',
      path.join(ca, 'ca-key.pem'),
      '-CAcreateserial',
      '-days',
      '1',
      '-sha256',
      '-extfile',
      ext,
      '-out',
      'certificate.pem',
    ],
    { cwd: dir },
  )
  await writeFile(path.join(dir, 'ca.pem'), await readFile(path.join(ca, 'ca.pem')), { mode: 0o600 })
  await Promise.all(['ca.pem', 'certificate.pem', 'private-key.pem'].map(name => chmod(path.join(dir, name), 0o600)))
  return {
    dir,
    key: await readFile(path.join(dir, 'private-key.pem')),
    cert: await readFile(path.join(dir, 'certificate.pem')),
  }
}
async function browserHome(root: string, name: string, ca?: string) {
  const home = path.join(root, name),
    nss = path.join(home, '.pki', 'nssdb')
  await mkdir(nss, { recursive: true, mode: 0o700 })
  await chmod(home, 0o700)
  await mkdir(path.join(home, '.cache'), { mode: 0o700 })
  // Use the pinned Playwright installation via its normal default cache location.
  // Only the browser profile/trust database lives in this disposable HOME.
  await symlink(path.join(homedir(), '.cache', 'ms-playwright'), path.join(home, '.cache', 'ms-playwright'))
  await exec('certutil', ['-N', '--empty-password', '-d', 'sql:' + nss])
  if (ca)
    await exec('certutil', ['-A', '-d', 'sql:' + nss, '-n', 'Appraise owned fixture trust only', '-t', 'C,,', '-i', ca])
  return home
}
it('seals an explicit HTTPS capability without private key material or a raw CONNECT tunnel', () => {
  const artifact = preparePlaywrightArtifact({ cases: [scenario('https', [open('/'), assert('ok')])] })
  const policy = artifact.files.find(f => f.path === 'managed-policy.cjs')!.source
  expect(policy).toContain(playwrightHttpsPolicyMarker)
  expect(policy).toContain('rejectUnauthorized:true')
  expect(policy).toContain('checkServerIdentity')
  expect(policy).toContain("secureServer.emit('connection',socket)")
  expect(policy).not.toContain('net.connect')
  expect(policy).not.toContain('ignore-certificate-errors')
  expect(policy).not.toContain('BEGIN PRIVATE KEY')
  expect(() => new Function(policy)).not.toThrow()
})

describe.skipIf(process.platform !== 'linux' || process.env.APPRAISE_NATIVE_PLAYWRIGHT_HTTPS_PROOF !== '1')(
  'physical trusted owned HTTPS native qualification',
  () => {
    it('verifies TLS at Chromium and upstream, exact read and one POST with refusal/cancel, no redirect/replay/other-origin successor', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'pw-owned-https-'))
      const token = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '')
      const brokerPath = path.join(root, 'permit.sock'),
        lifecyclePath = path.join(root, 'lifecycle.sock'),
        cancel = path.join(root, 'cancel')
      const requests: BrokerRequest[] = []
      const lifecycle: Array<{ type: string; id: string }> = []
      const writes: Array<{ method: string; path: string; body: string; grant?: unknown }> = []
      let outsideHits = 0,
        outsideConnections = 0,
        redirectSuccessors = 0,
        rogueHits = 0,
        wrongNameHits = 0,
        readHits = 0
      const trusted = await makeCa(root, 'trusted-ca'),
        rogue = await makeCa(root, 'rogue-ca')
      const trustedLeaf = await makeLeaf(root, 'trusted-leaf', trusted)
      const rogueLeaf = await makeLeaf(root, 'rogue-leaf', rogue)
      const wrongNameLeaf = await makeLeaf(root, 'wrong-name-leaf', trusted, '127.0.0.2')
      const trustedHome = await browserHome(root, 'trusted-home', path.join(trusted, 'ca.pem'))
      const untrustedHome = await browserHome(root, 'untrusted-home')
      const outside = createServer(trustedLeaf, (_req, res) => {
        outsideHits++
        res.end('outside')
      })
      outside.on('connection', () => outsideConnections++)
      const rogueServer = createServer(rogueLeaf, (_req, res) => {
        rogueHits++
        res.end('<p id="status">ok</p>')
      })
      const wrongNameServer = createServer(wrongNameLeaf, (_req, res) => {
        wrongNameHits++
        res.end('<p id="status">ok</p>')
      })
      const inner = createServer(trustedLeaf, (req, res) => {
        if (req.url === '/after') {
          redirectSuccessors++
          res.end('<p id="status">ok</p>')
          return
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          let body = ''
          req.on('data', chunk => (body += String(chunk)))
          req.on('end', () => {
            writes.push({
              method: req.method || '',
              path: req.url || '',
              body,
              grant: req.headers['x-appraise-native-permission-grant'],
            })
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
                    : ''),
              )
          })
          return
        }
        readHits++
        if (req.url === '/redirect-read') {
          res.writeHead(302, { location: '/after' }).end()
          return
        }
        if (req.url === '/redirect-external') {
          res.writeHead(302, { location: address(outside) + '/out' }).end()
          return
        }
        if (req.url === '/resource' || req.url === '/favicon.ico') {
          res.writeHead(200).end('ok')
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
        }
        const endpoint =
          req.url === '/form-repeat' ? '/write-repeat' : req.url === '/form-redirect' ? '/write-redirect' : '/write'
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
      const broker = createSocketServer(socket => {
        let body = ''
        socket.setEncoding('utf8')
        socket.on('error', () => {})
        socket.on('data', chunk => {
          body += chunk
          if (!body.endsWith('\n')) return
          const request = JSON.parse(body) as BrokerRequest
          requests.push(request)
          if (request.caseId === 'cancel') {
            void writeFile(cancel, 'cancel')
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
        let body = ''
        socket.setEncoding('utf8')
        socket.on('error', () => {})
        socket.on('data', chunk => {
          body += chunk
          if (!body.endsWith('\n')) return
          const event = JSON.parse(body)
          lifecycle.push(event)
          socket.end(JSON.stringify({ type: 'ack', id: event.id }) + '\n')
        })
      })
      try {
        await Promise.all(
          [inner, outside, rogueServer, wrongNameServer].map(
            server => new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)),
          ),
        )
        await new Promise<void>(resolve => broker.listen(brokerPath, resolve))
        await new Promise<void>(resolve => life.listen(lifecyclePath, resolve))
        const target = address(inner)
        const cli = path.resolve('node_modules/@playwright/test/cli.js'),
          nodePath = path.resolve('node_modules')
        type NativeCase = ReturnType<typeof scenario>
        const write = (id: string, url = '/form', expected = 'ok') => scenario(id, [open(url), click, assert(expected)])
        const read = (id: string, url = '/read', expected = 'ok') => scenario(id, [open(url), assert(expected)])
        async function run(
          name: string,
          cases: NativeCase[],
          opts: {
            permission?: boolean
            managed?: boolean
            home?: string
            origin?: string
            artifact?: ReturnType<typeof preparePlaywrightArtifact>
            cancel?: boolean
          } = {},
        ) {
          const artifact = opts.artifact ?? preparePlaywrightArtifact({ cases, changesData: false })
          const cwd = path.join(root, name)
          for (const file of artifact.files) {
            const filePath = path.join(cwd, file.path)
            await mkdir(path.dirname(filePath), { recursive: true })
            await writeFile(filePath, file.source)
          }
          const managed = opts.managed !== false
          const env: NodeJS.ProcessEnv = {
            PATH: process.env.PATH,
            HOME: opts.home ?? trustedHome,
            NODE_PATH: nodePath,
            APPRAISE_BASE_URL: opts.origin ?? target,
            APPRAISE_ALLOW_CHANGES: opts.permission ? 'true' : 'false',
            ...(managed
              ? {
                  APPRAISE_NATIVE_POLICY: '1',
                  APPRAISE_NATIVE_HTTPS_POLICY: 'owned-loopback-ca-v1',
                  APPRAISE_NATIVE_HTTPS_DIRECTORY: trustedLeaf.dir,
                }
              : {}),
            ...(opts.permission && managed
              ? {
                  APPRAISE_NATIVE_PERMISSION_MODE: 'per-request-v1',
                  APPRAISE_NATIVE_PERMISSION_SOCKET: brokerPath,
                  APPRAISE_NATIVE_PERMISSION_TOKEN: token,
                  APPRAISE_NATIVE_PERMISSION_WAIT_MS: '800',
                }
              : {}),
            ...(managed ? { APPRAISE_NATIVE_LIFECYCLE_SOCKET: lifecyclePath } : {}),
            ...(opts.cancel ? { APPRAISE_NATIVE_CANCEL_FILE: cancel } : {}),
          }
          const exitCode = await exec(process.execPath, [cli, 'test'], {
            cwd,
            env,
            timeout: 90000,
            maxBuffer: 4 * 1024 * 1024,
          }).then(
            () => 0,
            e => Number(e.code),
          )
          const reportText = await readFile(path.join(cwd, 'test-results/report.json'), 'utf8')
          const payload = {
            reportText,
            exitCode,
            expectedCases: cases.map(c => ({ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) })),
            requireManagedPolicy: managed,
            requireManagedPermission: Boolean(opts.permission && managed),
            requireManagedHttpsPolicy: managed,
          }
          const result = parsePlaywrightNativeResult(payload)
          const evidence = parsePlaywrightNativePolicyEvidence(payload).cases
          for (const file of artifact.files)
            expect((await readFile(path.join(cwd, file.path), 'utf8')) === file.source).toBe(true)
          return { result, evidence, artifact }
        }
        const same = read('portable-equivalent')
        const prepared = preparePlaywrightArtifact({ cases: [same] })
        const managed = await run('managed-read', [same], { artifact: prepared })
        expect(managed.result.cases[0].status).toBe('passed')
        expect(managed.evidence[0].policyReceipt).toMatchObject({
          scope: 'https-loopback-origin-method-v1',
          mutationAllowed: false,
          deniedRequests: 0,
          tlsRejectedRequests: 0,
        })
        expect(managed.evidence[0].policyReceipt!.tlsVerifiedRequests).toBeGreaterThanOrEqual(3)
        const portable = await run('portable-read', [same], { artifact: prepared, managed: false })
        expect(portable.result.cases[0].status).toBe('passed')
        expect(portable.evidence[0].policyReceipt).toBeNull()
        expect(portable.artifact.files).toEqual(managed.artifact.files)
        const failed = await run('wrong-read', [read('wrong-read', '/read', 'wrong')])
        expect(failed.result.cases[0].status).toBe('failed')
        expect(failed.evidence[0].policyReceipt!.tlsVerifiedRequests).toBeGreaterThan(0)
        const beforeUntrusted = readHits
        const untrusted = await run('untrusted', [read('untrusted')], { home: untrustedHome })
        expect(untrusted.result.cases[0].status).toBe('error')
        expect(readHits).toBe(beforeUntrusted)
        expect(untrusted.evidence[0].policyReceipt!.tlsVerifiedRequests).toBe(0)
        for (const [id, site] of [
          ['rogue', rogueServer],
          ['wrong-name', wrongNameServer],
        ] as const) {
          const bad = await run(id, [read(id, '/')], { origin: address(site) })
          expect(bad.result.cases[0].status).toBe('error')
          expect(bad.evidence[0].policyReceipt!.tlsVerifiedRequests).toBe(0)
          expect(bad.evidence[0].policyReceipt!.tlsRejectedRequests).toBeGreaterThan(0)
        }
        expect(rogueHits).toBe(0)
        expect(wrongNameHits).toBe(0)
        const denied = await run('denied-reads', [
          read('denied-post', '/blocked-post'),
          read('denied-put', '/blocked-put'),
          read('denied-outside', '/outside'),
          read('denied-redirect', '/redirect-read'),
          read('denied-external-redirect', '/redirect-external'),
        ])
        expect(denied.result.cases.map(c => c.status)).toEqual(Array(5).fill('error'))
        expect(writes).toHaveLength(0)
        expect(outsideHits).toBe(0)
        expect(outsideConnections).toBe(0)
        expect(redirectSuccessors).toBe(0)
        const approved = await run('approved', [write('approved')], { permission: true })
        expect(approved.result.cases[0].status).toBe('passed')
        expect(approved.evidence[0].policyReceipt).toMatchObject({
          scope: 'https-loopback-per-request-v1',
          permissionRequests: 1,
          permissionApprovals: 1,
          permissionConsumes: 1,
          continuedMutationRequests: 1,
          proxiedMutationAttempts: 1,
          tlsRejectedRequests: 0,
        })
        expect(requests[0]).toMatchObject({
          origin: target,
          method: 'POST',
          path: '/write',
          caseId: 'approved',
          stepId: 'step-1',
        })
        expect(writes).toEqual([{ method: 'POST', path: '/write', body: 'synthetic=fixture', grant: undefined }])
        const beforePortableRequests = requests.length
        const portableWrite = await run('portable-approved', [write('approved')], {
          permission: true,
          managed: false,
          artifact: approved.artifact,
        })
        expect(portableWrite.result.cases[0].status).toBe('passed')
        expect(portableWrite.evidence[0].policyReceipt).toBeNull()
        expect(portableWrite.artifact.files).toEqual(approved.artifact.files)
        expect(requests.length).toBe(beforePortableRequests)
        expect(writes).toHaveLength(2)
        const forbiddenMethod = await run('permission-put', [read('permission-put', '/blocked-put')], {
          permission: true,
        })
        expect(forbiddenMethod.result.cases[0].status).toBe('error')
        expect(requests.length).toBe(beforePortableRequests)
        expect(writes).toHaveLength(2)
        const failedPost = await run('failed-post', [write('failed-post', '/form', 'wrong')], { permission: true })
        expect(failedPost.result.cases[0].status).toBe('failed')
        expect(writes).toHaveLength(2)
        for (const mode of ['refused', 'timeout', 'cancel'] as const) {
          const before = writes.length,
            eventsBefore = lifecycle.length
          const rejected = await run(mode, [write(mode)], { permission: true, cancel: mode === 'cancel' })
          expect(rejected.result.cases[0].status).toBe('error')
          expect(writes).toHaveLength(before)
          expect(rejected.evidence[0].policyReceipt!.permissionConsumes).toBe(0)
          if (mode === 'cancel') {
            const events = lifecycle.slice(eventsBefore)
            expect(events.map(e => e.type)).toEqual(['launch', 'closed'])
            expect(events[0].id).toBe(events[1].id)
          }
        }
        for (const [id, route] of [
          ['repeat', '/form-repeat'],
          ['redirect-post', '/form-redirect'],
        ] as const) {
          const before = writes.length
          const bad = await run(id, [write(id, route)], { permission: true })
          expect(bad.result.cases[0].status).toBe('error')
          expect(writes.length - before).toBe(1)
        }
        expect(redirectSuccessors).toBe(0)
        expect(
          requests.every(
            r => Object.keys(r).sort().join(',') === 'caseId,method,origin,path,requestId,stepId,token,version',
          ),
        ).toBe(true)
        expect(writes.every(w => w.grant === undefined)).toBe(true)
      } finally {
        await Promise.all([inner, outside, rogueServer, wrongNameServer, broker, life].map(close))
        await rm(root, { recursive: true, force: true })
      }
    }, 300000)
  },
)
