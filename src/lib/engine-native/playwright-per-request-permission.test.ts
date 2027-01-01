import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { parsePlaywrightNativePolicyEvidence, parsePlaywrightNativeResult } from './playwright-result'
const exec = promisify(execFile)
type Action = [string, PlaywrightArtifactStep['inputs']]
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
function scenario(caseId: string) {
  const actions: Action[] = [
    ['browser.navigation.goto', { url: '/' + caseId }],
    ['browser.mouse.click', { target: '#write' }],
    [
      'browser.text.assertion.assert.element.equals.text',
      { elementName: '#status', elementText: 'done', shouldEqual: true },
    ],
  ]
  return {
    caseId,
    scenarioRevisionId: 'rev-1',
    title: 'Native one-use permission',
    steps: actions.map(([operationId, inputs], i) => ({
      operationId,
      inputs,
      version: '1' as const,
      stepId: 'step-' + i,
      action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
    })),
  }
}
it('includes only opt-in owned broker and exact active Action scope, no runtime source rewriting', () => {
  const a = preparePlaywrightArtifact({ cases: [scenario('positive')] })
  const policy = a.files.find(f => f.path === 'managed-policy.cjs')!.source
  const fixture = a.files.find(f => f.path === 'playwright-fixtures.cjs')!.source
  const spec = a.files.find(f => f.path.endsWith('.spec.cjs'))!.source
  expect(policy).toContain('appraise-native-per-request-permission: v1')
  expect(policy).toContain('APPRAISE_NATIVE_PERMISSION_SOCKET')
  expect(policy).toContain('APPRAISE_NATIVE_PERMISSION_TOKEN')
  expect(policy).toContain('delete headers[GRANT_HEADER]')
  expect(fixture).toContain(
    "!['APPRAISE_NATIVE_PERMISSION_TOKEN','APPRAISE_NATIVE_PERMISSION_SOCKET','APPRAISE_NATIVE_HTTPS_DIRECTORY','APPRAISE_NATIVE_HTTPS_TRUST_HASH','APPRAISE_NATIVE_DIRECT_HTTPS_CA_FILE','APPRAISE_NATIVE_DIRECT_HTTPS_TRUST_HASH','APPRAISE_NATIVE_DIRECT_HTTPS_POLICY','APPRAISE_NATIVE_DIRECT_HTTPS_OWNED_LOOPBACK','APPRAISE_NATIVE_DIRECT_HTTPS_SESSION_POLICY'].includes(name)",
  )
  expect(spec).toContain('beginPermissionAction(activePage,"positive","step-1"')
  expect(spec).toContain('finishPermissionAction(permission)')
  expect(a).toEqual(preparePlaywrightArtifact({ cases: [scenario('positive')] }))
})
it('rejects permission custody contradictions and never treats ordinary receipt as per-request evidence', () => {
  const requestId = randomUUID(),
    other = randomUUID()
  const expectedCases = [{ caseId: 'case', stepIds: ['step'] }]
  const receipt = {
    version: '1',
    scope: 'http-loopback-per-request-v1',
    caseId: 'case',
    mutationAllowed: true,
    continuedReadRequests: 1,
    continuedMutationRequests: 1,
    proxiedReadAttempts: 1,
    proxiedMutationAttempts: 1,
    deniedRequests: 0,
    unscopedWireDenials: 0,
    permissionMode: 'per-request-v1',
    permissionRequests: 1,
    permissionApprovals: 1,
    permissionConsumes: 1,
    permissionViolations: 0,
    permissionRequestIds: [requestId],
    permissionConsumedIds: [requestId],
  }
  const make = (value: unknown) => {
    const annotations = [
      { type: 'appraise.caseId', description: 'case' },
      { type: 'appraise.policyReceipt', description: JSON.stringify(value) },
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
                        steps: [{ title: 'step', duration: 1 }],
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
      expectedCases,
      requireManagedPermission: true,
    }
  }
  expect(parsePlaywrightNativePolicyEvidence(make(receipt)).cases[0].policyReceipt?.permissionConsumedIds).toEqual([
    requestId,
  ])
  for (const bad of [
    { ...receipt, permissionRequestIds: [requestId, requestId], permissionRequests: 2 },
    { ...receipt, permissionConsumedIds: [other] },
    { ...receipt, permissionRequestIds: [other, requestId], permissionRequests: 2 },
    { ...receipt, permissionConsumedIds: [] },
    { ...receipt, scope: 'http-loopback-origin-method-v1' },
    { ...receipt, permissionViolations: 1 },
  ])
    expect(() => parsePlaywrightNativeResult(make(bad))).toThrow()
})

