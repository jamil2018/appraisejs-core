import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { expect } from '@playwright/test'

export type ReceiptBoundary = 'before-claim' | 'after-claim' | 'before-seal'

async function breakpoint(app: string, boundary: Exclude<ReceiptBoundary, 'after-claim'>) {
  const directory = join(app, '.next/server/chunks/ssr')
  const expression =
    boundary === 'before-claim'
      ? /Journey launch identity differs from the retained execution owner\."\);(return 1===\(await \w+\.qualityJourneyExecutionTestRun\.updateMany)/
      : /(await \w+\.qualityJourneyExecutionEvidenceReceipt\.create\(\{data:\w+\}\))/
  const locations = []
  for (const entry of await readdir(directory)) {
    if (!entry.startsWith('src_services_coordinator_') || !entry.endsWith('.js')) continue
    const script = await readFile(join(directory, entry), 'utf8')
    const match = expression.exec(script)
    if (!match) continue
    const prefix = script.slice(0, match.index + match[0].indexOf(match[1]!)).split('\n')
    locations.push({
      urlRegex: '/' + basename(entry).replaceAll('.', '\\.') + '$',
      lineNumber: prefix.length - 1,
      columnNumber: prefix.at(-1)!.length,
    })
  }
  expect(locations, 'exact packaged execution boundary').toHaveLength(1)
  return locations[0]!
}

async function freePort() {
  const listener = createServer()
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', resolve)
  })
  const { port } = listener.address() as { port: number }
  await new Promise<void>(resolve => listener.close(() => resolve()))
  return port
}

export async function packagedReceiptServer(packagePath: string) {
  const app = resolve(packagePath)
  const port = await freePort()
  const origin = 'http://127.0.0.1:' + port
  const working = await mkdtemp(join(tmpdir(), 'packaged-receipt-'))
  const build = (await readFile(join(app, '.next/BUILD_ID'), 'utf8')).trim()
  for (const entry of await readdir(app)) {
    if (entry.startsWith('.') && entry !== '.next') continue
    await symlink(join(app, entry), join(working, entry))
  }
  let child: ChildProcess | undefined
  let debuggerSocket: WebSocket | undefined
  let log = ''
  let paused:
    { hitBreakpoints: string[]; callFrames: { location: { lineNumber: number; columnNumber: number } }[] } | undefined
  let armed: string | undefined

  async function stop() {
    if (!child?.pid) return
    const exited = child.exitCode === null && child.signalCode === null ? once(child, 'exit') : undefined
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
    if (exited) expect(await exited).toEqual([null, 'SIGKILL'])
    debuggerSocket?.close()
  }

  return {
    origin,
    build,
    stop,
    async dispose() {
      await stop()
      await rm(working, { recursive: true, force: true })
    },
    async start(boundary?: Exclude<ReceiptBoundary, 'after-claim'>) {
      log = ''
      paused = undefined
      armed = undefined
      child = spawn(
        process.execPath,
        [
          ...(boundary ? ['--inspect=127.0.0.1:0'] : []),
          'node_modules/next/dist/bin/next',
          'start',
          '-H',
          '127.0.0.1',
          '-p',
          String(port),
        ],
        {
          cwd: working,
          detached: true,
          env: {
            ...process.env,
            NEXT_TELEMETRY_DISABLED: '1',
            ENVIRONMENT: 'local',
            APPRAISE_LOCAL_CLAUDE_JOURNEY_ENABLED: 'false',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      )
      const pid = child.pid
      child.stdout!.setEncoding('utf8').on('data', value => {
        log += value
      })
      child.stderr!.setEncoding('utf8').on('data', value => {
        log += value
      })
      try {
        await expect.poll(async () => (await fetch(origin).catch(() => null))?.ok, { timeout: 30_000 }).toBe(true)
        if (boundary) {
          const address = /Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/.exec(log)?.[1]
          if (!address) throw new Error('The disposable Next process has no loopback inspector.')
          const socket = new WebSocket(address)
          debuggerSocket = socket
          await new Promise<void>((resolve, reject) => {
            socket.addEventListener('open', () => resolve(), { once: true })
            socket.addEventListener('error', reject, { once: true })
          })
          let sequence = 0
          const pending = new Map<number, (message: Record<string, unknown>) => void>()
          socket.addEventListener('message', event => {
            const message = JSON.parse(event.data)
            if (message.method === 'Debugger.paused') paused = message.params
            pending.get(message.id)?.(message)
            pending.delete(message.id)
          })
          const send = (method: string, params = {}) =>
            new Promise<Record<string, unknown>>((resolve, reject) => {
              const id = ++sequence
              pending.set(id, message =>
                message.error
                  ? reject(new Error(JSON.stringify(message.error)))
                  : resolve(message.result as Record<string, unknown>),
              )
              socket.send(JSON.stringify({ id, method, params }))
            })
          await send('Debugger.enable')
          const result = await send('Debugger.setBreakpointByUrl', await breakpoint(app, boundary))
          armed = String(result.breakpointId)
        }
        return pid
      } catch (error) {
        throw new Error('Could not launch the disposable packaged server.\n' + log, { cause: error })
      }
    },
    async waitForBoundary() {
      await expect.poll(() => paused?.hitBreakpoints.includes(armed!), { timeout: 45_000 }).toBe(true)
      return paused!.callFrames[0]!.location
    },
  }
}
