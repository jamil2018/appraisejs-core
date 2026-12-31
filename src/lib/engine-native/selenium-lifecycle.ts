/** Optional managed-run Unix socket protocol. No-op signalling when exported source has no socket. */
export const seleniumLifecycleSource = `// AppraiseJS optional managed lifecycle signalling. Native WebDriver execution stays intact.
const {randomUUID} = require('node:crypto')
const net = require('node:net')
const fs = require('node:fs')

function signal(socketPath, type, id) {
  return new Promise((resolve, reject) => {
    let settled = false
    let received = ''
    const socket = net.createConnection({path: socketPath})
    const done = error => {
      if (settled) return
      settled = true
      socket.destroy()
      if (error) reject(error)
      else resolve()
    }
    socket.setTimeout(5000)
    socket.on('connect', () => socket.write(JSON.stringify({type,id}) + '\\n'))
    socket.on('error', error => done(error))
    socket.on('timeout', () => done(new Error('Managed lifecycle acknowledgement timed out')))
    socket.on('close', () => done(new Error('Managed lifecycle acknowledgement missing')))
    socket.setEncoding('utf8')
    socket.on('data', chunk => {
      received += chunk
      if (Buffer.byteLength(received) > 4096) return done(new Error('Managed lifecycle response too large'))
    })
    socket.on('end', () => {
      const newline = received.indexOf('\\n')
      try {
        if(newline === -1 || newline !== received.length-1) throw new Error('Managed lifecycle response is not one complete line')
        const acknowledgement = JSON.parse(received.slice(0,newline))
        if (!acknowledgement || acknowledgement.type !== 'ack' || acknowledgement.id !== id ||
            Object.keys(acknowledgement).length !== 2)
          throw new Error('Invalid managed lifecycle acknowledgement')
        done()
      } catch (error) { done(error) }
    })
  })
}

function createBrowserLifecycle() {
  const socketPath = process.env.APPRAISE_NATIVE_LIFECYCLE_SOCKET
  const id = randomUUID()
  let launched = false
  let closed = false
  return {
    async launch() {
      if (launched) throw new Error('Duplicate lifecycle launch')
      if (socketPath) await signal(socketPath,'launch',id)
      launched = true
    },
    async closed() {
      if (!launched || closed) throw new Error('Unmatched lifecycle close')
      if (socketPath) await signal(socketPath,'closed',id)
      closed = true
    },
  }
}
// The optional private sentinel is supplied only to managed runs. Exported tests retain these same bytes.
function createCancellation() {
  const filename = process.env.APPRAISE_NATIVE_CANCEL_FILE
  const controller = new AbortController()
  const poll = () => {
    if (filename && fs.existsSync(filename) && !controller.signal.aborted)
      controller.abort(new Error('Managed native Selenium run was cancelled'))
  }
  const timer = filename ? setInterval(poll, 50) : undefined
  poll()
  return {
    signal: controller.signal,
    check() { poll(); controller.signal.throwIfAborted() },
    stop() { if (timer) clearInterval(timer); if (!controller.signal.aborted) controller.abort(new Error('Native Selenium case finished')) },
    async step(action) {
      poll()
      controller.signal.throwIfAborted()
      if (!filename) return action()
      let abort
      const cancelled = new Promise((_,reject) => {
        abort = () => reject(controller.signal.reason)
        controller.signal.addEventListener('abort',abort,{once:true})
      })
      try {
        const result = await Promise.race([Promise.resolve().then(action),cancelled])
        poll()
        controller.signal.throwIfAborted()
        return result
      } finally {
        controller.signal.removeEventListener('abort',abort)
      }
    },
  }
}
module.exports = {createBrowserLifecycle,createCancellation}
`
