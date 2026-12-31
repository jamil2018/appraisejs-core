// The existing owned process supervisor starts this managed-only bridge.
// It runs an unmodified native CLI and relays *actual* registered browser
// teardown receipts. It does not generate or interpret test source.
import { spawn } from 'node:child_process'
import { fstatSync, writeSync } from 'node:fs'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

const [command, ...args] = process.argv.slice(2)
const validId = id => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)
const maxEvents = 1024
const resource = line => writeSync(3, line + '\n')
function assertManagedChannel() {
  if (process.platform === 'win32')
    throw Error('Native browser bridge requires POSIX; Windows ownership remains unqualified.')
  const fd = fstatSync(3)
  if (!fd.isFIFO() && !fd.isSocket()) throw Error('Native browser bridge requires the owned supervisor resource pipe.')
}
async function main() {
  assertManagedChannel()
  if (!command || !path.isAbsolute(command)) throw Error('Native runner must be a sealed absolute executable.')
  const directory = await mkdtemp(path.join(tmpdir(), 'appraise-native-browser-'))
  await chmod(directory, 0o700)
  const socketPath = path.join(directory, 'lifecycle.sock')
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
    socket.on('data', chunk => {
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
          Object.keys(record).length !== 2 ||
          !validId(record.id) ||
          !['launch', 'closed'].includes(record.type)
        )
          throw Error('invalid receipt')
        if (record.type === 'launch') {
          if (workers.has(record.id) || workers.size >= maxEvents) throw Error('duplicate or excess launch receipt')
          if (workers.size === 0) resource('appraise.browser.launch-intent.v1')
          workers.set(record.id, 'launching')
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
    await chmod(socketPath, 0o600)
    const child = spawn(command, args, {
      cwd: process.cwd(),
      env: { ...process.env, APPRAISE_NATIVE_LIFECYCLE_SOCKET: socketPath },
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
    if (!invalid && connections.size === 0 && allClosed) resource('appraise.browser.closed.v1')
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
  }
}
main().catch(error => {
  console.error('Native browser bridge: ' + error.message)
  process.exitCode = 2
})
