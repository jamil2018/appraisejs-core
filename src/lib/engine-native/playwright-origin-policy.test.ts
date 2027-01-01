import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact, type PlaywrightArtifactStep } from './playwright'
import { playwrightOriginPolicySource } from './playwright-origin-policy'
import { parsePlaywrightNativeResult } from './playwright-result'
const exec = promisify(execFile)
type Action = [string, PlaywrightArtifactStep['inputs']]
function scenario(caseId: string, url: string, expected = 'done') {
  const actions: Action[] = [
    ['browser.navigation.goto', { url }],
    [
      'browser.text.assertion.assert.element.equals.text',
      { elementName: '#status', elementText: expected, shouldEqual: true },
    ],
  ]
  return {
    caseId,
    scenarioRevisionId: 'rev-1',
    title: 'Managed native policy',
    steps: actions.map(([operationId, inputs], i) => ({
      operationId,
      inputs,
      version: '1' as const,
      stepId: 'step-' + i,
      action: { id: operationId, version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
    })),
  }
}
it('ships identical source with explicit HTTP loopback scope and no raw policy details', () => {
  const artifact = preparePlaywrightArtifact({ cases: [scenario('case', '/read')] })
  expect(artifact.files.find(f => f.path === 'managed-policy.cjs')?.source).toBe(playwrightOriginPolicySource)
  expect(playwrightOriginPolicySource).toContain("target.hostname!=='127.0.0.1'")
  expect(playwrightOriginPolicySource).toContain("server.on('connect', (_request, socket)")
  expect(playwrightOriginPolicySource).toContain("routeWebSocket('**/*'")
  expect(playwrightOriginPolicySource).not.toContain('console.log')
  expect(playwrightOriginPolicySource).not.toContain('net.connect')
  const fixture = artifact.files.find(f => f.path === 'playwright-fixtures.cjs')!.source
  expect(fixture).toContain("process.env.APPRAISE_NATIVE_POLICY === '1'")
  expect(fixture).toContain("process.env.APPRAISE_ALLOW_CHANGES === 'true'")
})
describe.skipIf(process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF !== '1')(
  'physical managed HTTP loopback origin and method enforcement',
  () => {
    it('permits selected-origin reads and explicit writes, blocks swallowed writes and external redirect/resources/socket, no second-origin traffic', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-pw-policy-'))
      let outsideHits = 0
      let outsideUpgrades = 0
      let outsideConnections = 0
      const received: Array<{ method: string; url: string }> = []
      const outside = createServer((_req, res) => {
        outsideHits++
        res.end('outside fixture')
      })
      outside.on('connection', () => {
        outsideConnections++
      })
      outside.on('upgrade', (_req, socket) => {
        outsideUpgrades++
        socket.destroy()
      })
      const inner = createServer((req, res) => {
        received.push({ method: req.method || '', url: req.url || '' })
        const second = outside.address()
        if (!second || typeof second === 'string') {
          res.writeHead(503).end()
          return
        }
        const origin = 'http://127.0.0.1:' + second.port
        if (req.url === '/external-redirect') {
          res.writeHead(302, { location: origin + '/redirected' }).end()
          return
        }
        if (req.url === '/https-redirect') {
          res.writeHead(302, { location: 'https://127.0.0.1:' + second.port + '/outside-tls' }).end()
          return
        }
        if (req.url === '/same-redirect') {
          res.writeHead(302, { location: '/read' }).end()
          return
        }
        if (req.url === '/resource' || req.url === '/write') {
          req.resume()
          res.writeHead(200).end('ok')
          return
        }
        if (req.url === '/favicon.ico') {
          res.writeHead(204).end()
          return
        }
        const scripts: Record<string, string> = {
          '/read':
            "Promise.all([fetch('/resource'),fetch('/resource',{method:'HEAD'})]).then(()=>document.getElementById('status').textContent='done')",
          '/write-swallowed':
            "fetch('/write',{method:'POST',body:'synthetic-body-do-not-log'}).catch(()=>{}).finally(()=>document.getElementById('status').textContent='done')",
          '/approved-writes':
            "Promise.all(['POST','PUT','PATCH','DELETE'].map(method=>fetch('/write',{method,body:'fixture'}))).then(()=>document.getElementById('status').textContent='done')",
          '/external-resource': `fetch('${origin}/external?fixture=private').catch(()=>{}).finally(()=>document.getElementById('status').textContent='done')`,
          '/external-socket': `const ws=new WebSocket('ws://127.0.0.1:${second.port}/socket');ws.onerror=()=>document.getElementById('status').textContent='done';ws.onclose=()=>document.getElementById('status').textContent='done';`,
          '/service-worker':
            "navigator.serviceWorker.register('/sw.js').catch(()=>{}).finally(()=>document.getElementById('status').textContent='done')",
          '/options':
            "fetch('/write',{method:'OPTIONS'}).catch(()=>{}).finally(()=>document.getElementById('status').textContent='done')",
        }
        if (req.url === '/sw.js') {
          res.setHeader('Content-Type', 'text/javascript')
          res.end("self.addEventListener('fetch',()=>{})")
          return
        }
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(`<!doctype html><p id="status">pending</p><script>${scripts[req.url || ''] || ''}</script>`)
      })
      try {
        await Promise.all(
          [inner, outside].map(
            server =>
              new Promise<void>((resolve, reject) => {
                server.once('error', reject)
                server.listen(0, '127.0.0.1', resolve)
              }),
          ),
        )
        const addr = inner.address()
        if (!addr || typeof addr === 'string') throw Error('Missing fixture')
        const baseUrl = 'http://127.0.0.1:' + addr.port
        const readCases = [
          scenario('read', '/read'),
          scenario('redirect', '/same-redirect'),
          scenario('worker', '/service-worker'),
        ]
        const deniedCases = [
          scenario('mutation', '/write-swallowed'),
          scenario('redirect', '/external-redirect'),
          scenario('https-redirect', '/https-redirect'),
          scenario('resource', '/external-resource'),
          scenario('socket', '/external-socket'),
          scenario('options', '/options'),
        ]
        const approvedCases = [scenario('approved', '/approved-writes')]
        async function run(
          name: string,
          cases: ReturnType<typeof scenario>[],
          changes: boolean,
          expected: number,
          policy = true,
        ) {
          const artifact = preparePlaywrightArtifact({ cases })
          const cwd = path.join(root, name)
          for (const f of artifact.files) {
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
                APPRAISE_BASE_URL: baseUrl,
                APPRAISE_NATIVE_POLICY: policy ? '1' : '',
                APPRAISE_ALLOW_CHANGES: changes ? 'true' : 'false',
              },
            },
          ).then(
            result => ({ code: 0, ...result }),
            error => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
          )
          expect(execution.code, execution.stdout + '\n' + execution.stderr).toBe(expected)
          const reportText = await readFile(path.join(cwd, 'test-results/report.json'), 'utf8')
          expect(reportText).not.toContain('synthetic-body-do-not-log')
          const projected = parsePlaywrightNativeResult({
            reportText,
            exitCode: expected,
            expectedCases: cases.map(c => ({ caseId: c.caseId, stepIds: c.steps.map(s => s.stepId) })),
          })
          for (const f of artifact.files) expect(await readFile(path.join(cwd, f.path), 'utf8')).toBe(f.source)
          return { projected, reportText }
        }
        const readers = await run('readers', readCases, false, 0)
        expect(readers.projected.cases.map(c => c.status)).toEqual(['passed', 'passed', 'passed'])
        expect(
          received
            .filter(r => r.url === '/resource')
            .map(r => r.method)
            .sort(),
        ).toEqual(['GET', 'GET', 'HEAD', 'HEAD'])
        expect(received.some(r => r.url === '/sw.js')).toBe(false)
        const denied = await run('denied', deniedCases, false, 1)
        expect(denied.projected.cases.map(c => c.status)).toEqual([
          'error',
          'error',
          'error',
          'error',
          'error',
          'error',
        ])
        expect(denied.reportText).toContain('appraise.policyDenied')
        expect(received.filter(r => r.url === '/write')).toHaveLength(0)
        expect(outsideHits).toBe(0)
        expect(outsideUpgrades).toBe(0)
        expect(outsideConnections).toBe(0)
        const approved = await run('approved', approvedCases, true, 0)
        expect(approved.projected.cases[0].status).toBe('passed')
        expect(
          received
            .filter(r => r.url === '/write')
            .map(r => r.method)
            .sort(),
        ).toEqual(['DELETE', 'PATCH', 'POST', 'PUT'])
        // Same exported bytes without the opt-in managed fence remain native.
        const portable = await run('portable', [scenario('portable', '/external-resource')], false, 0, false)
        expect(portable.projected.cases[0].status).toBe('passed')
        expect(outsideHits).toBe(1)
      } finally {
        for (const server of [inner, outside]) {
          server.closeAllConnections()
          if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        }
        await rm(root, { recursive: true, force: true })
      }
    }, 180000)
  },
)
