import { seleniumCredentialTestTransport } from './selenium-https-credential-test-fixture'
import { createServer as createSocketServer } from 'node:net'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { prepareSeleniumArtifact } from './selenium'
import { seleniumCredentialOperationId } from './selenium-credential'
import {
  parseSeleniumNativeResult,
  parseSeleniumNativePolicyEvidence,
  parseSeleniumBrowserLifecycle,
} from './selenium-result'
const exec = promisify(execFile)
const s = (stepId: string, operationId: string, inputs: Record<string, string | number | boolean>) => ({
  stepId,
  operationId,
  inputs,
  version: '1' as const,
  action: { id: operationId, version: '1', definitionHash: 'sha256:' + '1'.repeat(64) },
})
const caseFor = (id: string) => ({
  caseId: id,
  scenarioRevisionId: 'rev-' + id,
  title: id,
  steps: [
    s('open', 'browser.navigation.goto', { url: '/page?mode=' + id }),
    s('username', seleniumCredentialOperationId, { target: '#username' }),
    s('password', seleniumCredentialOperationId, { target: '#password' }),
    s('submit', 'browser.mouse.click', { target: '#submit' }),
    s('wait', 'browser.waits.timeout', { timeout: id.startsWith('late') ? 800 : 200 }),
    s('verify', 'browser.assertions.text', { target: '#status', text: 'accepted' }),
  ],
})
const planFor = (id: string) => ({
  cases: [caseFor(id)],
  changesData: true,
  permissionMode: 'per-request-v1' as const,
  credentialSubmissionPath: '/auth',
})
it('requires separate explicit credential auth path and exactly one reviewed activation after two fills', () => {
  const good = prepareSeleniumArtifact(planFor('case'))
  expect(good.files.find(f => f.path.startsWith('tests/'))?.source).toContain('credentialSubmissionPath:"/auth"')
  expect(() => prepareSeleniumArtifact({ ...planFor('case'), permissionMode: undefined })).toThrow()
  expect(() =>
    prepareSeleniumArtifact({ ...planFor('case'), credentialSubmissionPath: '/auth?token=forbidden' }),
  ).toThrow()
  expect(() => prepareSeleniumArtifact({ ...planFor('case'), credentialSubmissionPath: '/a/../auth' })).toThrow()
  const duplicate = caseFor('bad')
  duplicate.steps.splice(4, 0, s('another', 'browser.mouse.click', { target: '#submit' }))
  expect(() => prepareSeleniumArtifact({ ...planFor('bad'), cases: [duplicate] })).toThrow()
  const misplaced = caseFor('bad')
  const [fill] = misplaced.steps.splice(1, 1)
  misplaced.steps.splice(3, 0, fill)
  expect(() => prepareSeleniumArtifact({ ...planFor('bad'), cases: [misplaced] })).toThrow()
})
async function retainedFiles(dir: string): Promise<string[]> {
  const files: string[] = []
  for (const row of await readdir(dir, { withFileTypes: true })) {
    if (row.name === 'node_modules') continue
    const target = path.join(dir, row.name)
    if (row.isDirectory()) files.push(...(await retainedFiles(target)))
    else if (row.isFile()) files.push(target)
  }
  return files
}
const credentialTransports = [
  { ownedHttps: false, protocol: 'HTTP' },
  ...(process.env.APPRAISE_SE_OWNED_HTTPS_PROOF === '1' ? [{ ownedHttps: true, protocol: 'HTTPS' }] : []),
]
it
  .skipIf(
    process.env.APPRAISE_SE_OWNED_HTTPS_PROOF !== '1' &&
      (!process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH || process.platform === 'win32'),
  )
  .each(credentialTransports)(
  'allows only the exact reviewed $protocol credential auth POST once with both native brokers; rejects egress, replay, redirect and cancel',
  async ({ ownedHttps }) => {
    const transport = await seleniumCredentialTestTransport(ownedHttps)
    const root = await mkdtemp(path.join(tmpdir(), 'selenium-credential-auth-'))
    const username = 'fixture-user-' + randomBytes(6).toString('hex'),
      password = 'Fixture!' + randomBytes(10).toString('hex'),
      wrong = 'Wrong!' + randomBytes(10).toString('hex')
    const credentialToken = randomBytes(32).toString('hex'),
      permissionToken = randomBytes(32).toString('hex')
    const secrets = [username, password, wrong, credentialToken, permissionToken]
    if (ownedHttps) {
      const directory = transport.environment.APPRAISE_NATIVE_HTTPS_DIRECTORY
      secrets.push(directory, await readFile(path.join(directory, 'private-key.pem'), 'utf8'))
    }
    const noSecret = (value: string | Buffer, label: string) => {
      for (const secret of secrets) expect(Buffer.from(value).includes(Buffer.from(secret)), label).toBe(false)
    }
    const credentialSocket = path.join(root, 'cred.sock'),
      permissionSocket = path.join(root, 'perm.sock'),
      lifecycleSocket = path.join(root, 'life.sock'),
      cancelPath = path.join(root, 'cancel')
    let currentCase = 'allow',
      origin = '',
      credentialUsed = false,
      permissionUsed = false
    const credentials: Array<{ id: string; valid: boolean }> = []
    const permissions: Array<{ id: string; valid: boolean }> = []
    const authHits: Array<{ caseId: string; correct: boolean; exact: boolean; headersSafe: boolean; tls: boolean }> = []
    let externalHits = 0,
      nonAuthHits = 0,
      heldResponse = false
    const lifeEvents: Array<{ type: string; id: string }> = []
    const external = transport.createServer((_req, res) => {
      externalHits++
      res.end('outside')
    })
    await new Promise<void>(r => external.listen(0, '127.0.0.1', r))
    const addr = external.address()
    if (!addr || typeof addr === 'string') throw Error('Missing fixture')
    const outside = transport.protocol + '//127.0.0.1:' + addr.port
    const target = transport.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      if (url.pathname === '/auth' && req.method === 'POST') {
        const chunks: Buffer[] = []
        for await (const piece of req) chunks.push(piece)
        const body = Buffer.concat(chunks)
        const correct = body.equals(Buffer.from(JSON.stringify({ username, password })))
        const exact = correct || body.equals(Buffer.from(JSON.stringify({ username, password: wrong })))
        const allowedHeaders = new Set(['host', 'content-type', 'content-length', 'accept', 'origin', 'connection'])
        const headersSafe =
          Object.keys(req.headers).every(key => allowedHeaders.has(key)) &&
          req.headers.origin === origin &&
          req.headers['content-type'] === 'application/json' &&
          req.headers.accept === 'application/json' &&
          !Object.values(req.headers).some(value => secrets.some(secret => String(value).includes(secret)))
        authHits.push({
          caseId: currentCase,
          correct,
          exact,
          headersSafe,
          tls: 'encrypted' in req.socket && req.socket.encrypted === true,
        })
        if (currentCase === 'redirect') {
          res.writeHead(307, { Location: outside + '/leak' }).end()
          return
        }
        if (currentCase === 'held-cancel') {
          heldResponse = true
          res.writeHead(200, { 'Content-Type': 'text/plain' })
          res.write('held')
          return
        }
        res.end(currentCase === 'echo-response' ? password : correct ? 'accepted' : 'rejected')
        return
      }
      if (url.pathname !== '/page' && url.pathname !== '/favicon.ico') {
        nonAuthHits++
        res.end('unauthorized target')
        return
      }
      if (url.pathname === '/favicon.ico') {
        res.writeHead(204).end()
        return
      }
      const mode = url.searchParams.get('mode') ?? 'allow'
      res.setHeader('Content-Type', 'text/html')
      res.end(`<!doctype html><input id="username" autocomplete="username"><input id="password" type="password"><button id="submit">Submit</button><p id="status">waiting</p>
  <script>const u=document.querySelector('#username'),p=document.querySelector('#password'),status=document.querySelector('#status'),mode=${JSON.stringify(mode)};
  function send(){let body={username:u.value,password:p.value};const headers={'Content-Type':'application/json'};let route='/auth';
    if(mode==='extra')body.extra=p.value;
    if(mode==='wrong-path')route='/other';
    if(mode==='query')route+='?password='+encodeURIComponent(p.value);
    if(mode==='header')headers['X-Secret']=p.value;
    if(mode==='format')return fetch(route,{method:'POST',headers,body:JSON.stringify(body,null,2)}).catch(()=>{});
    if(mode==='external')route=${JSON.stringify(outside + '/auth')};
    return fetch(route,{method:'POST',headers,body:JSON.stringify(body)}).then(r=>r.text()).then(t=>status.textContent=t).catch(()=>{});
  }
  document.querySelector('#submit').onclick=()=>{if(mode.startsWith('late'))setTimeout(send,350);else if(mode==='duplicate'){send();setTimeout(send,500)}else if(mode==='simultaneous'){send();send()}else send()};
  </script>`)
    })
    const cred = createSocketServer(socket => {
      let data = ''
      socket.setEncoding('utf8')
      socket.on('error', () => {})
      socket.on('data', chunk => {
        data += chunk
        if (!data.endsWith('\n')) return
        try {
          const q = JSON.parse(data)
          const valid =
            !credentialUsed &&
            Object.keys(q).sort().join(',') === 'caseId,environmentId,origin,requestId,token,version' &&
            q.version === 1 &&
            q.token === credentialToken &&
            q.caseId === currentCase &&
            q.environmentId === 'fixture-auth' &&
            q.origin === origin &&
            /^[a-f0-9-]{36}$/.test(q.requestId)
          credentialUsed = true
          credentials.push({ id: q.requestId, valid })
          socket.end(
            valid
              ? JSON.stringify({
                  version: 1,
                  requestId: q.requestId,
                  username,
                  password: currentCase === 'wrong' ? wrong : password,
                }) + '\n'
              : '{}\n',
          )
        } catch {
          socket.destroy()
        }
      })
    })
    const perm = createSocketServer(socket => {
      let data = ''
      socket.setEncoding('utf8')
      socket.on('error', () => {})
      socket.on('data', chunk => {
        data += chunk
        if (!data.endsWith('\n')) return
        try {
          const q = JSON.parse(data)
          const valid =
            !permissionUsed &&
            Object.keys(q).sort().join(',') === 'caseId,method,origin,path,requestId,stepId,token,version' &&
            q.version === 1 &&
            q.token === permissionToken &&
            q.caseId === currentCase &&
            q.stepId === 'submit' &&
            q.origin === origin &&
            q.method === 'POST' &&
            q.path === '/auth' &&
            /^[a-f0-9-]{36}$/.test(q.requestId)
          permissionUsed = true
          permissions.push({ id: q.requestId, valid })
          if (currentCase === 'pending-cancel') return
          setTimeout(
            () =>
              socket.end(
                valid
                  ? JSON.stringify({
                      version: 1,
                      requestId: q.requestId,
                      answer: currentCase === 'refuse' ? 'REFUSED' : 'ALLOWED',
                    }) + '\n'
                  : '{}\n',
              ),
            ['duplicate', 'simultaneous'].includes(currentCase) ? 1200 : 10,
          )
        } catch {
          socket.destroy()
        }
      })
    })
    const life = createSocketServer(socket => {
      let data = ''
      socket.setEncoding('utf8')
      socket.on('data', chunk => {
        data += chunk
        if (data.endsWith('\n')) {
          const event = JSON.parse(data)
          lifeEvents.push(event)
          socket.end(JSON.stringify({ type: 'ack', id: event.id }) + '\n')
        }
      })
    })
    try {
      await Promise.all([
        new Promise<void>(r => target.listen(0, '127.0.0.1', r)),
        new Promise<void>(r => cred.listen(credentialSocket, r)),
        new Promise<void>(r => perm.listen(permissionSocket, r)),
        new Promise<void>(r => life.listen(lifecycleSocket, r)),
      ])
      const address = target.address()
      if (!address || typeof address === 'string') throw Error('Missing selected fixture')
      origin = transport.protocol + '//127.0.0.1:' + address.port
      const deps = path.join(root, 'deps')
      await mkdir(deps)
      for (const file of prepareSeleniumArtifact(planFor('allow')).files.filter(f => f.path.startsWith('package')))
        await writeFile(path.join(deps, file.path), file.source)
      await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: deps, timeout: 120000 })
      for (const label of ['managed', 'exported']) {
        for (const id of [
          'allow',
          'allow-repeat',
          'wrong',
          'echo-response',
          'refuse',
          'extra',
          'format',
          'header',
          'wrong-path',
          'query',
          'external',
          'redirect',
          'duplicate',
          'simultaneous',
          'late',
          'late-repeat',
          'pending-cancel',
          'held-cancel',
        ]) {
          currentCase = id
          credentialUsed = false
          permissionUsed = false
          heldResponse = false
          await rm(cancelPath, { force: true })
          const cwd = path.join(root, label + '-' + id),
            artifact = prepareSeleniumArtifact(planFor(id))
          for (const file of artifact.files) {
            noSecret(file.source, 'reviewed source')
            const at = path.join(cwd, file.path)
            await mkdir(path.dirname(at), { recursive: true })
            await writeFile(at, file.source)
          }
          const initial = {
            credentials: credentials.length,
            permissions: permissions.length,
            hits: authHits.length,
            lifecycle: lifeEvents.length,
          }
          const resultPromise = exec(process.execPath, artifact.entrypoint.slice(1), {
            cwd,
            env: {
              ...process.env,
              NODE_PATH: path.join(deps, 'node_modules'),
              NODE_OPTIONS: '',
              NODE_DEBUG: '',
              DEBUG: '',
              SELENIUM_DEBUG: '',
              CHROMEDRIVER_VERBOSE: '',
              CHROME_LOG_FILE: '',
              APPRAISE_BASE_URL: origin,
              APPRAISE_ALLOW_CHANGES: 'true',
              APPRAISE_NATIVE_POLICY: '1',
              APPRAISE_NATIVE_ALLOW_MUTATIONS: '',
              APPRAISE_NATIVE_CREDENTIAL_MODE: transport.credentialMode,
              ...transport.environment,
              APPRAISE_NATIVE_CREDENTIAL_SOCKET: credentialSocket,
              APPRAISE_NATIVE_CREDENTIAL_TOKEN: credentialToken,
              APPRAISE_NATIVE_CREDENTIAL_ENVIRONMENT_ID: 'fixture-auth',
              APPRAISE_ENV_USERNAME: '',
              APPRAISE_ENV_PASSWORD: '',
              APPRAISE_NATIVE_PERMISSION_MODE: 'per-request-v1',
              APPRAISE_NATIVE_PERMISSION_SOCKET: permissionSocket,
              APPRAISE_NATIVE_PERMISSION_TOKEN: permissionToken,
              APPRAISE_NATIVE_PERMISSION_WAIT_MS: id === 'duplicate' || id === 'simultaneous' ? '2000' : '1000',
              APPRAISE_NATIVE_LIFECYCLE_SOCKET: lifecycleSocket,
              APPRAISE_NATIVE_CANCEL_FILE: id.endsWith('cancel') ? cancelPath : '',
            },
            timeout: 45000,
            maxBuffer: 8 * 1024 * 1024,
          }).then(
            r => ({ ...r, code: 0 }),
            e => ({ code: e.code, stdout: String(e.stdout), stderr: String(e.stderr) }),
          )
          if (id.endsWith('cancel')) {
            const deadline = Date.now() + 15000
            while (
              (id === 'pending-cancel' ? permissions.length === initial.permissions : !heldResponse) &&
              Date.now() < deadline
            )
              await new Promise(r => setTimeout(r, 20))
            expect(id === 'pending-cancel' ? permissions.length > initial.permissions : heldResponse).toBe(true)
            await writeFile(cancelPath, 'stop', { mode: 0o600 })
          }
          const result = await resultPromise
          noSecret(result.stdout, 'native stdout')
          noSecret(result.stderr, 'native stderr')
          const proof = {
            reportText: result.stdout,
            exitCode: result.code,
            expectedCases: [{ caseId: id, stepIds: caseFor(id).steps.map(s => s.stepId) }],
            ...(transport.trustHash ? { expectedHttpsTrustHash: transport.trustHash } : {}),
          }
          const projected = parseSeleniumNativeResult(proof).cases[0],
            policy = parseSeleniumNativePolicyEvidence(proof)[0].policy
          expect(credentials.slice(initial.credentials)).toHaveLength(1)
          expect(credentials[initial.credentials].valid).toBe(true)
          const expectedPermission = [
            'allow',
            'allow-repeat',
            'wrong',
            'echo-response',
            'refuse',
            'redirect',
            'duplicate',
            'pending-cancel',
            'held-cancel',
          ].includes(id)
            ? 1
            : 0
          if (id === 'simultaneous') {
            // Native collection is asynchronous: overlap may invalidate the
            // first request even before a broker question is sent. Neither
            // request may dispatch and more than one approval is impossible.
            expect(permissions.slice(initial.permissions).length, result.stdout).toBeLessThanOrEqual(1)
          } else expect(permissions.slice(initial.permissions), result.stdout).toHaveLength(expectedPermission)
          expect(permissions.slice(initial.permissions).every(item => item.valid)).toBe(true)
          const expectedHit = ['allow', 'allow-repeat', 'wrong', 'echo-response', 'redirect', 'held-cancel'].includes(
            id,
          )
            ? 1
            : 0
          expect(authHits.slice(initial.hits)).toHaveLength(expectedHit)
          for (const hit of authHits.slice(initial.hits))
            expect(hit).toMatchObject({
              caseId: id,
              correct: id !== 'wrong',
              exact: true,
              headersSafe: true,
              tls: ownedHttps,
            })
          if (id.startsWith('allow') || id === 'wrong' || id === 'echo-response') {
            expect(projected.status, result.stdout).toBe(id.startsWith('allow') ? 'passed' : 'failed')
            expect(policy).toMatchObject({
              scope: transport.authScope,
              credentialMode: transport.credentialMode,
              ...(transport.trustHash ? { tlsTrustHash: transport.trustHash } : {}),
              credentialFillCount: 2,
              credentialRequestId: credentials[initial.credentials].id,
              permissionMode: 'per-request-v1',
              permissionRequests: 1,
              permissionApprovals: 1,
              permissionConsumes: 1,
              permissionViolations: 0,
              permissionRequestIds: [permissions[initial.permissions].id],
              permissionConsumedIds: [permissions[initial.permissions].id],
            })
          } else {
            expect(projected.status, result.stdout).toBe('error')
            expect(policy).toBeNull()
          }
          expect(parseSeleniumBrowserLifecycle(proof)[0].events, result.stdout).toEqual([
            'launch-intent',
            'session-created',
            'driver-quit-completed',
          ])
          expect(lifeEvents.slice(initial.lifecycle).map(e => e.type)).toEqual(['launch', 'closed'])
          expect(lifeEvents[initial.lifecycle].id).toBe(lifeEvents[initial.lifecycle + 1].id)
          expect(externalHits).toBe(0)
          expect(nonAuthHits).toBe(0)
          for (const file of artifact.files) expect(await readFile(path.join(cwd, file.path), 'utf8')).toBe(file.source)
          for (const file of await retainedFiles(cwd)) noSecret(await readFile(file), 'native retained file')
        }
      }
      const portableArtifact = prepareSeleniumArtifact(planFor('allow'))
      const portableCwd = path.join(root, 'portable-auth-refused')
      for (const file of portableArtifact.files) {
        const p = path.join(portableCwd, file.path)
        await mkdir(path.dirname(p), { recursive: true })
        await writeFile(p, file.source)
      }
      const beforePortable = {
        credentials: credentials.length,
        permissions: permissions.length,
        hits: authHits.length,
        lifecycle: lifeEvents.length,
      }
      const denied = await exec(process.execPath, portableArtifact.entrypoint.slice(1), {
        cwd: portableCwd,
        env: {
          ...process.env,
          NODE_PATH: path.join(deps, 'node_modules'),
          NODE_OPTIONS: '',
          NODE_DEBUG: '',
          DEBUG: '',
          APPRAISE_BASE_URL: origin,
          APPRAISE_ALLOW_CHANGES: 'true',
          APPRAISE_NATIVE_POLICY: '1',
          APPRAISE_NATIVE_CREDENTIAL_MODE: 'isolated-dom-v1',
          APPRAISE_NATIVE_CREDENTIAL_SOCKET: '',
          APPRAISE_NATIVE_CREDENTIAL_TOKEN: '',
          APPRAISE_NATIVE_CREDENTIAL_ENVIRONMENT_ID: '',
          APPRAISE_ENV_USERNAME: username,
          APPRAISE_ENV_PASSWORD: password,
          APPRAISE_NATIVE_PERMISSION_MODE: '',
          APPRAISE_NATIVE_LIFECYCLE_SOCKET: '',
        },
        timeout: 45000,
      }).then(
        r => ({ ...r, code: 0 }),
        e => ({ stdout: String(e.stdout), stderr: String(e.stderr), code: e.code }),
      )
      noSecret(denied.stdout, 'portable refused stdout')
      noSecret(denied.stderr, 'portable refused stderr')
      expect(denied.code).toBe(1)
      const deniedInput = {
        reportText: denied.stdout,
        exitCode: 1,
        expectedCases: [{ caseId: 'allow', stepIds: caseFor('allow').steps.map(step => step.stepId) }],
      }
      expect(parseSeleniumNativeResult(deniedInput).cases[0]).toMatchObject({ status: 'error' })
      expect(parseSeleniumBrowserLifecycle(deniedInput)[0].events).toEqual([])
      expect({
        credentials: credentials.length,
        permissions: permissions.length,
        hits: authHits.length,
        lifecycle: lifeEvents.length,
      }).toEqual(beforePortable)
      expect(new Set(credentials.map(x => x.id)).size).toBe(credentials.length)
      expect(new Set(permissions.map(x => x.id)).size).toBe(permissions.length)
    } finally {
      target.closeAllConnections()
      external.closeAllConnections()
      await Promise.all([
        new Promise<void>(r => target.close(() => r())),
        new Promise<void>(r => external.close(() => r())),
        new Promise<void>(r => cred.close(() => r())),
        new Promise<void>(r => perm.close(() => r())),
        new Promise<void>(r => life.close(() => r())),
      ])
      await rm(root, { recursive: true, force: true })
    }
  },
  360000,
)
