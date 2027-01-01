import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:https'
import { createServer as createSocketServer } from 'node:net'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, it, expect } from 'vitest'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { playwrightHttpsPolicyMarker, playwrightHttpsTrustHash } from './playwright-https-transport'
import {
  parsePlaywrightNativeCredentialEvidence,
  parsePlaywrightNativePolicyEvidence,
  parsePlaywrightNativeResult,
} from './playwright-result'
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
        cancel = path.join(root, 'cancel.signal')
      const requests: BrokerRequest[] = []
      const credentialToken = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '')
      const credentialPath = path.join(root, 'credential.sock')
      const password = 'synthetic-owned-https-' + randomUUID()
      const credentialRequests: Array<{
        version: number
        token: string
        requestId: string
        caseId: string
        environmentId: string
        origin: string
      }> = []
      let credentialMode: 'correct' | 'wrong' | 'redirect' = 'correct',
        leakHits = 0
      const lifecycle: Array<{ type: string; id: string }> = []
      const writes: Array<{ method: string; path: string; body: string; grant?: unknown }> = []
      let outsideHits = 0,
        outsideConnections = 0,
        redirectSuccessors = 0,
        rogueHits = 0,
        wrongNameHits = 0,
        rotatedHits = 0,
        readHits = 0
      const trusted = await makeCa(root, 'trusted-ca'),
        rogue = await makeCa(root, 'rogue-ca')
      const trustedLeaf = await makeLeaf(root, 'trusted-leaf', trusted)
      const rogueLeaf = await makeLeaf(root, 'rogue-leaf', rogue)
      const wrongNameLeaf = await makeLeaf(root, 'wrong-name-leaf', trusted, '127.0.0.2')
      const rotatedLeaf = await makeLeaf(root, 'rotated-leaf', trusted)
      const trustHash = playwrightHttpsTrustHash(await readFile(path.join(trustedLeaf.dir, 'ca.pem')), trustedLeaf.cert)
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
      const rotatedServer = createServer(rotatedLeaf, (_req, res) => {
        rotatedHits++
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
            if (req.url === '/login') {
              const matches =
                new URLSearchParams(body).get('password') ===
                (credentialMode === 'wrong' ? password + '-rotated' : password)
              if (credentialMode === 'redirect') {
                res.writeHead(307, { location: '/after' }).end()
                return
              }
              res
                .writeHead(200, { 'Content-Type': 'text/html' })
                .end('<p id="status">' + (matches ? 'signed in' : 'invalid') + '</p>')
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
                  (req.url === '/write-second'
                    ? '<form method=POST action=/write-second><button id=submit>Submit again</button></form>'
                    : '') +
                  (req.url === '/write-repeat'
                    ? '<script>fetch("/write-repeat",{method:"POST",body:"second"}).catch(()=>{})</script>'
                    : ''),
              )
          })
          return
        }
        readHits++
        if (req.url?.startsWith('/leak-probe')) {
          leakHits++
          res.end('must not arrive')
          return
        }
        if (req.url === '/credential-dom' || req.url === '/auth-form' || req.url === '/credential-leak') {
          const script =
            req.url === '/credential-leak'
              ? '<script>document.querySelector("#credential").addEventListener("input",e=>{fetch("/leak-probe?value="+encodeURIComponent(e.target.value)).catch(()=>{});fetch("/leak-probe",{headers:{"x-probe":e.target.value}}).catch(()=>{})})</script>'
              : ''
          res
            .writeHead(200, { 'Content-Type': 'text/html' })
            .end(
              '<form method="POST" action="/login"><input type="password" name="password" id="credential"><button id="submit">Sign in</button></form><p id="status">ok</p>' +
                script,
            )
          return
        }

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
          req.url === '/form-repeat'
            ? '/write-repeat'
            : req.url === '/form-redirect'
              ? '/write-redirect'
              : req.url === '/form-second'
                ? '/write-second'
                : '/write'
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
          const expectedPath = (
            {
              approved: '/write',
              'failed-post': '/write',
              refused: '/write',
              timeout: '/write',
              cancel: '/write',
              repeat: '/write-repeat',
              'redirect-post': '/write-redirect',
              'second-action': '/write-second',
              'credential-correct': '/login',
              'credential-wrong': '/login',
              'credential-refused': '/login',
              'credential-redirect': '/login',
              'credential-cancel': '/login',
            } as Record<string, string>
          )[request.caseId]
          const exact =
            expectedPath &&
            request.version === 1 &&
            request.token === token &&
            request.origin === address(inner) &&
            request.method === 'POST' &&
            request.path === expectedPath &&
            request.stepId === (request.caseId.startsWith('credential-') ? 'step-2' : 'step-1')
          if (!exact) {
            socket.end(JSON.stringify({ version: 1, requestId: request.requestId, answer: 'REFUSED' }) + '\n')
            return
          }

          if (request.caseId === 'cancel' || request.caseId === 'credential-cancel') {
            void writeFile(cancel, 'cancel')
            return
          }
          if (request.caseId === 'timeout') return
          socket.end(
            JSON.stringify({
              version: 1,
              requestId: request.requestId,
              answer:
                request.caseId === 'refused' ||
                request.caseId === 'credential-refused' ||
                request.caseId === 'credential-dom' ||
                request.caseId === 'credential-leak'
                  ? 'REFUSED'
                  : 'ALLOWED',
            }) + '\n',
          )
        })
      })
      const credentialBroker = createSocketServer(socket => {
        let body = ''
        socket.setEncoding('utf8')
        socket.on('error', () => {})
        socket.on('data', chunk => {
          body += chunk
          if (!body.endsWith('\n')) return
          const request = JSON.parse(body)
          credentialRequests.push(request)
          if (
            request.version !== 1 ||
            request.token !== credentialToken ||
            request.origin !== address(inner) ||
            request.environmentId !== 'https-synthetic-env' ||
            ![
              'credential-dom',
              'credential-correct',
              'credential-wrong',
              'credential-refused',
              'credential-cancel',
              'credential-redirect',
              'credential-leak',
            ].includes(request.caseId)
          ) {
            socket.destroy()
            return
          }
          socket.end(JSON.stringify({ version: 1, requestId: request.requestId, password }) + '\n')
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
          [inner, outside, rogueServer, wrongNameServer, rotatedServer].map(
            server => new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)),
          ),
        )
        await new Promise<void>(resolve => broker.listen(brokerPath, resolve))
        await new Promise<void>(resolve => life.listen(lifecyclePath, resolve))
        await new Promise<void>(resolve => credentialBroker.listen(credentialPath, resolve))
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
            credential?: boolean
            expectedTrustHash?: string | null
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
                  ...(opts.expectedTrustHash === null
                    ? {}
                    : { APPRAISE_NATIVE_HTTPS_TRUST_HASH: opts.expectedTrustHash ?? trustHash }),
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
            ...(opts.credential
              ? {
                  APPRAISE_NATIVE_CREDENTIAL_MODE: 'brokered-https-loopback-v1',
                  APPRAISE_NATIVE_CREDENTIAL_SOCKET: credentialPath,
                  APPRAISE_NATIVE_CREDENTIAL_TOKEN: credentialToken,
                  APPRAISE_NATIVE_CREDENTIAL_ENVIRONMENT_ID: 'https-synthetic-env',
                }
              : {}),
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
          const keyText = trustedLeaf.key.toString()
          expect(
            reportText.includes(keyText) || execution.stdout.includes(keyText) || execution.stderr.includes(keyText),
          ).toBe(false)
          expect(artifact.files.some(file => file.source.includes(keyText))).toBe(false)

          const payload = {
            reportText,
            exitCode: execution.exitCode,
            expectedCases: cases.map(c => ({ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) })),
            requireManagedPolicy: managed,
            requireManagedPermission: Boolean(opts.permission && managed),
            requireManagedHttpsPolicy: managed,
            expectedHttpsTrustHash: managed ? trustHash : undefined,
            requireManagedCredentials: Boolean(opts.credential),
            ...(opts.credential
              ? {
                  expectedCredentialEnvironmentId: 'https-synthetic-env',
                  expectedCredentialSteps: cases.flatMap(c =>
                    c.steps
                      .filter(s => s.operationId === 'browser.forms.fill.configured.credential')
                      .map(s => ({ caseId: c.caseId, stepId: s.stepId })),
                  ),
                }
              : {}),
          }
          const result = parsePlaywrightNativeResult(payload)
          const evidence = parsePlaywrightNativePolicyEvidence(payload).cases
          for (const file of artifact.files)
            expect((await readFile(path.join(cwd, file.path), 'utf8')) === file.source).toBe(true)
          if (opts.credential) {
            for (const value of [password, credentialToken, token]) {
              expect(
                reportText.includes(value) || execution.stdout.includes(value) || execution.stderr.includes(value),
              ).toBe(false)
              const scan = async (directory: string) => {
                for (const item of await readdir(directory, { withFileTypes: true })) {
                  const filePath = path.join(directory, item.name)
                  if (item.isDirectory()) await scan(filePath)
                  else if (item.isFile()) expect((await readFile(filePath)).includes(Buffer.from(value))).toBe(false)
                }
              }
              await scan(cwd)
            }
          }
          return {
            result,
            evidence,
            artifact,
            payload,
            credentialEvidence: opts.credential ? parsePlaywrightNativeCredentialEvidence(payload).cases : [],
          }
        }
        const same = read('portable-equivalent')
        const prepared = preparePlaywrightArtifact({ cases: [same] })
        const managed = await run('managed-read', [same], { artifact: prepared })
        expect(managed.result.cases[0].status).toBe('passed')
        expect(() =>
          parsePlaywrightNativeResult({ ...managed.payload, expectedHttpsTrustHash: 'sha256:' + '0'.repeat(64) }),
        ).toThrow()
        expect(() => parsePlaywrightNativeResult({ ...managed.payload, expectedHttpsTrustHash: undefined })).toThrow()

        expect(managed.evidence[0].policyReceipt).toMatchObject({
          scope: 'https-loopback-origin-method-v1',
          mutationAllowed: false,
          deniedRequests: 0,
          tlsRejectedRequests: 0,
          tlsTrustHash: trustHash,
        })
        expect(managed.evidence[0].policyReceipt!.tlsVerifiedRequests).toBeGreaterThanOrEqual(3)
        const portable = await run('portable-read', [same], { artifact: prepared, managed: false })
        expect(portable.result.cases[0].status).toBe('passed')
        expect(portable.evidence[0].policyReceipt).toBeNull()
        expect(portable.artifact.files).toEqual(managed.artifact.files)
        const failed = await run('wrong-read', [read('wrong-read', '/read', 'wrong')])
        expect(failed.result.cases[0].status).toBe('failed')
        expect(failed.evidence[0].policyReceipt!.tlsVerifiedRequests).toBeGreaterThan(0)
        const beforeBadTrust = readHits,
          beforeBadTrustLife = lifecycle.length
        for (const [name, expectedTrustHash] of [
          ['wrong-trust', 'sha256:' + '0'.repeat(64)],
          ['missing-trust', null],
        ] as const) {
          const mismatch = await run(name, [read(name)], { expectedTrustHash })
          expect(mismatch.result.cases[0].status).toBe('error')
          expect(mismatch.evidence[0].policyReceipt).toBeNull()
        }
        expect(readHits).toBe(beforeBadTrust)
        expect(lifecycle.length).toBe(beforeBadTrustLife)
        const beforeUntrusted = readHits
        const untrusted = await run('untrusted', [read('untrusted')], { home: untrustedHome })
        expect(untrusted.result.cases[0].status).toBe('error')
        expect(readHits).toBe(beforeUntrusted)
        expect(untrusted.evidence[0].policyReceipt!.tlsVerifiedRequests).toBe(0)
        for (const [id, site] of [
          ['rogue', rogueServer],
          ['wrong-name', wrongNameServer],
          ['rotated-leaf', rotatedServer],
        ] as const) {
          const bad = await run(id, [read(id, '/')], { origin: address(site) })
          expect(bad.result.cases[0].status).toBe('error')
          expect(bad.evidence[0].policyReceipt!.tlsVerifiedRequests).toBe(0)
          expect(bad.evidence[0].policyReceipt!.tlsRejectedRequests).toBeGreaterThan(0)
        }
        expect(rogueHits).toBe(0)
        expect(wrongNameHits).toBe(0)
        expect(rotatedHits).toBe(0)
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
        const { token: approvedToken, ...approvedRequest } = requests[0]
        expect(approvedToken).toBeTruthy()
        expect(approvedToken === token).toBe(true)
        expect(approvedRequest).toMatchObject({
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
        expect(writes).toHaveLength(3)
        for (const mode of ['refused', 'timeout', 'cancel'] as const) {
          const beforeRequests = requests.length
          const before = writes.length,
            eventsBefore = lifecycle.length
          const rejected = await run(mode, [write(mode)], { permission: true, cancel: mode === 'cancel' })
          expect(rejected.result.cases[0].status).toBe('error')
          expect(writes).toHaveLength(before)
          expect(requests.length - beforeRequests, mode).toBe(1)
          expect(requests.at(-1)?.caseId).toBe(mode)
          expect(requests.at(-1)?.stepId).toBe('step-1')
          const receipt = rejected.evidence[0].policyReceipt
          if (mode === 'cancel') {
            if (receipt) expect(receipt.permissionConsumes).toBe(0)
            const events = lifecycle.slice(eventsBefore)
            expect(events.map(e => e.type)).toEqual(['launch', 'closed'])
            expect(events[0].id).toBe(events[1].id)
          } else expect(receipt?.permissionConsumes, mode).toBe(0)
        }
        for (const [id, route] of [
          ['repeat', '/form-repeat'],
          ['redirect-post', '/form-redirect'],
        ] as const) {
          const before = writes.length,
            beforeRequests = requests.length
          const bad = await run(id, [write(id, route)], { permission: true })
          expect(bad.result.cases[0].status).toBe('error')
          expect(writes.length - before).toBe(1)
          expect(requests.length - beforeRequests).toBe(1)
        }
        const beforeSecondAction = writes.length,
          beforeSecondBroker = requests.length
        const secondAction = await run(
          'second-action',
          [scenario('second-action', [open('/form-second'), click, click, assert('ok')])],
          { permission: true },
        )
        expect(secondAction.result.cases[0].status).toBe('error')
        expect(writes.length - beforeSecondAction).toBe(1)
        expect(requests.length - beforeSecondBroker).toBe(1)
        await rm(cancel, { force: true })
        const fill: Action = ['browser.forms.fill.configured.credential', { target: '#credential' }]
        const beforeDomPermission = requests.length
        const dom = await run(
          'credential-dom',
          [scenario('credential-dom', [open('/credential-dom'), fill, assert('ok')])],
          { permission: true, credential: true },
        )
        expect(dom.result.cases[0].status).toBe('passed')
        expect(dom.credentialEvidence[0].credentialReceipt).toMatchObject({
          scope: 'https-loopback-credential-broker-v1',
          environmentId: 'https-synthetic-env',
          caseId: 'credential-dom',
        })
        expect(dom.credentialEvidence[0].fills.map(f => f.field)).toEqual(['password'])
        expect(dom.evidence[0].policyReceipt!.permissionConsumes).toBe(0)
        expect(requests.length).toBe(beforeDomPermission)
        const auth = (id: string) => scenario(id, [open('/auth-form'), fill, click, assert('signed in')])
        for (const mode of ['correct', 'wrong', 'refused', 'redirect', 'cancel'] as const) {
          credentialMode = mode === 'wrong' ? 'wrong' : mode === 'redirect' ? 'redirect' : 'correct'
          const before = writes.length,
            beforeRequests = requests.length,
            id = 'credential-' + mode,
            eventsBefore = lifecycle.length
          const actual = await run(id, [auth(id)], { permission: true, credential: true, cancel: mode === 'cancel' })
          expect(actual.result.cases[0].status).toBe(
            mode === 'correct' ? 'passed' : mode === 'wrong' ? 'failed' : 'error',
          )
          const sent = mode !== 'refused' && mode !== 'cancel'
          expect(writes.length - before).toBe(sent ? 1 : 0)
          expect(requests.length - beforeRequests, mode).toBe(1)
          expect(requests.at(-1)?.caseId).toBe(id)
          expect(requests.at(-1)?.stepId).toBe('step-2')
          expect(requests.at(-1)?.path).toBe('/login')
          if (sent) expect(new URLSearchParams(writes.at(-1)!.body).get('password') === password).toBe(true)
          if (mode === 'correct' || mode === 'wrong') {
            expect(actual.credentialEvidence[0].credentialReceipt!.scope).toBe('https-loopback-credential-broker-v1')
            expect(actual.evidence[0].policyReceipt!.permissionConsumes).toBe(1)
          }
          if (mode === 'cancel') {
            const events = lifecycle.slice(eventsBefore)
            expect(events.map(e => e.type)).toEqual(['launch', 'closed'])
            expect(events[0].id).toBe(events[1].id)
          }
        }
        await rm(cancel, { force: true })
        const beforeLeakPermissions = requests.length
        const leakage = await run(
          'credential-leak',
          [scenario('credential-leak', [open('/credential-leak'), fill, assert('ok')])],
          { permission: true, credential: true },
        )
        expect(leakage.result.cases[0].status).toBe('error')
        expect(leakHits).toBe(0)
        expect(requests.length).toBe(beforeLeakPermissions)
        expect(credentialRequests.length).toBe(7)
        expect(new Set(credentialRequests.map(r => r.requestId)).size).toBe(7)
        expect(
          credentialRequests.every(
            r =>
              r.origin === target &&
              r.environmentId === 'https-synthetic-env' &&
              Object.keys(r).sort().join(',') === 'caseId,environmentId,origin,requestId,token,version',
          ),
        ).toBe(true)
        expect(redirectSuccessors).toBe(0)
        expect(
          requests.every(
            r => Object.keys(r).sort().join(',') === 'caseId,method,origin,path,requestId,stepId,token,version',
          ),
        ).toBe(true)
        expect(writes.every(w => w.grant === undefined)).toBe(true)
      } finally {
        await Promise.all(
          [inner, outside, rogueServer, wrongNameServer, rotatedServer, broker, life, credentialBroker].map(close),
        )
        await rm(root, { recursive: true, force: true })
      }
    }, 300000)
  },
)
