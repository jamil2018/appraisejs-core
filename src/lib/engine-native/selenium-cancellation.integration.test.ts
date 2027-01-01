import { createServer } from 'node:http'
import { createServer as createSocketServer } from 'node:net'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { prepareSeleniumArtifact } from './selenium'
import { parseSeleniumNativeResult, parseSeleniumBrowserLifecycle } from './selenium-result'
const exec = promisify(execFile)
const action = { id: 'a', version: '1', definitionHash: 'sha256:' + '1'.repeat(64) }
it.skipIf(!process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH || process.platform === 'win32')(
  'cancels a native browser during a long step, records only real quit, and retains ordinary exported bytes',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'selenium-cancel-'))
    let opened = false
    let after = 0
    const server = createServer((request, response) => {
      if (request.url === '/after') after++
      else if (request.url === '/' || request.url === '') opened = true
      response.setHeader('Content-Type', 'text/html')
      response.end('<!doctype html><h1>Native browser cancellation fixture</h1>')
    })
    const socketPath = path.join(root, 'lifecycle.sock')
    const events: Array<{ type: string; id: string }> = []
    const socketServer = createSocketServer(socket => {
      socket.setEncoding('utf8')
      let buffer = ''
      socket.on('data', chunk => {
        buffer += chunk
        if (!buffer.includes('\n')) return
        const event = JSON.parse(buffer.trim())
        events.push(event)
        socket.end(JSON.stringify({ type: 'ack', id: event.id }) + '\n')
      })
    })
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      await new Promise<void>(resolve => socketServer.listen(socketPath, resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No local fixture')
      const artifact = prepareSeleniumArtifact({
        cases: [
          {
            caseId: 'cancel-case',
            scenarioRevisionId: 'cancel-rev',
            title: 'Stop a running browser',
            steps: [
              {
                stepId: 'open',
                operationId: 'browser.navigation.navigate.to.environment.base.url',
                version: '1',
                inputs: {},
                action,
              },
              {
                stepId: 'wait',
                operationId: 'browser.waits.timeout',
                version: '1',
                inputs: { timeout: 10000 },
                action,
              },
              {
                stepId: 'after',
                operationId: 'browser.navigation.goto',
                version: '1',
                inputs: { url: '/after' },
                action,
              },
            ],
          },
        ],
      })
      const expectedCases = [{ caseId: 'cancel-case', stepIds: ['open', 'wait', 'after'] }]
      const cancelFile = path.join(root, 'cancel.signal')
      for (const name of ['managed', 'exported']) {
        const cwd = path.join(root, name)
        for (const file of artifact.files) {
          const destination = path.join(cwd, file.path)
          await mkdir(path.dirname(destination), { recursive: true })
          await writeFile(destination, file.source)
        }
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, timeout: 120000 })
        const run = () =>
          exec(process.execPath, artifact.entrypoint.slice(1), {
            cwd,
            env: {
              ...process.env,
              APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port,
              APPRAISE_NATIVE_LIFECYCLE_SOCKET: name === 'managed' ? socketPath : '',
              APPRAISE_NATIVE_CANCEL_FILE: name === 'managed' ? cancelFile : '',
            },
            timeout: 45000,
          }).then(
            ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
            error => ({ code: error.code, stdout: String(error.stdout), stderr: String(error.stderr) }),
          )
        if (name === 'managed') {
          const pending = run()
          const deadline = Date.now() + 20000
          while (!opened && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100))
          expect(opened).toBe(true)
          await new Promise(resolve => setTimeout(resolve, 1200))
          const stop = Date.now()
          await writeFile(cancelFile, 'stop', { mode: 0o600 })
          const stopped = await pending
          expect(Date.now() - stop).toBeLessThan(8000)
          expect(stopped.code, stopped.stdout + stopped.stderr).toBe(1)
          expect(
            parseSeleniumNativeResult({ reportText: stopped.stdout, exitCode: stopped.code, expectedCases }).cases[0],
          ).toMatchObject({
            status: 'error',
            steps: [
              { status: 'passed' },
              { status: 'error', error: expect.stringMatching(/abort|cancel/i) },
              { status: 'skipped' },
            ],
          })
          expect(
            parseSeleniumBrowserLifecycle({ reportText: stopped.stdout, exitCode: stopped.code, expectedCases })[0]
              .events,
          ).toEqual(['launch-intent', 'session-created', 'driver-quit-completed'])
          expect(events.map(event => event.type)).toEqual(['launch', 'closed'])
          expect(events[0].id).toBe(events[1].id)
          expect(after).toBe(0)
          events.length = 0
          const preCancelled = await run()
          expect(preCancelled.code, preCancelled.stdout + preCancelled.stderr).toBe(1)
          expect(
            parseSeleniumNativeResult({ reportText: preCancelled.stdout, exitCode: preCancelled.code, expectedCases })
              .cases[0],
          ).toMatchObject({
            status: 'error',
            steps: [{ status: 'skipped' }, { status: 'skipped' }, { status: 'skipped' }],
          })
          expect(events).toEqual([])
        } else {
          const passed = await run()
          expect(passed.code, passed.stdout + passed.stderr).toBe(0)
          expect(
            parseSeleniumNativeResult({ reportText: passed.stdout, exitCode: passed.code, expectedCases }).cases[0]
              .status,
          ).toBe('passed')
          expect(events).toEqual([])
          expect(after).toBe(1)
        }
        for (const file of artifact.files) expect(await readFile(path.join(cwd, file.path), 'utf8')).toBe(file.source)
      }
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      if (socketServer.listening) await new Promise<void>(resolve => socketServer.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
  360000,
)