describe.skipIf(process.platform === 'win32' || process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF !== '1')(
  'physical native per-request permission',
  () => {
    it('allows one exact write and refuses denial, timeout, duplicate/concurrent/forged/external/redirect replay, cancellation while broker pending', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-pw-permit-'))
      const socketPath = path.join(root, 'b.sock'),
        lifecyclePath = path.join(root, 'l.sock'),
        cancelFile = path.join(root, 'cancel.signal')
      const brokerToken = randomUUID() + randomUUID()
      const brokerRequests: BrokerRequest[] = []
      const lifecycleEvents: Array<{ type: string; id: string }> = []
      const serverWrites: Array<{ path: string; method: string; body: string; internalHeader: unknown }> = []
      const timers = new Set<NodeJS.Timeout>()
      let lateReplies = 0
      let pendingConcurrentReady = false
      let outsideHits = 0,
        outsideConnections = 0
      const outside = createServer((_req, res) => {
        outsideHits++
        res.end('outside')
      })
      outside.on('connection', () => {
        outsideConnections++
      })
      const broker = net.createServer(socket => {
        let text = ''
        socket.setEncoding('utf8')
        socket.on('error', () => {})
        socket.on('data', chunk => {
          text += chunk
          if (!text.endsWith('\n')) return
          const request: BrokerRequest = JSON.parse(text)
          brokerRequests.push(request)
          if (request.caseId === 'concurrent-pending') pendingConcurrentReady = true
          const answer = {
            version: 1,
            requestId: request.requestId,
            answer: request.caseId === 'refuse' ? 'REFUSED' : 'ALLOWED',
          }
          if (request.caseId === 'cancel') {
            void writeFile(cancelFile, '')
            return
          }
          if (request.caseId === 'timeout') return
          if (request.caseId === 'late') {
            const timer = setTimeout(() => {
              timers.delete(timer)
              lateReplies++
              if (!socket.destroyed) socket.end(JSON.stringify(answer) + '\n')
            }, 2400)
            timers.add(timer)
            return
          }
          if (request.caseId === 'mismatch') {
            socket.end(JSON.stringify({ ...answer, requestId: randomUUID() }) + '\n')
            return
          }
          if (request.caseId === 'duplicate') {
            socket.end(JSON.stringify(answer) + '\n' + JSON.stringify(answer) + '\n')
            return
          }
          const timer = setTimeout(
            () => {
              timers.delete(timer)
              if (!socket.destroyed) socket.end(JSON.stringify(answer) + '\n')
            },
            request.caseId === 'concurrent-pending' ? 1000 : request.caseId === 'concurrent' ? 300 : 50,
          )
          timers.add(timer)
        })
      })
      const lifecycle = net.createServer(socket => {
        let text = ''
        socket.setEncoding('utf8')
        socket.on('data', chunk => {
          text += chunk
          if (!text.endsWith('\n')) return
          const event = JSON.parse(text)
          lifecycleEvents.push(event)
          socket.end(JSON.stringify({ type: 'ack', id: event.id }) + '\n')
        })
      })
      const inner = createServer((req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          const chunks: Buffer[] = []
          req.on('data', chunk => chunks.push(chunk))
          req.on('end', () => {
            serverWrites.push({
              path: req.url || '',
              method: req.method || '',
              body: Buffer.concat(chunks).toString(),
              internalHeader: req.headers['x-appraise-native-permission-grant'],
            })
            if (req.url === '/redirect-write?order=7') res.writeHead(307, { location: '/second-write?order=7' }).end()
            else res.end('written')
          })
          return
        }
        if (req.url === '/concurrent-ready') {
          res.end(pendingConcurrentReady ? 'ready' : 'pending')
          return
        }
        if (req.url === '/favicon.ico') {
          res.writeHead(204).end()
          return
        }
        const second = outside.address()
        if (!second || typeof second === 'string') {
          res.writeHead(503).end()
          return
        }
        const kind = (req.url || '/').slice(1)
        const destination =
          kind === 'external'
            ? 'http://127.0.0.1:' + second.port + '/outside-write?order=7'
            : kind === 'redirect'
              ? '/redirect-write?order=7'
              : '/write?order=7'
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(`<!doctype html><button id="write" onclick="writeNow()">Write</button><p id="status">pending</p>
        <script>async function writeNow(){const one=()=>fetch(${JSON.stringify(destination)},{method:'POST',body:'fixture-body'${kind === 'forged' ? ",headers:{'x-appraise-native-permission-grant':'forged'}" : ''}});
        ${kind === 'concurrent-pending' ? "const first=one(); while((await fetch('/concurrent-ready').then(r=>r.text()))!=='ready'){await new Promise(resolve=>setTimeout(resolve,20))} await Promise.allSettled([first,one()]);" : 'await Promise.allSettled(' + (kind === 'concurrent' ? '[one(),one()]' : '[one()]') + ');'}document.getElementById('status').textContent='done'}</script>`)
      })
      try {
        await Promise.all([
          new Promise<void>((resolve, reject) => {
            broker.once('error', reject)
            broker.listen(socketPath, resolve)
          }),
          new Promise<void>((resolve, reject) => {
            lifecycle.once('error', reject)
            lifecycle.listen(lifecyclePath, resolve)
          }),
          ...[inner, outside].map(
            server =>
              new Promise<void>((resolve, reject) => {
                server.once('error', reject)
                server.listen(0, '127.0.0.1', resolve)
              }),
          ),
        ])
        const addr = inner.address()
        if (!addr || typeof addr === 'string') throw Error('Missing fixture')
        const origin = 'http://127.0.0.1:' + addr.port
        async function run(caseId: string, expected: number, managed = true) {
          const c = scenario(caseId)
          const a = preparePlaywrightArtifact({ cases: [c] })
          const cwd = path.join(root, caseId)
          for (const f of a.files) {
            const p = path.join(cwd, f.path)
            await mkdir(path.dirname(p), { recursive: true })
            await writeFile(p, f.source)
          }
          const execution = await exec(
            process.execPath,
            [path.resolve('node_modules/@playwright/test/cli.js'), 'test'],
            {
              cwd,
              timeout: 45000,
              env: {
                ...process.env,
                NODE_PATH: path.resolve('node_modules'),
                APPRAISE_ALLOW_CHANGES: 'true',
                APPRAISE_BASE_URL: origin,
                APPRAISE_NATIVE_POLICY: managed ? '1' : '',
                APPRAISE_NATIVE_PERMISSION_MODE: managed ? 'per-request-v1' : '',
                APPRAISE_NATIVE_PERMISSION_SOCKET: managed ? socketPath : '',
                APPRAISE_NATIVE_PERMISSION_TOKEN: managed ? brokerToken : '',
                APPRAISE_NATIVE_PERMISSION_WAIT_MS: '2000',
                ...(caseId === 'cancel'
                  ? { APPRAISE_NATIVE_CANCEL_FILE: cancelFile, APPRAISE_NATIVE_LIFECYCLE_SOCKET: lifecyclePath }
                  : { APPRAISE_NATIVE_CANCEL_FILE: '', APPRAISE_NATIVE_LIFECYCLE_SOCKET: '' }),
              },
            },
          ).then(
            r => ({ code: 0, ...r }),
            error => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
          )
          expect((execution.stdout || '').includes(brokerToken)).toBe(false)
          expect((execution.stderr || '').includes(brokerToken)).toBe(false)
          expect(execution.code, execution.stdout + '\n' + execution.stderr).toBe(expected)
          const reportText = await readFile(path.join(cwd, 'test-results/report.json'), 'utf8')
          expect(reportText.includes(brokerToken)).toBe(false)
          expect(reportText.includes('fixture-body')).toBe(false)
          const input = {
            reportText,
            exitCode: expected,
            expectedCases: [{ caseId, stepIds: c.steps.map(s => s.stepId) }],
            requireManagedPolicy: managed,
            requireManagedPermission: managed,
          }
          const projected = parsePlaywrightNativeResult(input).cases[0]
          const receipt = parsePlaywrightNativePolicyEvidence(input).cases[0].policyReceipt
          for (const f of a.files) expect(await readFile(path.join(cwd, f.path), 'utf8')).toBe(f.source)
          return { projected, receipt }
        }
        const positive = await run('positive', 0)
        expect(positive.projected.status).toBe('passed')
        expect(positive.receipt).toMatchObject({
          scope: 'http-loopback-per-request-v1',
          permissionMode: 'per-request-v1',
          permissionRequests: 1,
          permissionApprovals: 1,
          permissionConsumes: 1,
          permissionViolations: 0,
          continuedMutationRequests: 1,
          proxiedMutationAttempts: 1,
        })
        expect(serverWrites).toEqual([
          { path: '/write?order=7', method: 'POST', body: 'fixture-body', internalHeader: undefined },
        ])
        for (const caseId of [
          'refuse',
          'timeout',
          'late',
          'mismatch',
          'duplicate',
          'concurrent',
          'concurrent-pending',
          'external',
          'forged',
          'cancel',
        ]) {
          const before = serverWrites.length
          const actual = await run(caseId, 1)
          expect(actual.projected.status, caseId).toBe('error')
          if (caseId !== 'cancel' || actual.receipt) {
            expect(actual.receipt, caseId).toMatchObject({
              scope: 'http-loopback-per-request-v1',
              permissionMode: 'per-request-v1',
              permissionConsumes: 0,
              proxiedMutationAttempts: 0,
            })
            expect(actual.receipt!.deniedRequests, caseId).toBeGreaterThan(0)
            expect(actual.receipt!.permissionConsumedIds, caseId).toEqual([])
            if (caseId === 'concurrent-pending')
              expect(actual.receipt!.permissionRequestIds).toEqual([
                brokerRequests.find(r => r.caseId === caseId)!.requestId,
              ])
          }
          expect(serverWrites, caseId).toHaveLength(before)
        }
        expect(lifecycleEvents.map(e => e.type)).toEqual(['launch', 'closed'])
        expect(lifecycleEvents[0].id).toBe(lifecycleEvents[1].id)
        expect(outsideHits).toBe(0)
        expect(outsideConnections).toBe(0)
        const redirect = await run('redirect', 1)
        expect(redirect.projected.status).toBe('error')
        expect(redirect.receipt).toMatchObject({
          scope: 'http-loopback-per-request-v1',
          permissionMode: 'per-request-v1',
          permissionRequests: 1,
          permissionApprovals: 1,
          permissionConsumes: 1,
          proxiedMutationAttempts: 1,
        })
        expect(serverWrites.map(r => r.path)).toEqual(['/write?order=7', '/redirect-write?order=7'])
        expect(serverWrites.every(r => r.internalHeader === undefined)).toBe(true)
        expect(brokerRequests.filter(r => r.caseId === 'concurrent').length).toBeLessThanOrEqual(1)
        expect(brokerRequests.filter(r => r.caseId !== 'concurrent').map(r => r.caseId)).toEqual([
          'positive',
          'refuse',
          'timeout',
          'late',
          'mismatch',
          'duplicate',
          'concurrent-pending',
          'cancel',
          'redirect',
        ])
        expect(lateReplies).toBe(1)
        expect(positive.receipt!.permissionRequestIds).toEqual([
          brokerRequests.find(r => r.caseId === 'positive')!.requestId,
        ])
        expect(positive.receipt!.permissionConsumedIds).toEqual(positive.receipt!.permissionRequestIds)
        expect(redirect.receipt!.permissionRequestIds).toEqual([
          brokerRequests.find(r => r.caseId === 'redirect')!.requestId,
        ])
        expect(redirect.receipt!.permissionConsumedIds).toEqual(redirect.receipt!.permissionRequestIds)
        expect(new Set(brokerRequests.map(r => r.requestId)).size).toBe(brokerRequests.length)
        for (const r of brokerRequests) {
          expect(Object.keys(r).sort()).toEqual(
            ['version', 'token', 'requestId', 'caseId', 'stepId', 'origin', 'method', 'path'].sort(),
          )
          expect(r).toMatchObject({
            version: 1,
            token: brokerToken,
            stepId: 'step-1',
            origin,
            method: 'POST',
            path: r.caseId === 'redirect' ? '/redirect-write?order=7' : '/write?order=7',
          })
        }
        // The same artifact path with broker disabled remains native portable;
        // no approval request is made and ordinary user opt-in executes.
        const portable = await run('portable', 0, false)
        expect(portable.projected.status).toBe('passed')
        expect(portable.receipt).toBeNull()
        expect(serverWrites.at(-1)?.path).toBe('/write?order=7')
      } finally {
        for (const timer of timers) clearTimeout(timer)
        for (const server of [inner, outside]) {
          server.closeAllConnections()
          if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        }
        for (const server of [broker, lifecycle])
          if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    }, 180000)
  },
)
