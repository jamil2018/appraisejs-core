import { createServer } from 'node:http'
import { createServer as createSocketServer } from 'node:net'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { prepareSeleniumArtifact } from './selenium'
import { parseSeleniumNativeResult, parseSeleniumBrowserLifecycle } from './selenium-result'
import { customSeleniumFixture } from './selenium-custom-fixture'

const exec = promisify(execFile)
const browserReady = !!process.env.CHROME_BIN && !!process.env.CHROMEDRIVER_PATH

it.skipIf(!browserReady)(
  'runs a reviewed typed native custom Action on good and changed owned fixtures from identical copies',
  async () => {
    const { extension, plan } = customSeleniumFixture()
    const artifact = prepareSeleniumArtifact(plan)
    const root = await mkdtemp(path.join(tmpdir(), 'selenium-custom-'))
    let shipping = 'Free'
    const server = createServer((_, res) =>
      res
        .writeHead(200, { 'Content-Type': 'text/html' })
        .end('<!doctype html><title>Shipping fixture</title><h1 id="shipping">' + shipping + '</h1>'),
    )
    const socketPath = path.join(root, 'lifecycle.sock')
    const events: Array<{ type: string; id: string }> = []
    const socketServer = createSocketServer(socket => {
      socket.setEncoding('utf8')
      let buffer = ''
      socket.on('data', chunk => {
        buffer += chunk
        if (!buffer.includes('\n')) return
        const msg = JSON.parse(buffer.trim())
        events.push(msg)
        socket.end(JSON.stringify({ type: 'ack', id: msg.id }) + '\n')
      })
    })
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      if (process.platform !== 'win32') await new Promise<void>(resolve => socketServer.listen(socketPath, resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No fixture server address')
      const expectedCases = [{ caseId: 'shipping', stepIds: ['open', 'assert-shipping'] }]
      for (const name of ['managed', 'exported']) {
        const cwd = path.join(root, name)
        for (const file of artifact.files) {
          const destination = path.join(cwd, file.path)
          await mkdir(path.dirname(destination), { recursive: true })
          await writeFile(destination, file.source)
        }
        await exec(
          process.platform === 'win32' ? 'npm.cmd' : 'npm',
          ['ci', '--ignore-scripts', '--no-audit', '--no-fund'],
          { cwd, timeout: 120000 },
        )
        const original = artifact.files.find(file => file.path.endsWith('/handler.ts'))!
        await exec(
          process.execPath,
          [
            path.resolve('node_modules/typescript/bin/tsc'),
            '--noEmit',
            '--strict',
            '--skipLibCheck',
            '--esModuleInterop',
            '--module',
            'esnext',
            '--moduleResolution',
            'bundler',
            '--target',
            'es2022',
            original.path,
          ],
          { cwd, timeout: 30000 },
        )
        const nativeSocket = name === 'managed' && process.platform !== 'win32'
        const env = {
          ...process.env,
          APPRAISE_BASE_URL: 'http://127.0.0.1:' + address.port,
          APPRAISE_NATIVE_LIFECYCLE_SOCKET: nativeSocket ? socketPath : '',
        }
        const run = (allow: boolean) =>
          exec(process.execPath, artifact.entrypoint.slice(1), {
            cwd,
            env: { ...env, APPRAISE_ALLOW_CHANGES: allow ? 'true' : '' },
            timeout: 45000,
            maxBuffer: 8 * 1024 * 1024,
          }).then(
            ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
            error => ({ code: error.code, stdout: String(error.stdout), stderr: String(error.stderr) }),
          )
        const parse = (r: { code: number; stdout: string }) =>
          parseSeleniumNativeResult({ reportText: r.stdout, exitCode: r.code, expectedCases }).cases[0]
        const skipped = await run(false)
        expect(parse(skipped)).toMatchObject({
          status: 'skipped',
          steps: [{ status: 'skipped' }, { status: 'skipped' }],
        })
        expect(events).toEqual([])
        shipping = 'Free'
        const passed = await run(true)
        expect(passed.code, passed.stdout + '\n' + passed.stderr).toBe(0)
        expect(parse(passed)).toMatchObject({
          status: 'passed',
          steps: [
            { stepId: 'open', status: 'passed' },
            { stepId: 'assert-shipping', status: 'passed' },
          ],
        })
        expect(
          parseSeleniumBrowserLifecycle({ reportText: passed.stdout, exitCode: passed.code, expectedCases })[0].events,
        ).toEqual(['launch-intent', 'session-created', 'driver-quit-completed'])
        expect(events.map(event => event.type)).toEqual(nativeSocket ? ['launch', 'closed'] : [])
        if (nativeSocket) expect(events[0].id).toBe(events[1].id)
        events.length = 0
        shipping = '$10'
        const failed = await run(true)
        expect(failed.code, failed.stdout + '\n' + failed.stderr).toBe(1)
        const result = parse(failed)
        expect(result).toMatchObject({
          status: 'failed',
          steps: [
            { stepId: 'open', status: 'passed' },
            { stepId: 'assert-shipping', status: 'failed' },
          ],
        })
        expect(result.steps[1].error).toContain('Free')
        expect(result.steps[1].error).toContain('$10')
        expect(events.map(event => event.type)).toEqual(nativeSocket ? ['launch', 'closed'] : [])
        if (nativeSocket) expect(events[0].id).toBe(events[1].id)
        events.length = 0
        for (const file of artifact.files) expect(await readFile(path.join(cwd, file.path), 'utf8')).toBe(file.source)
        expect(await readFile(path.join(cwd, original.path), 'utf8')).toBe(extension.source)
        expect(
          await readFile(path.join(cwd, artifact.files.find(file => file.path.endsWith('/handler.mjs'))!.path), 'utf8'),
        ).toBe(extension.compiledSource)
      }
    } finally {
      if (socketServer.listening) await new Promise<void>(resolve => socketServer.close(() => resolve()))
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await rm(root, { recursive: true, force: true })
    }
  },
  360000,
)
