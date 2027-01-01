import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { preparePlaywrightArtifact } from './playwright'
import { parsePlaywrightNativePolicyEvidence, parsePlaywrightNativeResult } from './playwright-result'
import { playwrightLifecycleSource } from './playwright-lifecycle'

const exec = promisify(execFile)
type Event = { type: 'launch' | 'closed'; id: string }

describe.skipIf(process.platform === 'win32')('native cancellation', () => {
  it('does not use a cancel signal in a standalone export', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'appraise-pw-standalone-cancel-'))
    try {
      const signal = path.join(root, 'cancel')
      await writeFile(signal, '')
      await writeFile(path.join(root, 'lifecycle.cjs'), playwrightLifecycleSource)
      const result = await exec(
        process.execPath,
        [
          '-e',
          "const {withOwnedBrowser}=require('./lifecycle.cjs'); let connected=true; withOwnedBrowser(async()=>({isConnected:()=>connected,close:async()=>{connected=false;console.log('close')}}),async()=>console.log('test')).catch(error=>{console.error(error);process.exitCode=1})",
        ],
        {
          cwd: root,
          env: { ...process.env, APPRAISE_NATIVE_LIFECYCLE_SOCKET: '', APPRAISE_NATIVE_CANCEL_FILE: signal },
        },
      )
      expect(result.stdout.trim().split('\n')).toEqual(['test', 'close'])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it.skipIf(process.env.APPRAISE_NATIVE_PLAYWRIGHT_BROWSER_PROOF !== '1')(
    'closes the actual native browser exactly once while blocked in navigation and never reports a passing case',
    async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'appraise-pw-cancel-'))
      const socketPath = path.join(root, 'l.sock')
      const cancelFile = path.join(root, 'cancel')
      const events: Event[] = []
      let blockedAt = 0
      let signalWritten = false
      let signalError: unknown
      let closedAt = 0
      const lifecycle = net.createServer(socket => {
        let text = ''
        socket.setEncoding('utf8')
        socket.on('data', chunk => {
          text += chunk
          if (!text.endsWith('\n')) return
          const event: Event = JSON.parse(text)
          events.push(event)
          if (event.type === 'closed') closedAt = Date.now()
          socket.end(JSON.stringify({ type: 'ack', id: event.id }) + '\n')
        })
      })
      const server = createServer((req, res) => {
        if (req.url === '/blocked') {
          blockedAt = Date.now()
          // An owned HTTP request proves the actual browser is inside goto().
          // Do not send a response; cancellation must close it.
          void writeFile(cancelFile, '').then(
            () => {
              signalWritten = true
            },
            error => {
              signalError = error
            },
          )
          return
        }
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end('<!doctype html><title>Ready</title>')
      })
      try {
        await Promise.all([
          new Promise<void>((resolve, reject) => {
            lifecycle.once('error', reject)
            lifecycle.listen(socketPath, resolve)
          }),
          new Promise<void>((resolve, reject) => {
            server.once('error', reject)
            server.listen(0, '127.0.0.1', resolve)
          }),
        ])
        const artifact = preparePlaywrightArtifact({
          cases: [
            {
              caseId: 'cancel-case',
              scenarioRevisionId: 'rev-1',
              title: 'Native cancellation proof',
              steps: [
                {
                  stepId: 'start',
                  operationId: 'browser.navigation.goto',
                  version: '1',
                  inputs: { url: '/start' },
                  action: { id: 'browser.navigation.goto', version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
                },
                {
                  stepId: 'blocked',
                  operationId: 'browser.navigation.goto',
                  version: '1',
                  inputs: { url: '/blocked' },
                  action: { id: 'browser.navigation.goto', version: '1', definitionHash: 'sha256:' + 'a'.repeat(64) },
                },
                {
                  stepId: 'must-not-run',
                  operationId: 'browser.text.assertion.assert.element.equals.text',
                  version: '1',
                  inputs: { elementName: 'body', elementText: 'Never', shouldEqual: true },
                  action: {
                    id: 'browser.text.assertion.assert.element.equals.text',
                    version: '1',
                    definitionHash: 'sha256:' + 'a'.repeat(64),
                  },
                },
              ],
            },
          ],
        })
        const cwd = path.join(root, 'artifact')
        for (const file of artifact.files) {
          const target = path.join(cwd, file.path)
          await mkdir(path.dirname(target), { recursive: true })
          await writeFile(target, file.source)
        }
        const address = server.address()
        if (!address || typeof address === 'string') throw Error('Missing fixture address')
        const execution = await exec(process.execPath, [path.resolve('node_modules/@playwright/test/cli.js'), 'test'], {
          cwd,
          timeout: 30000,
          env: {
            ...process.env,
            NODE_PATH: path.resolve('node_modules'),
            APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port,
            APPRAISE_NATIVE_LIFECYCLE_SOCKET: socketPath,
            APPRAISE_NATIVE_CANCEL_FILE: cancelFile,
            APPRAISE_NATIVE_POLICY: '1',
            APPRAISE_ALLOW_CHANGES: 'false',
          },
        }).then(
          result => ({ code: 0, ...result }),
          error => ({ code: error.code, stdout: error.stdout, stderr: error.stderr }),
        )
        expect(execution.code, execution.stdout + '\n' + execution.stderr).toBe(1)
        expect(signalError).toBeUndefined()
        expect(signalWritten).toBe(true)
        expect(blockedAt).toBeGreaterThan(0)
        expect(closedAt - blockedAt).toBeGreaterThanOrEqual(0)
        expect(closedAt - blockedAt).toBeLessThan(10000)
        expect(events.map(e => e.type)).toEqual(['launch', 'closed'])
        expect(events[0].id).toBe(events[1].id)
        const reportText = await readFile(path.join(cwd, 'test-results/report.json'), 'utf8')
        const report = JSON.parse(reportText)
        const attempt = report.suites[0].specs[0].tests[0].results[0]
        expect(attempt.status).not.toBe('passed')
        expect(attempt.steps.map((s: { title: string }) => s.title)).toEqual(['start', 'blocked'])
        expect(attempt.steps[1].error).toBeTruthy()
        const input = {
          reportText,
          exitCode: 1,
          expectedCases: [{ caseId: 'cancel-case', stepIds: ['start', 'blocked', 'must-not-run'] }],
          requireManagedPolicy: true,
        }
        const result = parsePlaywrightNativeResult(input)
        expect(result.cases[0].status).toBe('error')
        const receipt = parsePlaywrightNativePolicyEvidence(input).cases[0].policyReceipt
        expect(receipt).toMatchObject({
          caseId: 'cancel-case',
          mutationAllowed: false,
          proxiedMutationAttempts: 0,
          deniedRequests: 0,
        })
        expect(receipt!.continuedReadRequests).toBeGreaterThanOrEqual(2)
        expect(receipt!.proxiedReadAttempts).toBeGreaterThanOrEqual(2)
        for (const file of artifact.files) expect(await readFile(path.join(cwd, file.path), 'utf8')).toBe(file.source)
      } finally {
        server.closeAllConnections()
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()))
        if (lifecycle.listening) await new Promise<void>(resolve => lifecycle.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    },
    45000,
  )
})