for (const managedPolicy of [false, true])
  it.skipIf(!process.env.CHROME_BIN || !process.env.CHROMEDRIVER_PATH || process.platform === 'win32')(
    'interrupts native WebDriver navigation while the owned HTTP response body is held open' +
      (managedPolicy ? ' under managed HTTP origin policy' : ''),
    async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'selenium-blocked-navigation-'))
      let openRequest = false
      let nextHits = 0
      const server = createServer((request, response) => {
        if (request.url === '/hold') {
          openRequest = true
          response.writeHead(200, { 'Content-Type': 'text/html' })
          response.write('<!doctype html><title>Never finishing response</title>')
          // Hold this response open until the real browser disconnects.
          return
        }
        if (request.url === '/next') nextHits++
        response.end('Unexpected successor')
      })
      const socketPath = path.join(root, 'lifecycle.sock')
      const events: Array<{ id: string; type: string }> = []
      const socketServer = createSocketServer(socket => {
        socket.setEncoding('utf8')
        let buffer = ''
        socket.on('data', chunk => {
          buffer += chunk
          if (!buffer.includes('\n')) return
          const message = JSON.parse(buffer.trim())
          events.push(message)
          socket.end(JSON.stringify({ type: 'ack', id: message.id }) + '\n')
        })
      })
      try {
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
        await new Promise<void>(resolve => socketServer.listen(socketPath, resolve))
        const address = server.address()
        if (!address || typeof address === 'string') throw new Error('No local fixture')
        const artifact = prepareSeleniumArtifact({
          cases: [
            {
              caseId: 'held',
              scenarioRevisionId: 'held-rev',
              title: 'Blocked navigation',
              steps: [
                {
                  stepId: 'open',
                  operationId: 'browser.navigation.goto',
                  version: '1',
                  inputs: { url: '/hold' },
                  action,
                },
                {
                  stepId: 'next',
                  operationId: 'browser.navigation.goto',
                  version: '1',
                  inputs: { url: '/next' },
                  action,
                },
              ],
            },
          ],
        })
        for (const file of artifact.files) {
          const target = path.join(root, file.path)
          await mkdir(path.dirname(target), { recursive: true })
          await writeFile(target, file.source)
        }
        await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: root, timeout: 120000 })
        const cancelFile = path.join(root, 'cancel.signal')
        const pending = exec(process.execPath, artifact.entrypoint.slice(1), {
          cwd: root,
          env: {
            ...process.env,
            APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port,
            APPRAISE_NATIVE_LIFECYCLE_SOCKET: socketPath,
            APPRAISE_NATIVE_CANCEL_FILE: cancelFile,
            APPRAISE_NATIVE_POLICY: managedPolicy ? '1' : '',
            APPRAISE_NATIVE_ALLOW_MUTATIONS: '',
          },
          timeout: 45000,
        }).then(
          ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
          error => ({ code: error.code, stdout: String(error.stdout), stderr: String(error.stderr) }),
        )
        const deadline = Date.now() + 20000
        while (!openRequest && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50))
        expect(openRequest).toBe(true)
        const before = Date.now()
        await writeFile(cancelFile, 'stop', { mode: 0o600 })
        const stopped = await pending
        expect(Date.now() - before, stopped.stdout + stopped.stderr).toBeLessThan(6000)
        expect(stopped.code, stopped.stdout + stopped.stderr).toBe(1)
        const expectedCases = [{ caseId: 'held', stepIds: ['open', 'next'] }]
        expect(
          parseSeleniumNativeResult({ reportText: stopped.stdout, exitCode: stopped.code, expectedCases }).cases[0],
          stopped.stdout + '\n' + stopped.stderr,
        ).toMatchObject({
          status: 'error',
          steps: [{ status: 'error', error: expect.stringMatching(/cancel/i) }, { status: 'skipped' }],
        })
        expect(
          parseSeleniumBrowserLifecycle({ reportText: stopped.stdout, exitCode: stopped.code, expectedCases })[0]
            .events,
        ).toEqual(['launch-intent', 'session-created', 'driver-quit-completed'])
        expect(events.map(event => event.type)).toEqual(['launch', 'closed'])
        expect(events[0].id).toBe(events[1].id)
        expect(nextHits).toBe(0)
      } finally {
        server.closeAllConnections()
        await new Promise<void>(resolve => server.close(() => resolve()))
        if (socketServer.listening) await new Promise<void>(resolve => socketServer.close(() => resolve()))
        await rm(root, { recursive: true, force: true })
      }
    },
    180000,
  )
