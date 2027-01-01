// The existing owned process supervisor starts this managed-only bridge.
// It runs an unmodified native CLI and relays *actual* registered browser
// teardown receipts. It does not generate or interpret test source.
import { spawn } from 'node:child_process'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { fstatSync, writeSync, writeFileSync } from 'node:fs'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

const [command, ...args] = process.argv.slice(2)
const validId = id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)
const maxEvents = 1024
const windows = process.platform === 'win32'
const resource = async line => {
  if (!windows) {
    writeSync(3, line + '\n')
    return
  }
  if (!process.connected) throw Error('Native browser lifecycle lost its owned job supervisor.')
  await new Promise((resolve, reject) => process.send(line, error => (error ? reject(error) : resolve())))
}
function assertManagedChannel() {
  if (windows) {
    if (
      process.env.APPRAISE_NATIVE_WINDOWS_QUALIFICATION !== '1' ||
      !process.connected ||
      typeof process.send !== 'function'
    )
      throw Error('Native Windows bridge requires the explicitly qualified owned job supervisor.')
    return
  }
  const fd = fstatSync(3)
  if (!fd.isFIFO() && !fd.isSocket()) throw Error('Native browser bridge requires the owned supervisor resource pipe.')
}
async function main() {
  assertManagedChannel()
  if (!command || !path.isAbsolute(command)) throw Error('Native runner must be a sealed absolute executable.')
  const directory = await mkdtemp(path.join(tmpdir(), 'appraise-native-browser-'))
  await chmod(directory, 0o700)
  const socketPath = windows ? '\\\\.\\pipe\\appraise-native-' + randomUUID() : path.join(directory, 'lifecycle.sock')
  const token = windows ? randomBytes(32).toString('hex') : undefined
  const workers = new Map()
  const connections = new Set()
  let invalid = false
  let accepting = true
  const markInvalid = message => {
    invalid = true
    console.error('Native browser lifecycle: ' + message)
  }
  const server = createServer(socket => {
    connections.add(socket)
    let text = ''
    let received = false
    socket.setEncoding('utf8')
    socket.setTimeout(10000, () => {
      markInvalid('receipt timed out')
      socket.destroy()
    })
    socket.on('data', async chunk => {
      if (received) {
        markInvalid('multiple receipts on one connection')
        socket.destroy()
        return
      }
      text += chunk
      if (text.length > 1024) {
        markInvalid('receipt too large')
        socket.destroy()
        return
      }
      if (!text.includes('\n')) return
      received = true
      try {
        const [line, rest] = text.split('\n')
        if (rest !== '') throw Error('extra receipt data')
        const record = JSON.parse(line)
        if (
          !accepting ||
          Object.keys(record).length !== (windows ? 3 : 2) ||
          (windows &&
            (typeof record.token !== 'string' ||
              !/^[a-f0-9]{64}$/.test(record.token) ||
              !timingSafeEqual(Buffer.from(record.token, 'hex'), Buffer.from(token, 'hex')))) ||
          !validId(record.id) ||
          !['launch', 'closed'].includes(record.type)
        )
          throw Error('invalid receipt')
        if (record.type === 'launch') {
          if (workers.has(record.id) || workers.size >= maxEvents) throw Error('duplicate or excess launch receipt')
          const first = workers.size === 0
          workers.set(record.id, 'launching')
          if (first) await resource('appraise.browser.launch-intent.v1')
        } else {
          if (workers.get(record.id) !== 'launching') throw Error('close without matching launch intent')
          workers.set(record.id, 'closed')
        }
        socket.end(JSON.stringify({ type: 'ack', id: record.id }) + '\n')
      } catch (error) {
        markInvalid(String(error?.message ?? error))
        socket.destroy()
      }
    })
    socket.on('error', () => {
      /* close state below remains authoritative */
    })
    socket.on('close', () => {
      connections.delete(socket)
      if (!received) markInvalid('incomplete receipt')
    })
  })
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, resolve)
    })
    if (!windows) await chmod(socketPath, 0o600)
    const child = spawn(command, args, {
      cwd: process.cwd(),
      env: {
        ...process.env,
        APPRAISE_NATIVE_LIFECYCLE_SOCKET: socketPath,
        ...(token ? { APPRAISE_NATIVE_LIFECYCLE_TOKEN: token } : {}),
      },
      stdio: 'inherit',
      windowsHide: true,
    })
    // The whole group is controlled by the existing supervisor. No separate
    // detached child or invented close state on signal/forced termination.
    let interrupted = false
    const stop = () => {
      interrupted = true
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    }
    process.on('SIGTERM', stop)
    process.on('SIGINT', stop)
    if (windows)
      process.on('message', message => {
        if (message?.type !== 'appraise.browser.stop.v1' || interrupted) return
        interrupted = true
        // Cooperate through the owned existence-only cancellation sentinel. The
        // supervisor job remains the final authority if a browser does not close.
        try {
          writeFileSync(process.env.APPRAISE_NATIVE_CANCEL_FILE, 'cancel', { mode: 0o600 })
        } catch {
          markInvalid('owned cancellation sentinel unavailable')
        }
      })
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (code, signal) => resolve(signal ? 2 : (code ?? 2)))
    })
    accepting = false
    for (let i = 0; i < 25 && connections.size > 0; i++) await new Promise(resolve => setTimeout(resolve, 20))
    if (connections.size > 0) markInvalid('receipt connection did not finish')
    // A closed receipt is accepted only after real per-worker closure, and the
    // native runner has exited. The outer supervisor independently drains the group.
    const allClosed = workers.size > 0 && [...workers.values()].every(state => state === 'closed')
    if (!invalid && connections.size === 0 && allClosed) await resource('appraise.browser.closed.v1')
    if (workers.size > 0 && !allClosed) console.error('Native browser lifecycle: incomplete browser teardown receipts.')
    if (invalid || interrupted || (workers.size > 0 && !allClosed)) {
      // Never let an incomplete lifecycle be accepted as a passing test.
      process.exitCode = 2
      return
    }
    if (workers.size === 0 && code === 0) {
      console.error('Native browser lifecycle: no browser launch was registered.')
      process.exitCode = 2
      return
    }
    process.exitCode = code
  } finally {
    accepting = false
    for (const connection of connections) connection.destroy()
    if (server.listening) await new Promise(resolve => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
    if (windows && process.connected) process.disconnect()
  }
}
main().catch(error => {
  console.error('Native browser bridge: ' + error.message)
  process.exitCode = 2
  if (windows && process.connected) process.disconnect()
})
