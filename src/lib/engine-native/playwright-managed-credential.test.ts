import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import {
  parsePlaywrightNativeResult,
  parsePlaywrightNativePolicyEvidence,
  parsePlaywrightNativeCredentialEvidence,
} from './playwright-result'
import { credentialOperationId } from './playwright-credential'

const exec = promisify(execFile)
const username = 'synthetic_managed_user_a8e75'
const password = 'Synthetic-Managed-PW-e8369!'
const wrongPassword = 'Synthetic-Managed-Wrong-239dd!'
const environmentId = 'owned-synthetic-environment'
type Action = [string, PlaywrightArtifactStep['inputs']]
type CredentialRequest = {
  version: 1
  token: string
  requestId: string
  caseId: string
  environmentId: string
  origin: string
}
type PermissionRequest = {
  version: 1
  token: string
  requestId: string
  caseId: string
  stepId: string
  origin: string
  method: string
  path: string
}
const open = (url: string): Action => ['browser.navigation.goto', { url }]
const user: Action = [credentialOperationId, { target: '#username' }]
const pass: Action = [credentialOperationId, { target: '#password' }]
const submit: Action = ['browser.mouse.click', { target: '#submit' }]
const verify = (text: string): Action => [
  'browser.text.assertion.assert.element.equals.text',
  { elementName: '#status', elementText: text, shouldEqual: true },
]
function scenario(caseId: string, actions: Action[]) {
  return {
    caseId,
    scenarioRevisionId: 'rev-1',
    title: 'Managed credential proof',
    steps: actions.map(([operationId, inputs], i) => ({
      operationId,
      inputs,
      version: '1' as const,
      stepId: 'step-' + i,
      action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
    })),
  }
}
async function filesBelow(dir: string): Promise<string[]> {
  const result: string[] = []
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) result.push(...(await filesBelow(p)))
    else if (e.isFile()) result.push(p)
  }
  return result
}
function noSecrets(value: string | Buffer, source: string, extras: string[] = []) {
  for (const secret of [username, password, wrongPassword, ...extras])
    expect(Buffer.from(value).includes(Buffer.from(secret)), source).toBe(false)
}
it('uses a value-free exact single-case managed broker capability and retains existing standalone boundary', () => {
  const a = preparePlaywrightArtifact({ cases: [scenario('case', [open('/form'), user, pass, verify('filled')])] })
  for (const f of a.files) noSecrets(f.source, f.path)
  const actions = a.files.find(f => f.path === 'actions.cjs')!.source
  const fixture = a.files.find(f => f.path === 'playwright-fixtures.cjs')!.source
  expect(actions).toContain('appraise-native-managed-credential-broker: v1')
  expect(actions).toContain('APPRAISE_NATIVE_CREDENTIAL_TOKEN')
  expect(actions).toContain('bindManagedCredentialScope')
  expect(fixture).toContain("'APPRAISE_NATIVE_CREDENTIAL_TOKEN','APPRAISE_NATIVE_CREDENTIAL_SOCKET'")
  expect(fixture).toContain('Managed credential artifacts require a single exact case.')
})
it('refuses managed success without exact credential broker receipt, completed password fill and permission scope', () => {
  const receipt = {
    version: '1',
    scope: 'http-loopback-credential-broker-v1',
    caseId: 'case',
    environmentId,
    requestId: 'b293f290-f68b-4e0b-a0ac-d0fda24af163',
  }
  const policy = {
    version: '1',
    scope: 'http-loopback-per-request-v1',
    caseId: 'case',
    mutationAllowed: true,
    continuedReadRequests: 1,
    continuedMutationRequests: 0,
    proxiedReadAttempts: 1,
    proxiedMutationAttempts: 0,
    deniedRequests: 0,
    unscopedWireDenials: 0,
    permissionMode: 'per-request-v1',
    permissionRequests: 0,
    permissionApprovals: 0,
    permissionConsumes: 0,
    permissionViolations: 0,
    permissionRequestIds: [],
    permissionConsumedIds: [],
  }
  const fill = { caseId: 'case', stepId: 'password', field: 'password' }
  const make = (cred: unknown, filled: unknown, policyValue: unknown = policy) => {
    const annotations = [
      { type: 'appraise.caseId', description: 'case' },
      ...(cred ? [{ type: 'appraise.credentialReceipt', description: JSON.stringify(cred) }] : []),
      ...(filled ? [{ type: 'appraise.credentialFill', description: JSON.stringify(filled) }] : []),
      { type: 'appraise.policyReceipt', description: JSON.stringify(policyValue) },
    ]
    return {
      reportText: JSON.stringify({
        errors: [],
        suites: [
          {
            specs: [
              {
                title: 'case: proof',
                tests: [
                  {
                    annotations,
                    expectedStatus: 'passed',
                    status: 'expected',
                    results: [
                      {
                        status: 'passed',
                        retry: 0,
                        duration: 1,
                        annotations,
                        errors: [],
                        steps: [{ title: 'password', duration: 1 }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }),
      exitCode: 0,
      expectedCases: [{ caseId: 'case', stepIds: ['password'] }],
      requireManagedPolicy: true,
      requireManagedPermission: true,
      requireManagedCredentials: true,
      expectedCredentialEnvironmentId: environmentId,
      expectedCredentialSteps: [{ caseId: 'case', stepId: 'password' }],
    }
  }
  expect(parsePlaywrightNativeCredentialEvidence(make(receipt, fill)).cases[0]).toEqual({
    caseId: 'case',
    credentialReceipt: receipt,
    fills: [fill],
  })
  for (const input of [
    make(null, fill),
    make(receipt, null),
    make({ ...receipt, environmentId: 'wrong' }, fill),
    make({ ...receipt, requestId: 'invalid' }, fill),
    make(receipt, { ...fill, stepId: 'unreviewed' }),
    make(receipt, { ...fill, field: 'username' }),
  ])
    expect(() => parsePlaywrightNativeResult(input)).toThrow()
})

describe.skipIf(process.platform === 'win32' || process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF !== '1')(
  'physical managed runtime credential broker',
  () => {
    it('proves native protected DOM fill and one approved auth POST, fail/cancel/redirect/secret URL-header denial, exact broker/lifecycle receipts and no secret output', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-pw-managed-credential-'))
      const credentialPath = path.join(root, 'cred.sock'),
        permissionPath = path.join(root, 'perm.sock'),
        lifecyclePath = path.join(root, 'life.sock')
      let active:
        | {
            caseId: string
            credentialToken: string
            permissionToken: string
            mode: string
            runtimePassword: string
            cancelFile: string
          }
        | undefined
      let credentialRequests: CredentialRequest[] = []
      let permissionRequests: PermissionRequest[] = []
      let lifecycleEvents: Array<{ type: string; id: string }> = []
      const issuedTokens = new Set<string>()
      let pageHits = 0,
        authHits = 0,
        acceptedAuth = 0,
        leakHits = 0,
        secondHits = 0,
        secondConnections = 0
      let origin = ''
      const outside = createServer((_req, res) => {
        secondHits++
        res.end('outside')
      })
      outside.on('connection', () => {
        secondConnections++
      })
      function jsonServer<T>(handler: (value: T, socket: net.Socket) => void) {
        return net.createServer(socket => {
          let text = ''
          socket.setEncoding('utf8')
          socket.on('error', () => {})
          socket.on('data', chunk => {
            text += chunk
            if (text.endsWith('\n')) handler(JSON.parse(text) as T, socket)
          })
        })
      }
      const credentialBroker = jsonServer<CredentialRequest>((request: CredentialRequest, socket) => {
        credentialRequests.push(request)
        if (
          !active ||
          request.version !== 1 ||
          request.token !== active.credentialToken ||
          request.caseId !== active.caseId ||
          request.environmentId !== environmentId ||
          request.origin !== origin ||
          issuedTokens.has(request.token) ||
          active.mode === 'credential-refused'
        ) {
          socket.end()
          return
        }
        issuedTokens.add(request.token)
        socket.end(
          JSON.stringify({ version: 1, requestId: request.requestId, username, password: active.runtimePassword }) +
            '\n',
        )
      })
      const permissionBroker = jsonServer<PermissionRequest>((request: PermissionRequest, socket) => {
        permissionRequests.push(request)
        if (active?.mode === 'cancel-auth') {
          void writeFile(active.cancelFile, '')
          return
        }
        const answer =
          active &&
          request.version === 1 &&
          request.token === active.permissionToken &&
          request.caseId === active.caseId &&
          request.origin === origin &&
          request.method === 'POST' &&
          request.path === '/auth' &&
          active.mode !== 'auth-refused'
            ? 'ALLOWED'
            : 'REFUSED'
        socket.end(JSON.stringify({ version: 1, requestId: request.requestId, answer }) + '\n')
      })
      const lifecycle = jsonServer<{ type: string; id: string }>((event, socket) => {
        lifecycleEvents.push(event)
        socket.end(JSON.stringify({ type: 'ack', id: event.id }) + '\n')
      })
      const inner = createServer((req, res) => {
        if (req.url === '/favicon.ico') {
          res.writeHead(204).end()
          return
        }
        if (req.url?.startsWith('/leak')) {
          leakHits++
          res.end('unexpected')
          return
        }
        if (req.url === '/auth' && req.method === 'POST') {
          const bytes: Buffer[] = []
          req.on('data', chunk => bytes.push(chunk))
          req.on('end', () => {
            authHits++
            const data = new URLSearchParams(Buffer.concat(bytes).toString())
            const correct = data.get('username') === username && data.get('password') === password
            if (correct) acceptedAuth++
            if (active?.mode === 'redirect') {
              const address = outside.address()
              if (!address || typeof address === 'string') {
                res.writeHead(503).end()
                return
              }
              res.writeHead(307, { location: 'http://127.0.0.1:' + address.port + '/replay' }).end()
              return
            }
            res.end(correct ? 'accepted' : 'rejected')
          })
          return
        }
        pageHits++
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        const url = req.url || '/form'
        const leak =
          url === '/url-leak'
            ? "if(p)fetch('/leak?value='+encodeURIComponent(p)).catch(()=>{});"
            : url === '/header-leak'
              ? "if(p)fetch('/leak',{headers:{'X-Fixture':p}}).catch(()=>{});"
              : ''
        res.end(`<!doctype html><input id="username" autocomplete="username" oninput="update()"><input id="password" type="password" oninput="update()">
   <button id="submit" onclick="submitNow()">Submit</button><p id="status">waiting</p><p id="echo"></p>
   <script>function update(){const u=document.getElementById('username').value,p=document.getElementById('password').value;document.getElementById('echo').textContent=p;document.getElementById('status').textContent=u&&p?'filled':'waiting';${leak}}
   async function submitNow(){const u=document.getElementById('username').value,p=document.getElementById('password').value;try{const response=await fetch('/auth',{method:'POST',body:new URLSearchParams({username:u,password:p})});document.getElementById('status').textContent=await response.text()}catch{document.getElementById('status').textContent='blocked'}}</script>`)
      })
      try {
        await Promise.all([
          ...[
            [credentialBroker, credentialPath],
            [permissionBroker, permissionPath],
            [lifecycle, lifecyclePath],
          ].map(
            ([server, socketPath]) =>
              new Promise<void>((resolve, reject) => {
                ;(server as net.Server).once('error', reject)
                ;(server as net.Server).listen(socketPath as string, resolve)
              }),
          ),
          ...[inner, outside].map(
            server =>
              new Promise<void>((resolve, reject) => {
                server.once('error', reject)
                server.listen(0, '127.0.0.1', resolve)
              }),
          ),
        ])
        const address = inner.address()
        if (!address || typeof address === 'string') throw Error('Missing owned fixture address')
        origin = 'http://127.0.0.1:' + address.port
        async function run(
          name: string,
          c: ReturnType<typeof scenario>,
          mode: string,
          runtimePassword: string,
          expected: number,
          artifact = preparePlaywrightArtifact({ cases: [c] }),
        ) {
          const cwd = path.join(root, name)
          active = {
            caseId: c.caseId,
            credentialToken: randomBytes(32).toString('hex'),
            permissionToken: randomBytes(32).toString('hex'),
            mode,
            runtimePassword,
            cancelFile: path.join(root, name + '.signal'),
          }
          const secrets = [active.credentialToken, active.permissionToken]
          credentialRequests = []
          permissionRequests = []
          lifecycleEvents = []
          for (const f of artifact.files) {
            noSecrets(f.source, f.path, secrets)
            const p = path.join(cwd, f.path)
            await mkdir(path.dirname(p), { recursive: true })
            await writeFile(p, f.source)
          }
          const execution = await exec(
            process.execPath,
            [path.resolve('node_modules/@playwright/test/cli.js'), 'test'],
            {
              cwd,
              timeout: 90000,
              env: {
                ...process.env,
                NODE_PATH: path.resolve('node_modules'),
                APPRAISE_BASE_URL: origin,
                APPRAISE_ALLOW_CHANGES: 'true',
                APPRAISE_NATIVE_POLICY: '1',
                APPRAISE_NATIVE_PERMISSION_MODE: 'per-request-v1',
                APPRAISE_NATIVE_PERMISSION_SOCKET: permissionPath,
                APPRAISE_NATIVE_PERMISSION_TOKEN: active.permissionToken,
                APPRAISE_NATIVE_PERMISSION_WAIT_MS: '2000',
                APPRAISE_NATIVE_CREDENTIAL_MODE: 'brokered-http-loopback-v1',
                APPRAISE_NATIVE_CREDENTIAL_SOCKET: credentialPath,
                APPRAISE_NATIVE_CREDENTIAL_TOKEN: active.credentialToken,
                APPRAISE_NATIVE_CREDENTIAL_ENVIRONMENT_ID: environmentId,
                APPRAISE_NATIVE_LIFECYCLE_SOCKET: lifecyclePath,
                APPRAISE_NATIVE_CANCEL_FILE: active.cancelFile,
                APPRAISE_ENV_PASSWORD: '',
                APPRAISE_ENV_USERNAME: '',
                CHROME_BIN: '',
                PLAYWRIGHT_BROWSERS_PATH: '',
                DEBUG: '',
                PWDEBUG: '',
                NODE_DEBUG: '',
                PLAYWRIGHT_DEBUG: '',
              },
            },
          ).then(
            r => ({ code: 0, ...r }),
            error => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
          )
          noSecrets(execution.stdout || '', name + ' stdout', secrets)
          noSecrets(execution.stderr || '', name + ' stderr', secrets)
          expect(execution.code, name).toBe(expected)
          for (const f of artifact.files) expect(await readFile(path.join(cwd, f.path), 'utf8')).toBe(f.source)
          for (const f of await filesBelow(cwd))
            noSecrets(await readFile(f), name + ':' + path.relative(cwd, f), secrets)
          expect(
            lifecycleEvents.map(e => e.type),
            name,
          ).toEqual(['launch', 'closed'])
          expect(lifecycleEvents[0].id).toBe(lifecycleEvents[1].id)
          expect(credentialRequests.length, name).toBe(1)
          const credentialRequest = credentialRequests[0]
          expect(Object.keys(credentialRequest).sort()).toEqual(
            ['version', 'token', 'requestId', 'caseId', 'environmentId', 'origin'].sort(),
          )
          expect(credentialRequest).toMatchObject({
            version: 1,
            caseId: c.caseId,
            environmentId,
            origin,
            token: active.credentialToken,
          })
          const reportText = await readFile(path.join(cwd, 'test-results/report.json'), 'utf8')
          const input = {
            reportText,
            exitCode: expected,
            expectedCases: [{ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) }],
            requireManagedPolicy: true,
            requireManagedPermission: true,
            requireManagedCredentials: true,
            expectedCredentialEnvironmentId: environmentId,
            expectedCredentialSteps: c.steps
              .filter(s => s.operationId === credentialOperationId)
              .map(s => ({ caseId: c.caseId, stepId: s.stepId })),
          }
          const result = parsePlaywrightNativeResult(input).cases[0]
          const policy = parsePlaywrightNativePolicyEvidence(input).cases[0].policyReceipt
          const evidence = parsePlaywrightNativeCredentialEvidence(input).cases[0]
          if (evidence.credentialReceipt)
            expect(evidence.credentialReceipt).toEqual({
              version: '1',
              scope: 'http-loopback-credential-broker-v1',
              caseId: c.caseId,
              environmentId,
              requestId: credentialRequest.requestId,
            })
          if (mode !== 'credential-refused') expect(evidence.credentialReceipt, name).not.toBeNull()
          return { result, policy, evidence, permissionRequests: [...permissionRequests] }
        }
        const dom = await run('dom', scenario('dom', [open('/form'), user, pass, verify('filled')]), 'dom', password, 0)
        expect(dom.result.status).toBe('passed')
        expect(dom.evidence.fills.map(f => f.field)).toEqual(['username', 'password'])
        expect(dom.policy).toMatchObject({
          scope: 'http-loopback-per-request-v1',
          permissionRequests: 0,
          permissionConsumes: 0,
        })
        expect(authHits).toBe(0)
        const auth = scenario('auth', [open('/form'), user, pass, submit, verify('accepted')])
        const shared = preparePlaywrightArtifact({ cases: [auth] })
        const good = await run('correct', auth, 'correct', password, 0, shared)
        expect(good.result.status).toBe('passed')
        expect(authHits).toBe(1)
        expect(acceptedAuth).toBe(1)
        expect(good.policy).toMatchObject({
          permissionRequests: 1,
          permissionApprovals: 1,
          permissionConsumes: 1,
          permissionViolations: 0,
        })
        expect(good.permissionRequests).toHaveLength(1)
        expect(good.policy!.permissionConsumedIds).toEqual([good.permissionRequests[0].requestId])
        const wrong = await run('wrong', auth, 'wrong', wrongPassword, 1, shared)
        expect(wrong.result.status).toBe('failed')
        expect(authHits).toBe(2)
        expect(acceptedAuth).toBe(1)
        const assertion = await run(
          'secret-assertion',
          scenario('assertion', [
            open('/form'),
            user,
            pass,
            ['browser.assertions.value', { target: '#password', value: 'wrong-static-value' }],
          ]),
          'assertion',
          password,
          1,
        )
        expect(assertion.result.status).toBe('failed')
        for (const [name, c, mode] of [
          ['auth-refused', auth, 'auth-refused'],
          ['url-leak', scenario('url-leak', [open('/url-leak'), user, pass, verify('filled')]), 'url-leak'],
          ['header-leak', scenario('header-leak', [open('/header-leak'), user, pass, verify('filled')]), 'header-leak'],
          ['cancel-auth', auth, 'cancel-auth'],
        ] as const) {
          const before = authHits
          const result = await run(name, c, mode, password, 1, c === auth ? shared : undefined)
          expect(result.result.status, name).toBe('error')
          expect(authHits, name).toBe(before)
          expect(leakHits).toBe(0)
          if (name === 'cancel-auth') expect(result.permissionRequests).toHaveLength(1)
        }
        const pagesBefore = pageHits
        const refused = await run('credential-refused', auth, 'credential-refused', password, 1, shared)
        expect(refused.result.status).toBe('error')
        expect(refused.evidence.credentialReceipt).toBeNull()
        expect(pageHits).toBe(pagesBefore)
        const redirected = await run('redirect', auth, 'redirect', password, 1, shared)
        expect(redirected.result.status).toBe('error')
        expect(authHits).toBe(3)
        expect(secondHits).toBe(0)
        expect(secondConnections).toBe(0)
        expect(redirected.policy).toMatchObject({ permissionRequests: 1, permissionConsumes: 1 })
      } finally {
        for (const server of [inner, outside]) {
          server.closeAllConnections()
          if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        }
        for (const server of [credentialBroker, permissionBroker, lifecycle])
          if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    }, 180000)
  },
)
